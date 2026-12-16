use axum::extract::State;
use axum::http::header::SET_COOKIE;
use axum::http::HeaderMap;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;
use uuid::Uuid;

use crate::crypto::{hash_password, sign_session_token, verify_password};
use crate::db::{fetch_public_user_by_id, record_audit_event};
use crate::error::{AppError, AppResult};
use crate::middleware::auth::{AuthUser, SESSION_COOKIE_NAME};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/openapi.json", get(openapi_spec))
        .route("/api/auth/status", get(auth_status))
        .route("/api/auth/setup", post(setup_admin))
        .route("/api/auth/login", post(login))
        .route("/api/v1/auths/signin", post(login))
        .route("/api/auth/logout", post(logout))
        .route("/api/auth/me", get(get_me))
}

async fn health(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let pg_ok = sqlx::query_scalar::<_, i32>("SELECT 1")
        .fetch_one(&state.db)
        .await
        .is_ok();
    Ok(Json(json!({
        "status": if pg_ok { "ok" } else { "degraded" },
        "runtime": "rust-forge-axum",
        "postgres": pg_ok,
        "forgeReady": state.forge.is_some(),
        "uptimeSeconds": state.metrics.uptime_seconds(),
    })))
}

async fn openapi_spec(State(state): State<AppState>) -> Json<Value> {
    Json(json!({
        "openapi": "3.1.0",
        "info": {
            "title": "Arahint Intelligence API (Rust Forge + PostgreSQL/pgvector)",
            "version": "1.0.0",
            "description": "Low-RAM Rust backend with PostgreSQL + pgvector RAG, n8n-style Automation, OpenWebUI Python 3 Tools, and 11 Read-Only Data Connectors."
        },
        "servers": [{ "url": state.config.app_url }],
        "paths": {
            "/api/health": { "get": { "summary": "Service health & Postgres status" } },
            "/api/v1/auths/signin": { "post": { "summary": "Authenticate with email & password" } },
            "/api/v1/models": { "get": { "summary": "OpenAI-compatible models list" } },
            "/api/v1/chat/completions": { "post": { "summary": "OpenAI-compatible chat completions" } },
            "/api/chats": { "get": { "summary": "List user chats & active background jobs" } },
            "/api/workflows": { "get": { "summary": "List strictly per-user automations" } },
            "/api/knowledge/search": { "post": { "summary": "Hybrid pgvector HNSW + FTS semantic search" } },
            "/api/datasources/smart-query": { "post": { "summary": "Natural-language read-only multi-stack query" } }
        }
    }))
}

async fn auth_status(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let user_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({
        "needsSetup": user_count == 0,
        "requiresBootstrapPasscode": !state.config.bootstrap_passcode.trim().is_empty(),
        "geminiConfigured": !state.config.gemini_api_key.trim().is_empty(),
        "publicRegistrationEnabled": false,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetupPayload {
    name: String,
    email: String,
    password: String,
    bootstrap_passcode: Option<String>,
}

fn build_session_cookie(token: &str, max_age_secs: i64) -> String {
    format!(
        "{}={}; Path=/; HttpOnly; SameSite=Lax; Max-Age={}",
        SESSION_COOKIE_NAME, token, max_age_secs
    )
}

async fn setup_admin(
    State(state): State<AppState>,
    Json(body): Json<SetupPayload>,
) -> AppResult<(HeaderMap, Json<Value>)> {
    let existing: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(&state.db)
        .await?;
    if existing > 0 {
        return Err(AppError::conflict("Administrator account has already been initialized."));
    }

    if !state.config.bootstrap_passcode.trim().is_empty() {
        let supplied = body.bootstrap_passcode.as_deref().unwrap_or("").trim();
        if supplied != state.config.bootstrap_passcode.trim() {
            return Err(AppError::forbidden("Invalid bootstrap passcode."));
        }
    }

    if body.name.trim().is_empty() || !body.email.contains('@') || body.password.len() < 8 {
        return Err(AppError::bad_request(
            "Valid name, email, and password (min 8 chars) are required.",
        ));
    }

    let now = Utc::now().to_rfc3339();
    let tenant_id = Uuid::new_v4().to_string();
    let _ = sqlx::query(
        "INSERT INTO tenants (id, name, slug, plan, status, created_at)
         VALUES ($1, 'Default Organization', 'default-org', 'enterprise', 'active', $2)
         ON CONFLICT (slug) DO NOTHING",
    )
    .bind(&tenant_id)
    .bind(&now)
    .execute(&state.db)
    .await?;

    let actual_tenant_id: String =
        sqlx::query_scalar("SELECT id FROM tenants WHERE slug = 'default-org'")
            .fetch_one(&state.db)
            .await?;

    let user_id = Uuid::new_v4().to_string();
    let pw_hash = hash_password(&body.password).map_err(AppError::internal)?;
    let email = body.email.trim().to_lowercase();

    sqlx::query(
        "INSERT INTO users (id, tenant_id, name, email, role, password_hash, allowed_models_json, created_at)
         VALUES ($1,$2,$3,$4,'admin',$5,'[]',$6)",
    )
    .bind(&user_id)
    .bind(&actual_tenant_id)
    .bind(body.name.trim())
    .bind(&email)
    .bind(&pw_hash)
    .bind(&now)
    .execute(&state.db)
    .await?;

    // Seed built-in Gemini system provider if not present
    let _ = sqlx::query(
        "INSERT INTO providers (id, user_id, name, type, base_url, api_key, models_json, enabled, is_system, created_at)
         VALUES ($1,$2,'Google Gemini (Built-in)','gemini-builtin','https://generativelanguage.googleapis.com','',$3,TRUE,TRUE,$4)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&user_id)
    .bind(r#"["gemini-2.5-flash","gemini-2.5-pro"]"#)
    .bind(&now)
    .execute(&state.db)
    .await;

    let token = sign_session_token(
        &user_id,
        &email,
        "admin",
        &state.config.auth_secret,
        60 * 60 * 24 * 7,
    )
    .map_err(AppError::internal)?;

    let user = fetch_public_user_by_id(&state.db, &user_id)
        .await?
        .ok_or_else(|| AppError::internal("Failed to load created admin user"))?;

    record_audit_event(
        &state.db,
        "auth",
        "admin.setup",
        "info",
        "success",
        Some(&user.id),
        Some(&user.email),
        Some("admin"),
        user.tenant_id.as_deref(),
        "Initial administrator account created",
        json!({}),
    )
    .await;

    let mut headers = HeaderMap::new();
    headers.insert(
        SET_COOKIE,
        build_session_cookie(&token, 60 * 60 * 24 * 7).parse().unwrap(),
    );
    Ok((headers, Json(json!({ "token": token, "user": user }))))
}

#[derive(Deserialize)]
struct LoginPayload {
    email: String,
    password: String,
}

async fn login(
    State(state): State<AppState>,
    Json(body): Json<LoginPayload>,
) -> AppResult<(HeaderMap, Json<Value>)> {
    let email = body.email.trim().to_lowercase();
    let row = sqlx::query(
        "SELECT id, email, role, password_hash, tenant_id FROM users WHERE LOWER(email) = LOWER($1)",
    )
    .bind(&email)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::unauthorized("Invalid email or password."))?;

    let stored_hash: String = row.get("password_hash");
    if !verify_password(&body.password, &stored_hash) {
        return Err(AppError::unauthorized("Invalid email or password."));
    }

    let user_id: String = row.get("id");
    let role: String = row.get("role");
    let tenant_id: Option<String> = row.try_get("tenant_id").ok().flatten();

    let token = sign_session_token(
        &user_id,
        &email,
        &role,
        &state.config.auth_secret,
        60 * 60 * 24 * 7,
    )
    .map_err(AppError::internal)?;

    let user = fetch_public_user_by_id(&state.db, &user_id)
        .await?
        .ok_or_else(|| AppError::unauthorized("User not found."))?;

    record_audit_event(
        &state.db,
        "auth",
        "user.signin",
        "info",
        "success",
        Some(&user.id),
        Some(&user.email),
        Some(&role),
        tenant_id.as_deref(),
        "User signed in via Rust backend",
        json!({}),
    )
    .await;

    let mut headers = HeaderMap::new();
    headers.insert(
        SET_COOKIE,
        build_session_cookie(&token, 60 * 60 * 24 * 7).parse().unwrap(),
    );
    Ok((headers, Json(json!({ "token": token, "user": user }))))
}

async fn logout() -> (HeaderMap, Json<Value>) {
    let mut headers = HeaderMap::new();
    headers.insert(SET_COOKIE, build_session_cookie("", 0).parse().unwrap());
    (headers, Json(json!({ "ok": true })))
}

async fn get_me(auth: AuthUser) -> Json<Value> {
    Json(json!({
        "user": auth.user,
        "authType": auth.auth_type,
    }))
}
