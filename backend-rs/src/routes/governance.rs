use axum::extract::{Path, State};
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;
use uuid::Uuid;

use crate::db::set_app_setting;
use crate::error::AppResult;
use crate::middleware::auth::AuthUser;
use crate::services::governance::{
    apply_pii_masking, evaluate_guardrails, get_kill_switch, KillSwitchState, KILL_SWITCH_KEY,
};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/governance/status", get(status))
        .route("/api/governance/usage", get(usage))
        .route("/api/governance/limits", get(list_limits).put(upsert_limit))
        .route("/api/governance/limits/:id", delete(delete_limit))
        .route(
            "/api/governance/guardrails",
            get(list_guardrails).post(create_guardrail),
        )
        .route(
            "/api/governance/guardrails/:id",
            patch(update_guardrail).delete(delete_guardrail),
        )
        .route("/api/governance/pii", get(list_pii).post(create_pii))
        .route(
            "/api/governance/pii/:id",
            patch(update_pii).delete(delete_pii),
        )
        .route(
            "/api/governance/kill-switch",
            get(get_ks).put(update_ks),
        )
        .route("/api/governance/test-policy", post(test_policy))
}

async fn status(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    let ks = get_kill_switch(&state.db).await;
    let today = Utc::now().format("%Y-%m-%d").to_string();
    let month = Utc::now().format("%Y-%m").to_string();
    let today_like = format!("{}%", today);
    let month_like = format!("{}%", month);

    let user_daily: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(total_tokens), 0)::bigint FROM usage_logs WHERE user_id = $1 AND created_at LIKE $2",
    )
    .bind(&auth.user.id)
    .bind(&today_like)
    .fetch_one(&state.db)
    .await?;

    let user_monthly: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(total_tokens), 0)::bigint FROM usage_logs WHERE user_id = $1 AND created_at LIKE $2",
    )
    .bind(&auth.user.id)
    .bind(&month_like)
    .fetch_one(&state.db)
    .await?;

    let global_daily: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(total_tokens), 0)::bigint FROM usage_logs WHERE created_at LIKE $1",
    )
    .bind(&today_like)
    .fetch_one(&state.db)
    .await?;

    let global_monthly: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(total_tokens), 0)::bigint FROM usage_logs WHERE created_at LIKE $1",
    )
    .bind(&month_like)
    .fetch_one(&state.db)
    .await?;

    let limit_rows = sqlx::query("SELECT * FROM token_limits WHERE enabled = TRUE")
        .fetch_all(&state.db)
        .await?;
    let limits: Vec<Value> = limit_rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.get::<String, _>("id"),
                "scopeType": r.get::<String, _>("scope_type"),
                "scopeId": r.get::<String, _>("scope_id"),
                "dailyTokenLimit": r.try_get::<i64, _>("daily_token_limit").ok(),
                "monthlyTokenLimit": r.try_get::<i64, _>("monthly_token_limit").ok(),
                "maxTokensPerRequest": r.try_get::<i64, _>("max_tokens_per_request").ok(),
                "enabled": r.get::<bool, _>("enabled"),
                "updatedAt": r.get::<String, _>("updated_at"),
            })
        })
        .collect();

    Ok(Json(json!({
        "killSwitch": ks,
        "usage": {
            "userDaily": user_daily,
            "userMonthly": user_monthly,
            "tenantDaily": user_daily,
            "tenantMonthly": user_monthly,
            "globalDaily": global_daily,
            "globalMonthly": global_monthly,
        },
        "applicableLimits": limits,
    })))
}

async fn usage(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    let rows = if auth.is_admin() {
        sqlx::query("SELECT * FROM usage_logs ORDER BY created_at DESC LIMIT 200")
            .fetch_all(&state.db)
            .await?
    } else {
        sqlx::query("SELECT * FROM usage_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200")
            .bind(&auth.user.id)
            .fetch_all(&state.db)
            .await?
    };

    let mut total_tokens: i64 = 0;
    let mut total_cost: f64 = 0.0;
    let mut blocked_requests: i64 = 0;
    let mut pii_redactions: i64 = 0;

    let recent_logs: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            let tt: i64 = r.get("total_tokens");
            let cost: f64 = r.get("estimated_cost_usd");
            let status: String = r.get("status");
            let pii: i32 = r.get("pii_masked_count");
            total_tokens += tt;
            total_cost += cost;
            if status == "blocked" {
                blocked_requests += 1;
            }
            pii_redactions += pii as i64;
            json!({
                "id": r.get::<String, _>("id"),
                "userId": r.get::<String, _>("user_id"),
                "tenantId": r.try_get::<String, _>("tenant_id").ok(),
                "modelId": r.get::<String, _>("model_id"),
                "providerId": r.get::<String, _>("provider_id"),
                "promptTokens": r.get::<i64, _>("prompt_tokens"),
                "completionTokens": r.get::<i64, _>("completion_tokens"),
                "totalTokens": tt,
                "estimatedCostUsd": cost,
                "latencyMs": r.get::<i64, _>("latency_ms"),
                "status": status,
                "guardrailAction": r.try_get::<String, _>("guardrail_action").ok(),
                "piiMaskedCount": pii,
                "createdAt": r.get::<String, _>("created_at"),
            })
        })
        .collect();

    Ok(Json(json!({
        "summary": {
            "totalRequests": recent_logs.len(),
            "totalTokens": total_tokens,
            "estimatedCostUsd": total_cost,
            "blockedRequests": blocked_requests,
            "piiRedactions": pii_redactions,
        },
        "recentLogs": recent_logs,
        "byModel": [],
        "byUser": [],
    })))
}

async fn list_limits(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let rows = sqlx::query("SELECT * FROM token_limits ORDER BY updated_at DESC")
        .fetch_all(&state.db)
        .await?;
    let limits: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.get::<String, _>("id"),
                "scopeType": r.get::<String, _>("scope_type"),
                "scopeId": r.get::<String, _>("scope_id"),
                "dailyTokenLimit": r.try_get::<i64, _>("daily_token_limit").ok(),
                "monthlyTokenLimit": r.try_get::<i64, _>("monthly_token_limit").ok(),
                "maxTokensPerRequest": r.try_get::<i64, _>("max_tokens_per_request").ok(),
                "enabled": r.get::<bool, _>("enabled"),
                "updatedAt": r.get::<String, _>("updated_at"),
            })
        })
        .collect();
    Ok(Json(json!({ "limits": limits })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertLimitPayload {
    scope_type: String,
    scope_id: String,
    daily_token_limit: Option<i64>,
    monthly_token_limit: Option<i64>,
    max_tokens_per_request: Option<i64>,
    enabled: bool,
}

async fn upsert_limit(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<UpsertLimitPayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO token_limits (id, scope_type, scope_id, daily_token_limit, monthly_token_limit, max_tokens_per_request, enabled, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (scope_type, scope_id) DO UPDATE SET
           daily_token_limit=EXCLUDED.daily_token_limit,
           monthly_token_limit=EXCLUDED.monthly_token_limit,
           max_tokens_per_request=EXCLUDED.max_tokens_per_request,
           enabled=EXCLUDED.enabled,
           updated_at=EXCLUDED.updated_at",
    )
    .bind(&id)
    .bind(&body.scope_type)
    .bind(&body.scope_id)
    .bind(body.daily_token_limit)
    .bind(body.monthly_token_limit)
    .bind(body.max_tokens_per_request)
    .bind(body.enabled)
    .bind(&now)
    .execute(&state.db)
    .await?;

    Ok(Json(json!({
        "limit": {
            "id": id,
            "scopeType": body.scope_type,
            "scopeId": body.scope_id,
            "dailyTokenLimit": body.daily_token_limit,
            "monthlyTokenLimit": body.monthly_token_limit,
            "maxTokensPerRequest": body.max_tokens_per_request,
            "enabled": body.enabled,
            "updatedAt": now,
        }
    })))
}

async fn delete_limit(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let res = sqlx::query("DELETE FROM token_limits WHERE id = $1")
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": res.rows_affected() > 0 })))
}

async fn list_guardrails(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    let _ = auth;
    let rows = sqlx::query("SELECT * FROM guardrail_rules ORDER BY is_builtin DESC, created_at ASC")
        .fetch_all(&state.db)
        .await?;
    let guardrails: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.get::<String, _>("id"),
                "name": r.get::<String, _>("name"),
                "description": r.get::<String, _>("description"),
                "ruleType": r.get::<String, _>("rule_type"),
                "pattern": r.get::<String, _>("pattern"),
                "direction": r.get::<String, _>("direction"),
                "action": r.get::<String, _>("action"),
                "blockMessage": r.get::<String, _>("block_message"),
                "enabled": r.get::<bool, _>("enabled"),
                "isBuiltin": r.get::<bool, _>("is_builtin"),
                "createdAt": r.get::<String, _>("created_at"),
            })
        })
        .collect();
    Ok(Json(json!({ "guardrails": guardrails })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateGuardrailPayload {
    name: String,
    description: Option<String>,
    rule_type: String,
    pattern: String,
    direction: String,
    action: String,
    block_message: Option<String>,
    enabled: Option<bool>,
}

async fn create_guardrail(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateGuardrailPayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO guardrail_rules (id, name, description, rule_type, pattern, direction, action, block_message, enabled, is_builtin, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,FALSE,$10)",
    )
    .bind(&id)
    .bind(body.name.trim())
    .bind(body.description.as_deref().unwrap_or(""))
    .bind(&body.rule_type)
    .bind(&body.pattern)
    .bind(&body.direction)
    .bind(&body.action)
    .bind(body.block_message.as_deref().unwrap_or(""))
    .bind(body.enabled.unwrap_or(true))
    .bind(&now)
    .execute(&state.db)
    .await?;
    Ok(Json(json!({
        "guardrail": {
            "id": id,
            "name": body.name.trim(),
            "description": body.description.unwrap_or_default(),
            "ruleType": body.rule_type,
            "pattern": body.pattern,
            "direction": body.direction,
            "action": body.action,
            "blockMessage": body.block_message.unwrap_or_default(),
            "enabled": body.enabled.unwrap_or(true),
            "isBuiltin": false,
            "createdAt": now,
        }
    })))
}

async fn update_guardrail(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    if let Some(enabled) = body.get("enabled").and_then(|v| v.as_bool()) {
        sqlx::query("UPDATE guardrail_rules SET enabled = $1 WHERE id = $2")
            .bind(enabled)
            .bind(&id)
            .execute(&state.db)
            .await?;
    }
    if let Some(pattern) = body.get("pattern").and_then(|v| v.as_str()) {
        sqlx::query("UPDATE guardrail_rules SET pattern = $1 WHERE id = $2")
            .bind(pattern)
            .bind(&id)
            .execute(&state.db)
            .await?;
    }
    Ok(Json(json!({ "guardrail": { "id": id } })))
}

async fn delete_guardrail(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let res = sqlx::query("DELETE FROM guardrail_rules WHERE id = $1 AND is_builtin = FALSE")
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": res.rows_affected() > 0 })))
}

async fn list_pii(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    let _ = auth;
    let rows = sqlx::query("SELECT * FROM pii_rules ORDER BY is_builtin DESC, created_at ASC")
        .fetch_all(&state.db)
        .await?;
    let pii_rules: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.get::<String, _>("id"),
                "name": r.get::<String, _>("name"),
                "ruleType": r.get::<String, _>("rule_type"),
                "pattern": r.get::<String, _>("pattern"),
                "replacement": r.get::<String, _>("replacement"),
                "direction": r.get::<String, _>("direction"),
                "enabled": r.get::<bool, _>("enabled"),
                "isBuiltin": r.get::<bool, _>("is_builtin"),
                "createdAt": r.get::<String, _>("created_at"),
            })
        })
        .collect();
    Ok(Json(json!({ "piiRules": pii_rules })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreatePiiPayload {
    name: String,
    rule_type: String,
    pattern: String,
    replacement: String,
    direction: String,
    enabled: Option<bool>,
}

async fn create_pii(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreatePiiPayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO pii_rules (id, name, rule_type, pattern, replacement, direction, enabled, is_builtin, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,FALSE,$8)",
    )
    .bind(&id)
    .bind(body.name.trim())
    .bind(&body.rule_type)
    .bind(&body.pattern)
    .bind(&body.replacement)
    .bind(&body.direction)
    .bind(body.enabled.unwrap_or(true))
    .bind(&now)
    .execute(&state.db)
    .await?;
    Ok(Json(json!({
        "piiRule": {
            "id": id,
            "name": body.name.trim(),
            "ruleType": body.rule_type,
            "pattern": body.pattern,
            "replacement": body.replacement,
            "direction": body.direction,
            "enabled": body.enabled.unwrap_or(true),
            "isBuiltin": false,
            "createdAt": now,
        }
    })))
}

async fn update_pii(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    if let Some(enabled) = body.get("enabled").and_then(|v| v.as_bool()) {
        sqlx::query("UPDATE pii_rules SET enabled = $1 WHERE id = $2")
            .bind(enabled)
            .bind(&id)
            .execute(&state.db)
            .await?;
    }
    Ok(Json(json!({ "piiRule": { "id": id } })))
}

async fn delete_pii(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let res = sqlx::query("DELETE FROM pii_rules WHERE id = $1 AND is_builtin = FALSE")
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": res.rows_affected() > 0 })))
}

async fn get_ks(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    let _ = auth;
    Ok(Json(json!({ "killSwitch": get_kill_switch(&state.db).await })))
}

async fn update_ks(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let mut ks = get_kill_switch(&state.db).await;
    if let Some(e) = body.get("enabled").and_then(|v| v.as_bool()) {
        ks.enabled = e;
    }
    if let Some(r) = body.get("reason").and_then(|v| v.as_str()) {
        ks.reason = r.to_string();
    }
    if let Some(a) = body.get("allowAdmins").and_then(|v| v.as_bool()) {
        ks.allow_admins = a;
    }
    ks.updated_at = Some(Utc::now().to_rfc3339());
    ks.updated_by = Some(auth.user.email.clone());
    set_app_setting(&state.db, KILL_SWITCH_KEY, &serde_json::to_value(&ks).unwrap()).await?;
    Ok(Json(json!({ "killSwitch": ks })))
}

#[derive(Deserialize)]
struct TestPolicyPayload {
    text: String,
    direction: String,
}

async fn test_policy(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<TestPolicyPayload>,
) -> AppResult<Json<Value>> {
    let _ = auth;
    let pii = apply_pii_masking(&state.db, &body.text, &body.direction).await;
    let gr = evaluate_guardrails(&state.db, &pii.masked_text, &body.direction).await;
    Ok(Json(json!({
        "originalText": body.text,
        "direction": body.direction,
        "pii": {
            "maskedText": pii.masked_text,
            "redactionCount": pii.redaction_count,
            "matches": pii.matches,
        },
        "guardrails": {
            "allowed": gr.allowed,
            "action": gr.action,
            "blockMessage": gr.block_message,
            "sanitizedText": gr.sanitized_text,
            "hits": gr.hits,
        },
        "finalText": gr.sanitized_text,
    })))
}
