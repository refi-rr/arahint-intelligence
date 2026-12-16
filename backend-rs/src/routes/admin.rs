use axum::extract::{Path, State};
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use chrono::{Duration, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;
use uuid::Uuid;

use crate::access::{
    sanitize_non_admin_menus, CONFIGURABLE_NON_ADMIN_MENUS, DEFAULT_NON_ADMIN_MENUS,
};
use crate::crypto::{generate_personal_access_token, hash_password};
use crate::db::{
    fetch_public_user_by_id, get_default_non_admin_menus, row_to_public_user, set_app_setting,
    NON_ADMIN_DEFAULT_MENUS_KEY,
};
use crate::error::{AppError, AppResult};
use crate::middleware::auth::AuthUser;
use crate::models::{PersonalAccessToken, Tenant};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/admin/tenants", get(list_tenants).post(create_tenant))
        .route("/api/v1/admin/tenants/:id", delete(delete_tenant))
        .route("/api/v1/admin/users", get(list_users).post(create_user))
        .route("/api/v1/admin/users/:id/models", patch(update_user_models))
        .route("/api/v1/admin/users/:id/menus", patch(update_user_menus))
        .route("/api/v1/admin/users/:id/role", patch(update_user_role))
        .route("/api/v1/admin/users/:id/api-key", post(generate_user_api_key))
        .route(
            "/api/v1/admin/users/:user_id/api-key/:token_id",
            delete(revoke_user_api_key),
        )
        .route(
            "/api/v1/admin/settings/non-admin-menus",
            get(get_non_admin_menus).put(update_non_admin_menus),
        )
        .route("/api/tokens", get(list_tokens).post(create_token))
        .route("/api/tokens/:id", delete(revoke_token))
}

async fn list_tenants(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let rows = sqlx::query(
        "SELECT t.id, t.name, t.slug, t.plan, t.status, t.created_at,
                (SELECT COUNT(*) FROM users u WHERE u.tenant_id = t.id) AS user_count
         FROM tenants t ORDER BY t.created_at ASC",
    )
    .fetch_all(&state.db)
    .await?;

    let tenants: Vec<Tenant> = rows
        .into_iter()
        .map(|r| Tenant {
            id: r.get("id"),
            name: r.get("name"),
            slug: r.get("slug"),
            plan: r.get("plan"),
            status: r.get("status"),
            user_count: r.get("user_count"),
            created_at: r.get("created_at"),
        })
        .collect();

    Ok(Json(json!({ "tenants": tenants })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateTenantPayload {
    name: String,
    slug: Option<String>,
    plan: Option<String>,
}

async fn create_tenant(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateTenantPayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("Tenant name is required."));
    }
    let slug = body
        .slug
        .unwrap_or_else(|| {
            name.to_lowercase()
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
                .collect::<String>()
        })
        .trim_matches('-')
        .to_string();
    let plan = body.plan.unwrap_or_else(|| "starter".into());
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO tenants (id, name, slug, plan, status, created_at) VALUES ($1,$2,$3,$4,'active',$5)",
    )
    .bind(&id)
    .bind(name)
    .bind(&slug)
    .bind(&plan)
    .bind(&now)
    .execute(&state.db)
    .await?;

    Ok(Json(json!({
        "tenant": Tenant {
            id,
            name: name.to_string(),
            slug,
            plan,
            status: "active".into(),
            user_count: 0,
            created_at: now,
        },
        "user": Value::Null,
        "apiKey": Value::Null,
    })))
}

async fn delete_tenant(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let res = sqlx::query("DELETE FROM tenants WHERE id = $1")
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": res.rows_affected() > 0 })))
}

async fn list_users(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let defaults = get_default_non_admin_menus(&state.db).await;
    let rows = sqlx::query(
        "SELECT u.id, u.tenant_id, t.name AS tenant_name, u.name, u.email, u.role,
                u.allowed_models_json, u.allowed_menus_json, u.created_at
         FROM users u LEFT JOIN tenants t ON t.id = u.tenant_id
         ORDER BY u.created_at ASC",
    )
    .fetch_all(&state.db)
    .await?;

    let users: Vec<_> = rows.iter().map(|r| row_to_public_user(r, &defaults)).collect();
    Ok(Json(json!({ "users": users })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateUserPayload {
    tenant_id: Option<String>,
    name: String,
    email: String,
    password: String,
    role: Option<String>,
    allowed_model_ids: Option<Vec<String>>,
    generate_api_key: Option<bool>,
    api_key_name: Option<String>,
    scopes: Option<Vec<String>>,
    expires_in_days: Option<i64>,
}

async fn create_user(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateUserPayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    if body.name.trim().is_empty() || !body.email.contains('@') || body.password.len() < 8 {
        return Err(AppError::bad_request(
            "Valid name, email, and password (min 8 chars) are required.",
        ));
    }

    let id = Uuid::new_v4().to_string();
    let email = body.email.trim().to_lowercase();
    let role = match body.role.as_deref() {
        Some("admin") => "admin",
        Some("member") => "member",
        _ => "user",
    };
    let pw_hash = hash_password(&body.password).map_err(AppError::internal)?;
    let allowed_models = serde_json::to_string(&body.allowed_model_ids.unwrap_or_default())
        .unwrap_or_else(|_| "[]".into());
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO users (id, tenant_id, name, email, role, password_hash, allowed_models_json, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
    )
    .bind(&id)
    .bind(&body.tenant_id)
    .bind(body.name.trim())
    .bind(&email)
    .bind(role)
    .bind(&pw_hash)
    .bind(&allowed_models)
    .bind(&now)
    .execute(&state.db)
    .await?;

    let mut api_key_out = Value::Null;
    if body.generate_api_key.unwrap_or(false) {
        let (tok, plaintext) = insert_pat(
            &state,
            &id,
            body.api_key_name.as_deref().unwrap_or("Default API Key"),
            body.scopes.unwrap_or_else(|| vec!["chat".into(), "models".into()]),
            body.expires_in_days,
        )
        .await?;
        api_key_out = json!({ "token": tok, "plaintext": plaintext });
    }

    let user = fetch_public_user_by_id(&state.db, &id)
        .await?
        .ok_or_else(|| AppError::internal("Failed to reload user"))?;

    Ok(Json(json!({ "user": user, "apiKey": api_key_out })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateModelsPayload {
    allowed_model_ids: Vec<String>,
}

async fn update_user_models(
    auth: AuthUser,
    Path(user_id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<UpdateModelsPayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let json_str = serde_json::to_string(&body.allowed_model_ids).unwrap_or_else(|_| "[]".into());
    sqlx::query("UPDATE users SET allowed_models_json = $1 WHERE id = $2")
        .bind(&json_str)
        .bind(&user_id)
        .execute(&state.db)
        .await?;
    let user = fetch_public_user_by_id(&state.db, &user_id)
        .await?
        .ok_or_else(|| AppError::not_found("User not found."))?;
    Ok(Json(json!({ "user": user })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateMenusPayload {
    allowed_menus: Option<Vec<String>>,
}

async fn update_user_menus(
    auth: AuthUser,
    Path(user_id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<UpdateMenusPayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let val = body
        .allowed_menus
        .map(|arr| serde_json::to_string(&sanitize_non_admin_menus(&arr)).unwrap_or_else(|_| "[]".into()));
    sqlx::query("UPDATE users SET allowed_menus_json = $1 WHERE id = $2")
        .bind(val)
        .bind(&user_id)
        .execute(&state.db)
        .await?;
    let user = fetch_public_user_by_id(&state.db, &user_id)
        .await?
        .ok_or_else(|| AppError::not_found("User not found."))?;
    Ok(Json(json!({ "user": user })))
}

async fn get_non_admin_menus(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let menus = get_default_non_admin_menus(&state.db).await;
    Ok(Json(json!({
        "menus": menus,
        "defaults": DEFAULT_NON_ADMIN_MENUS,
        "configurable": CONFIGURABLE_NON_ADMIN_MENUS,
    })))
}

#[derive(Deserialize)]
struct UpdateDefaultMenusPayload {
    menus: Vec<String>,
}

async fn update_non_admin_menus(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<UpdateDefaultMenusPayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let sanitized = sanitize_non_admin_menus(&body.menus);
    set_app_setting(&state.db, NON_ADMIN_DEFAULT_MENUS_KEY, &json!(sanitized)).await?;
    Ok(Json(json!({ "menus": sanitized })))
}

#[derive(Deserialize)]
struct UpdateRolePayload {
    role: String,
}

async fn update_user_role(
    auth: AuthUser,
    Path(user_id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<UpdateRolePayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    if !matches!(body.role.as_str(), "admin" | "member" | "user") {
        return Err(AppError::bad_request("Invalid role."));
    }
    let res = sqlx::query("UPDATE users SET role = $1 WHERE id = $2")
        .bind(&body.role)
        .bind(&user_id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": res.rows_affected() > 0 })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreatePatPayload {
    user_id: Option<String>,
    name: String,
    scopes: Vec<String>,
    expires_in_days: Option<i64>,
}

async fn insert_pat(
    state: &AppState,
    user_id: &str,
    name: &str,
    scopes: Vec<String>,
    expires_in_days: Option<i64>,
) -> AppResult<(PersonalAccessToken, String)> {
    let (plaintext, prefix, token_hash) = generate_personal_access_token();
    let id = Uuid::new_v4().to_string();
    let now = Utc::now();
    let expires_at = expires_in_days
        .filter(|d| *d > 0)
        .map(|d| (now + Duration::days(d)).to_rfc3339());
    let created_at = now.to_rfc3339();
    let scopes_json = serde_json::to_string(&scopes).unwrap_or_else(|_| "[]".into());

    sqlx::query(
        "INSERT INTO personal_access_tokens (id, user_id, name, prefix, token_hash, scopes_json, expires_at, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
    )
    .bind(&id)
    .bind(user_id)
    .bind(name.trim())
    .bind(&prefix)
    .bind(&token_hash)
    .bind(&scopes_json)
    .bind(&expires_at)
    .bind(&created_at)
    .execute(&state.db)
    .await?;

    Ok((
        PersonalAccessToken {
            id,
            user_id: user_id.to_string(),
            name: name.trim().to_string(),
            prefix,
            scopes,
            expires_at,
            last_used_at: None,
            created_at,
            user_name: None,
            user_email: None,
            user_role: None,
        },
        plaintext,
    ))
}

async fn generate_user_api_key(
    auth: AuthUser,
    Path(user_id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<CreatePatPayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let (token, plaintext) = insert_pat(&state, &user_id, &body.name, body.scopes, body.expires_in_days).await?;
    Ok(Json(json!({ "token": token, "plaintext": plaintext })))
}

async fn revoke_user_api_key(
    auth: AuthUser,
    Path((user_id, token_id)): Path<(String, String)>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let res = sqlx::query("DELETE FROM personal_access_tokens WHERE id = $1 AND user_id = $2")
        .bind(&token_id)
        .bind(&user_id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": res.rows_affected() > 0 })))
}

async fn list_tokens(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    let rows = if auth.is_admin() {
        sqlx::query(
            "SELECT p.id, p.user_id, p.name, p.prefix, p.scopes_json, p.expires_at, p.last_used_at, p.created_at,
                    u.name AS user_name, u.email AS user_email, u.role AS user_role
             FROM personal_access_tokens p INNER JOIN users u ON u.id = p.user_id
             ORDER BY p.created_at DESC",
        )
        .fetch_all(&state.db)
        .await?
    } else {
        sqlx::query(
            "SELECT p.id, p.user_id, p.name, p.prefix, p.scopes_json, p.expires_at, p.last_used_at, p.created_at,
                    u.name AS user_name, u.email AS user_email, u.role AS user_role
             FROM personal_access_tokens p INNER JOIN users u ON u.id = p.user_id
             WHERE p.user_id = $1 ORDER BY p.created_at DESC",
        )
        .bind(&auth.user.id)
        .fetch_all(&state.db)
        .await?
    };

    let tokens: Vec<PersonalAccessToken> = rows
        .into_iter()
        .map(|r| {
            let scopes_raw: String = r.get("scopes_json");
            PersonalAccessToken {
                id: r.get("id"),
                user_id: r.get("user_id"),
                name: r.get("name"),
                prefix: r.get("prefix"),
                scopes: serde_json::from_str(&scopes_raw).unwrap_or_default(),
                expires_at: r.try_get("expires_at").ok().flatten(),
                last_used_at: r.try_get("last_used_at").ok().flatten(),
                created_at: r.get("created_at"),
                user_name: r.try_get("user_name").ok().flatten(),
                user_email: r.try_get("user_email").ok().flatten(),
                user_role: r.try_get("user_role").ok().flatten(),
            }
        })
        .collect();

    Ok(Json(json!({ "tokens": tokens })))
}

async fn create_token(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreatePatPayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let target_user = body.user_id.as_deref().unwrap_or(&auth.user.id);
    let (token, plaintext) = insert_pat(&state, target_user, &body.name, body.scopes, body.expires_in_days).await?;
    Ok(Json(json!({ "token": token, "plaintext": plaintext })))
}

async fn revoke_token(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let res = sqlx::query("DELETE FROM personal_access_tokens WHERE id = $1")
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": res.rows_affected() > 0 })))
}
