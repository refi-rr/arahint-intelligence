use std::sync::atomic::Ordering;

use axum::extract::{Query, State};
use axum::http::header::{AUTHORIZATION, CONTENT_TYPE};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;

use crate::error::{AppError, AppResult};
use crate::middleware::auth::AuthUser;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/metrics", get(prometheus_metrics))
        .route("/api/observability/metrics-summary", get(metrics_summary))
        .route("/api/observability/audit-logs", get(list_audit_logs))
        .route("/api/observability/audit-logs/export", get(export_audit_logs))
}

async fn prometheus_metrics(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, AppError> {
    if !state.config.prometheus_scrape_token.trim().is_empty() {
        let supplied = headers
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.strip_prefix("Bearer "))
            .unwrap_or("");
        if supplied != state.config.prometheus_scrape_token.trim() {
            return Err(AppError::unauthorized("Invalid Prometheus scrape token."));
        }
    }

    let body = format!(
        "# HELP arahint_uptime_seconds Rust Forge backend uptime in seconds\n\
         # TYPE arahint_uptime_seconds gauge\n\
         arahint_uptime_seconds {}\n\
         # HELP arahint_http_requests_total Total HTTP requests\n\
         # TYPE arahint_http_requests_total counter\n\
         arahint_http_requests_total {}\n\
         # HELP arahint_ai_requests_total Total AI gateway completions\n\
         # TYPE arahint_ai_requests_total counter\n\
         arahint_ai_requests_total {}\n\
         # HELP arahint_ai_tokens_total Total AI tokens processed\n\
         # TYPE arahint_ai_tokens_total counter\n\
         arahint_ai_tokens_total {}\n\
         # HELP arahint_tool_executions_total Total tool executions\n\
         # TYPE arahint_tool_executions_total counter\n\
         arahint_tool_executions_total {}\n\
         # HELP arahint_workflow_runs_total Total workflow runs\n\
         # TYPE arahint_workflow_runs_total counter\n\
         arahint_workflow_runs_total {}\n",
        state.metrics.uptime_seconds(),
        state.metrics.total_requests.load(Ordering::Relaxed),
        state.metrics.ai_requests.load(Ordering::Relaxed),
        state.metrics.ai_tokens_total.load(Ordering::Relaxed),
        state.metrics.tool_executions.load(Ordering::Relaxed),
        state.metrics.workflow_runs.load(Ordering::Relaxed),
    );

    Ok((
        StatusCode::OK,
        [(CONTENT_TYPE, "text/plain; version=0.0.4; charset=utf-8")],
        body,
    ))
}

async fn metrics_summary(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    Ok(Json(json!({
        "uptimeSeconds": state.metrics.uptime_seconds(),
        "totalRequests": state.metrics.total_requests.load(Ordering::Relaxed),
        "totalErrors": state.metrics.total_errors.load(Ordering::Relaxed),
        "aiRequests": state.metrics.ai_requests.load(Ordering::Relaxed),
        "aiTokensTotal": state.metrics.ai_tokens_total.load(Ordering::Relaxed),
        "toolExecutions": state.metrics.tool_executions.load(Ordering::Relaxed),
        "workflowRuns": state.metrics.workflow_runs.load(Ordering::Relaxed),
        "runtime": "rust-forge-axum",
    })))
}

#[derive(Deserialize)]
struct AuditQuery {
    category: Option<String>,
    severity: Option<String>,
    outcome: Option<String>,
    search: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
    format: Option<String>,
}

async fn list_audit_logs(
    auth: AuthUser,
    Query(q): Query<AuditQuery>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let limit = q.limit.unwrap_or(50).clamp(1, 500);
    let offset = q.offset.unwrap_or(0).max(0);
    let search = q.search.as_deref().unwrap_or("").trim().to_lowercase();
    let search_like = format!("%{}%", search);

    let rows = sqlx::query(
        "SELECT * FROM audit_logs
         WHERE ($1 = '' OR category = $1)
           AND ($2 = '' OR severity = $2)
           AND ($3 = '' OR outcome = $3)
           AND ($4 = '%%' OR LOWER(summary) LIKE $4 OR LOWER(action) LIKE $4)
         ORDER BY timestamp DESC
         LIMIT $5 OFFSET $6",
    )
    .bind(q.category.as_deref().unwrap_or(""))
    .bind(q.severity.as_deref().unwrap_or(""))
    .bind(q.outcome.as_deref().unwrap_or(""))
    .bind(&search_like)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await?;

    let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_logs")
        .fetch_one(&state.db)
        .await?;

    let logs: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.get::<String, _>("id"),
                "requestId": r.get::<String, _>("request_id"),
                "timestamp": r.get::<String, _>("timestamp"),
                "category": r.get::<String, _>("category"),
                "action": r.get::<String, _>("action"),
                "severity": r.get::<String, _>("severity"),
                "outcome": r.get::<String, _>("outcome"),
                "actorId": r.try_get::<String, _>("actor_id").ok(),
                "actorEmail": r.try_get::<String, _>("actor_email").ok(),
                "actorRole": r.try_get::<String, _>("actor_role").ok(),
                "tenantId": r.try_get::<String, _>("tenant_id").ok(),
                "durationMs": r.get::<i64, _>("duration_ms"),
                "summary": r.get::<String, _>("summary"),
                "metadata": serde_json::from_str::<Value>(&r.get::<String, _>("metadata_json")).unwrap_or_else(|_| json!({})),
            })
        })
        .collect();

    Ok(Json(json!({
        "logs": logs,
        "total": total,
        "stats": { "total": total, "failures": 0, "warnings": 0 },
    })))
}

async fn export_audit_logs(
    auth: AuthUser,
    Query(q): Query<AuditQuery>,
    State(state): State<AppState>,
) -> AppResult<impl IntoResponse> {
    auth.require_admin()?;
    let fmt = q.format.as_deref().unwrap_or("jsonl").to_string();
    let rows = sqlx::query("SELECT timestamp, category, action, severity, outcome, actor_email, summary FROM audit_logs ORDER BY timestamp DESC LIMIT 1000")
        .fetch_all(&state.db)
        .await?;

    if fmt == "csv" {
        let mut out = String::from("timestamp,category,action,severity,outcome,actor_email,summary\n");
        for r in rows {
            let summary = r.get::<String, _>("summary").replace('"', "\"\"");
            out.push_str(&format!(
                "{},{},{},{},{},{},\"{}\"\n",
                r.get::<String, _>("timestamp"),
                r.get::<String, _>("category"),
                r.get::<String, _>("action"),
                r.get::<String, _>("severity"),
                r.get::<String, _>("outcome"),
                r.try_get::<String, _>("actor_email").ok().unwrap_or_default(),
                summary,
            ));
        }
        return Ok((StatusCode::OK, [(CONTENT_TYPE, "text/csv; charset=utf-8")], out));
    }

    let mut out = String::new();
    for r in rows {
        let line = json!({
            "timestamp": r.get::<String, _>("timestamp"),
            "category": r.get::<String, _>("category"),
            "action": r.get::<String, _>("action"),
            "severity": r.get::<String, _>("severity"),
            "outcome": r.get::<String, _>("outcome"),
            "actorEmail": r.try_get::<String, _>("actor_email").ok(),
            "summary": r.get::<String, _>("summary"),
        });
        out.push_str(&line.to_string());
        out.push('\n');
    }
    Ok((
        StatusCode::OK,
        [(CONTENT_TYPE, "application/x-ndjson; charset=utf-8")],
        out,
    ))
}
