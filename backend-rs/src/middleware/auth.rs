use axum::async_trait;
use axum::extract::FromRequestParts;
use axum::http::header::{AUTHORIZATION, COOKIE};
use axum::http::request::Parts;
use chrono::Utc;
use sqlx::Row;

use crate::crypto::{hash_personal_access_token, verify_session_token};
use crate::db::fetch_public_user_by_id;
use crate::error::AppError;
use crate::models::PublicUser;
use crate::state::AppState;

pub const SESSION_COOKIE_NAME: &str = "arahint_session";

#[derive(Debug, Clone)]
pub struct AuthUser {
    pub user: PublicUser,
    pub auth_type: String,
    pub scopes: Vec<String>,
}

impl AuthUser {
    pub fn is_admin(&self) -> bool {
        self.user.role == "admin"
    }

    pub fn require_admin(&self) -> Result<(), AppError> {
        if !self.is_admin() {
            return Err(AppError::forbidden("Administrator access required."));
        }
        Ok(())
    }

    pub fn require_menu(&self, menu_id: &str) -> Result<(), AppError> {
        if self.is_admin() {
            return Ok(());
        }
        if !self.user.allowed_menus.iter().any(|m| m == menu_id) {
            return Err(AppError::forbidden(format!(
                "Access to menu '{}' is disabled for your account.",
                menu_id
            )));
        }
        Ok(())
    }
}

fn extract_cookie_token(parts: &Parts) -> Option<String> {
    let raw = parts.headers.get(COOKIE)?.to_str().ok()?;
    for pair in raw.split(';') {
        let mut kv = pair.trim().splitn(2, '=');
        let k = kv.next()?.trim();
        let v = kv.next()?.trim();
        if k == SESSION_COOKIE_NAME && !v.is_empty() {
            return Some(v.to_string());
        }
    }
    None
}

#[async_trait]
impl FromRequestParts<AppState> for AuthUser {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        let bearer = parts
            .headers
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.strip_prefix("Bearer ").or_else(|| s.strip_prefix("bearer ")))
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let token = bearer
            .or_else(|| extract_cookie_token(parts))
            .ok_or_else(|| AppError::unauthorized("Authentication required."))?;

        // Case 1: Personal Access Token (`odk_*`)
        if token.starts_with("odk_") {
            let hash = hash_personal_access_token(&token);
            let row = sqlx::query(
                "SELECT id, user_id, scopes_json, expires_at FROM personal_access_tokens WHERE token_hash = $1",
            )
            .bind(&hash)
            .fetch_optional(&state.db)
            .await?
            .ok_or_else(|| AppError::unauthorized("Invalid API key."))?;

            let expires_at: Option<String> = row.try_get("expires_at").ok().flatten();
            if let Some(exp_str) = expires_at {
                if let Ok(exp_dt) = chrono::DateTime::parse_from_rfc3339(&exp_str) {
                    if exp_dt.timestamp() < Utc::now().timestamp() {
                        return Err(AppError::unauthorized("API key has expired."));
                    }
                }
            }

            let token_id: String = row.get("id");
            let user_id: String = row.get("user_id");
            let scopes_raw: String = row.get("scopes_json");
            let scopes: Vec<String> = serde_json::from_str(&scopes_raw).unwrap_or_default();

            let _ = sqlx::query("UPDATE personal_access_tokens SET last_used_at = $1 WHERE id = $2")
                .bind(Utc::now().to_rfc3339())
                .bind(&token_id)
                .execute(&state.db)
                .await;

            let user = fetch_public_user_by_id(&state.db, &user_id)
                .await?
                .ok_or_else(|| AppError::unauthorized("User not found."))?;

            return Ok(AuthUser {
                user,
                auth_type: "pat".into(),
                scopes,
            });
        }

        // Case 2: Signed HS256 JWT session token
        let payload = verify_session_token(&token, &state.config.auth_secret)
            .ok_or_else(|| AppError::unauthorized("Session expired or invalid."))?;

        let user = fetch_public_user_by_id(&state.db, &payload.sub)
            .await?
            .ok_or_else(|| AppError::unauthorized("Account no longer exists."))?;

        Ok(AuthUser {
            user,
            auth_type: "session".into(),
            scopes: vec!["chat".into(), "models".into(), "knowledge".into(), "tools".into()],
        })
    }
}
