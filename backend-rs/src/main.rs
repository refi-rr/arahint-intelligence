mod access;
mod config;
mod crypto;
mod db;
mod error;
mod middleware;
mod models;
mod routes;
mod services;
mod state;

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::DefaultBodyLimit;
use axum::http::{HeaderValue, Method};
use axum::Router;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::trace::TraceLayer;
use tracing_subscriber::EnvFilter;

use crate::config::AppConfig;
use crate::db::init_postgres_pool;
use crate::services::workflow_engine::spawn_workflow_scheduler;
use crate::state::{AppState, ChatJobHub, MetricsState};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _ = dotenvy::dotenv();
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    let config = Arc::new(AppConfig::from_env());
    let _ = tokio::fs::create_dir_all(&config.uploads_dir).await;

    // Ensure DATABASE_URL is populated for forgelib's forge.toml interpolation
    if std::env::var("DATABASE_URL").is_err() {
        std::env::set_var("DATABASE_URL", config.postgres.connection_url());
    }

    tracing::info!(
        host = %config.postgres.host,
        port = config.postgres.port,
        db = %config.postgres.database,
        "Connecting to PostgreSQL (+ pgvector)..."
    );
    let db = init_postgres_pool(&config).await?;
    tracing::info!("PostgreSQL + pgvector migrations verified.");

    // Initialize Rust Forge (forgelib) backed by the same PostgreSQL host
    let forge = if config.forge_enabled {
        match forgelib::Forge::init().await {
            Ok(client) => {
                tracing::info!("Rust Forge (forgelib) initialized cleanly from forge.toml.");
                Some(Arc::new(client))
            }
            Err(e) => {
                tracing::warn!(error = %e, "Forge init skipped; continuing with native PostgreSQL pool.");
                None
            }
        }
    } else {
        None
    };

    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .pool_max_idle_per_host(8)
        .build()?;

    let state = AppState {
        config: config.clone(),
        db,
        forge,
        http,
        metrics: Arc::new(MetricsState::default()),
        chat_jobs: Arc::new(ChatJobHub::default()),
    };

    // Start background Automation Studio cron scheduler
    spawn_workflow_scheduler(state.clone());

    let allowed_origins: Vec<HeaderValue> = config
        .cors_origins
        .iter()
        .filter_map(|o| HeaderValue::from_str(o).ok())
        .collect();

    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list(allowed_origins))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_credentials(true)
        .allow_headers([
            axum::http::header::AUTHORIZATION,
            axum::http::header::CONTENT_TYPE,
            axum::http::header::ACCEPT,
            axum::http::header::HeaderName::from_static("x-requested-with"),
            axum::http::header::HeaderName::from_static("x-webhook-secret"),
        ]);

    let app = Router::new()
        .merge(routes::auth::router())
        .merge(routes::admin::router())
        .merge(routes::providers_models::router())
        .merge(routes::chats::router())
        .merge(routes::knowledge::router())
        .merge(routes::tools_extensions::router())
        .merge(routes::governance::router())
        .merge(routes::observability::router())
        .merge(routes::workflows::router())
        .merge(routes::datasources::router())
        .layer(DefaultBodyLimit::max(25 * 1024 * 1024))
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .with_state(state);

    let addr = SocketAddr::from(([0, 0, 0, 0], config.port));
    tracing::info!("Arahint Intelligence Rust Forge backend listening on http://{}", addr);

    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;

    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            sig.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("Graceful shutdown signal received.");
}
