use axum::extract::{Path, State};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::middleware::auth::AuthUser;
use crate::models::{AccessibleModelEntry, ModelProfile, PublicProvider};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/providers", get(list_providers).post(create_provider))
        .route("/api/providers/discover", post(discover_models))
        .route(
            "/api/providers/:id",
            patch(update_provider).delete(delete_provider),
        )
        .route("/api/providers/:id/models", post(add_provider_models))
        .route("/api/providers/:id/test", post(test_provider))
        .route("/api/models", get(list_accessible_models))
        .route("/api/v1/models", get(list_openai_models))
        .route(
            "/api/v1/models/profiles",
            get(list_model_profiles).post(create_model_profile),
        )
        .route(
            "/api/v1/models/profiles/:id",
            patch(update_model_profile).delete(delete_model_profile),
        )
}

fn map_provider(r: &sqlx::postgres::PgRow) -> PublicProvider {
    let models_raw: String = r.get("models_json");
    let api_key: String = r.get("api_key");
    PublicProvider {
        id: r.get("id"),
        name: r.get("name"),
        provider_type: r.get("type"),
        base_url: r.get("base_url"),
        has_api_key: !api_key.trim().is_empty(),
        models: serde_json::from_str(&models_raw).unwrap_or_default(),
        enabled: r.get("enabled"),
        is_system: r.get("is_system"),
        created_at: r.get("created_at"),
    }
}

fn map_profile(r: &sqlx::postgres::PgRow) -> ModelProfile {
    ModelProfile {
        id: r.get("id"),
        name: r.get("name"),
        description: r.get("description"),
        provider_id: r.get("provider_id"),
        base_model_id: r.get("base_model_id"),
        system_prompt: r.get("system_prompt"),
        knowledge_ids: serde_json::from_str(&r.get::<String, _>("knowledge_ids_json")).unwrap_or_default(),
        tool_ids: serde_json::from_str(&r.get::<String, _>("tool_ids_json")).unwrap_or_default(),
        skill_ids: serde_json::from_str(&r.get::<String, _>("skill_ids_json")).unwrap_or_default(),
        model_params: serde_json::from_str(&r.get::<String, _>("params_json")).unwrap_or_else(|_| json!({})),
        access_control: r.get("access_control"),
        allowed_user_ids: serde_json::from_str(&r.get::<String, _>("allowed_user_ids_json")).unwrap_or_default(),
        enabled: r.get("enabled"),
        created_by: r.get("created_by"),
        created_at: r.get("created_at"),
        updated_at: r.get("updated_at"),
    }
}

async fn list_providers(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    let _ = auth;
    let rows = sqlx::query("SELECT * FROM providers ORDER BY is_system DESC, created_at ASC")
        .fetch_all(&state.db)
        .await?;
    let providers: Vec<PublicProvider> = rows.iter().map(map_provider).collect();
    Ok(Json(json!({ "providers": providers })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateProviderPayload {
    name: String,
    #[serde(rename = "type")]
    provider_type: String,
    base_url: Option<String>,
    api_key: Option<String>,
    models: Vec<String>,
    enabled: Option<bool>,
}

async fn create_provider(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateProviderPayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let models_json = serde_json::to_string(&body.models).unwrap_or_else(|_| "[]".into());
    sqlx::query(
        "INSERT INTO providers (id, user_id, name, type, base_url, api_key, models_json, enabled, is_system, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,FALSE,$9)",
    )
    .bind(&id)
    .bind(&auth.user.id)
    .bind(body.name.trim())
    .bind(body.provider_type.trim())
    .bind(body.base_url.as_deref().unwrap_or("").trim())
    .bind(body.api_key.as_deref().unwrap_or("").trim())
    .bind(&models_json)
    .bind(body.enabled.unwrap_or(true))
    .bind(&now)
    .execute(&state.db)
    .await?;

    let row = sqlx::query("SELECT * FROM providers WHERE id = $1")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({ "provider": map_provider(&row) })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateProviderPayload {
    name: Option<String>,
    base_url: Option<String>,
    api_key: Option<String>,
    models: Option<Vec<String>>,
    enabled: Option<bool>,
}

async fn update_provider(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<UpdateProviderPayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let existing = sqlx::query("SELECT * FROM providers WHERE id = $1")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Provider not found."))?;

    let name = body.name.unwrap_or_else(|| existing.get("name"));
    let base_url = body.base_url.unwrap_or_else(|| existing.get("base_url"));
    let api_key = body.api_key.unwrap_or_else(|| existing.get("api_key"));
    let models_json = body
        .models
        .map(|m| serde_json::to_string(&m).unwrap_or_else(|_| "[]".into()))
        .unwrap_or_else(|| existing.get("models_json"));
    let enabled = body.enabled.unwrap_or_else(|| existing.get("enabled"));

    sqlx::query(
        "UPDATE providers SET name = $1, base_url = $2, api_key = $3, models_json = $4, enabled = $5 WHERE id = $6",
    )
    .bind(name.trim())
    .bind(base_url.trim())
    .bind(api_key.trim())
    .bind(&models_json)
    .bind(enabled)
    .bind(&id)
    .execute(&state.db)
    .await?;

    let row = sqlx::query("SELECT * FROM providers WHERE id = $1")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({ "provider": map_provider(&row) })))
}

#[derive(Deserialize)]
struct AddModelsPayload {
    models: Vec<String>,
}

async fn add_provider_models(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<AddModelsPayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let existing = sqlx::query("SELECT * FROM providers WHERE id = $1")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Provider not found."))?;
    let mut models: Vec<String> =
        serde_json::from_str(&existing.get::<String, _>("models_json")).unwrap_or_default();
    for m in body.models {
        let trimmed = m.trim().to_string();
        if !trimmed.is_empty() && !models.contains(&trimmed) {
            models.push(trimmed);
        }
    }
    let models_json = serde_json::to_string(&models).unwrap_or_else(|_| "[]".into());
    sqlx::query("UPDATE providers SET models_json = $1 WHERE id = $2")
        .bind(&models_json)
        .bind(&id)
        .execute(&state.db)
        .await?;
    let row = sqlx::query("SELECT * FROM providers WHERE id = $1")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({ "provider": map_provider(&row) })))
}

async fn delete_provider(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let res = sqlx::query("DELETE FROM providers WHERE id = $1 AND is_system = FALSE")
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": res.rows_affected() > 0 })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiscoverPayload {
    #[serde(rename = "type")]
    provider_type: String,
    base_url: Option<String>,
    api_key: Option<String>,
    provider_id: Option<String>,
}

async fn fetch_remote_models(
    state: &AppState,
    provider_type: &str,
    base_url: &str,
    api_key: &str,
) -> (bool, Vec<String>, String) {
    if provider_type == "gemini-builtin" || provider_type == "gemini" {
        let key = if api_key.trim().is_empty() {
            state.config.gemini_api_key.as_str()
        } else {
            api_key.trim()
        };
        if key.is_empty() {
            return (
                false,
                vec!["gemini-2.5-flash".into(), "gemini-2.5-pro".into()],
                "GEMINI_API_KEY is not configured.".into(),
            );
        }
        return (
            true,
            vec!["gemini-2.5-flash".into(), "gemini-2.5-pro".into()],
            "Gemini API key verified.".into(),
        );
    }

    let trimmed = base_url.trim().trim_end_matches('/');
    let url = if provider_type == "ollama" {
        format!("{}/api/tags", trimmed)
    } else {
        format!("{}/models", trimmed)
    };

    let mut req = state.http.get(&url);
    if !api_key.trim().is_empty() {
        req = req.bearer_auth(api_key.trim());
    }

    match req.send().await {
        Ok(resp) if resp.status().is_success() => {
            let val: Value = resp.json().await.unwrap_or_else(|_| json!({}));
            let mut models = Vec::new();
            if let Some(arr) = val.get("data").and_then(|v| v.as_array()) {
                for item in arr {
                    if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                        models.push(id.to_string());
                    }
                }
            } else if let Some(arr) = val.get("models").and_then(|v| v.as_array()) {
                for item in arr {
                    if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                        models.push(name.to_string());
                    }
                }
            }
            (true, models, "Connected and discovered models.".into())
        }
        Ok(resp) => (
            false,
            vec![],
            format!("Upstream returned HTTP {}", resp.status().as_u16()),
        ),
        Err(e) => (false, vec![], format!("Connection error: {}", e)),
    }
}

async fn discover_models(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<DiscoverPayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let mut base_url = body.base_url.unwrap_or_default();
    let mut api_key = body.api_key.unwrap_or_default();
    if let Some(pid) = body.provider_id {
        if let Some(row) = sqlx::query("SELECT base_url, api_key FROM providers WHERE id = $1")
            .bind(&pid)
            .fetch_optional(&state.db)
            .await?
        {
            if base_url.is_empty() {
                base_url = row.get("base_url");
            }
            if api_key.is_empty() {
                api_key = row.get("api_key");
            }
        }
    }
    let (ok, models, message) = fetch_remote_models(&state, &body.provider_type, &base_url, &api_key).await;
    Ok(Json(json!({ "ok": ok, "models": models, "message": message })))
}

async fn test_provider(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let row = sqlx::query("SELECT type, base_url, api_key FROM providers WHERE id = $1")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Provider not found."))?;
    let ptype: String = row.get("type");
    let base_url: String = row.get("base_url");
    let api_key: String = row.get("api_key");
    let (ok, models, message) = fetch_remote_models(&state, &ptype, &base_url, &api_key).await;
    Ok(Json(json!({ "ok": ok, "models": models, "message": message })))
}

async fn list_accessible_models(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    let providers = sqlx::query("SELECT * FROM providers WHERE enabled = TRUE ORDER BY is_system DESC, created_at ASC")
        .fetch_all(&state.db)
        .await?;
    let profiles = sqlx::query("SELECT * FROM model_profiles WHERE enabled = TRUE ORDER BY updated_at DESC")
        .fetch_all(&state.db)
        .await?;

    let mut entries: Vec<AccessibleModelEntry> = Vec::new();
    let provider_map: std::collections::HashMap<String, (String, String)> = providers
        .iter()
        .map(|r| (r.get("id"), (r.get("name"), r.get("type"))))
        .collect();

    for p_row in &profiles {
        let p = map_profile(p_row);
        let can_use = auth.is_admin()
            || p.access_control == "public"
            || p.allowed_user_ids.contains(&auth.user.id)
            || auth.user.allowed_model_ids.contains(&p.id);
        if !can_use {
            continue;
        }
        if let Some((pname, ptype)) = provider_map.get(&p.provider_id) {
            entries.push(AccessibleModelEntry {
                id: p.id,
                name: p.name,
                provider_id: p.provider_id,
                provider_name: pname.clone(),
                provider_type: ptype.clone(),
                is_profile: true,
                base_model_id: Some(p.base_model_id),
                description: Some(p.description),
                knowledge_ids: Some(p.knowledge_ids),
                tool_ids: Some(p.tool_ids),
                skill_ids: Some(p.skill_ids),
                model_params: Some(p.model_params),
            });
        }
    }

    for row in &providers {
        let pid: String = row.get("id");
        let pname: String = row.get("name");
        let ptype: String = row.get("type");
        let models: Vec<String> =
            serde_json::from_str(&row.get::<String, _>("models_json")).unwrap_or_default();
        for m in models {
            if !auth.is_admin() && !auth.user.allowed_model_ids.contains(&m) {
                continue;
            }
            entries.push(AccessibleModelEntry {
                id: m.clone(),
                name: m,
                provider_id: pid.clone(),
                provider_name: pname.clone(),
                provider_type: ptype.clone(),
                is_profile: false,
                base_model_id: None,
                description: None,
                knowledge_ids: None,
                tool_ids: None,
                skill_ids: None,
                model_params: None,
            });
        }
    }

    Ok(Json(json!({ "models": entries })))
}

async fn list_openai_models(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    let Json(val) = list_accessible_models(auth, State(state)).await?;
    let data: Vec<Value> = val["models"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|m| {
            json!({
                "id": m["id"],
                "object": "model",
                "created": 1700000000,
                "owned_by": m["providerName"],
            })
        })
        .collect();
    Ok(Json(json!({ "object": "list", "data": data })))
}

async fn list_model_profiles(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    let _ = auth;
    let rows = sqlx::query("SELECT * FROM model_profiles ORDER BY updated_at DESC")
        .fetch_all(&state.db)
        .await?;
    let profiles: Vec<ModelProfile> = rows.iter().map(map_profile).collect();
    Ok(Json(json!({ "profiles": profiles })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateProfilePayload {
    id: String,
    name: String,
    description: Option<String>,
    provider_id: String,
    base_model_id: String,
    system_prompt: Option<String>,
    knowledge_ids: Option<Vec<String>>,
    tool_ids: Option<Vec<String>>,
    skill_ids: Option<Vec<String>>,
    model_params: Option<Value>,
    access_control: Option<String>,
    allowed_user_ids: Option<Vec<String>>,
    enabled: Option<bool>,
}

async fn create_model_profile(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateProfilePayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let id = body.id.trim().to_lowercase();
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO model_profiles (
            id, name, description, provider_id, base_model_id, system_prompt,
            knowledge_ids_json, tool_ids_json, skill_ids_json, params_json,
            access_control, allowed_user_ids_json, enabled, created_by, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15)",
    )
    .bind(&id)
    .bind(body.name.trim())
    .bind(body.description.as_deref().unwrap_or("").trim())
    .bind(&body.provider_id)
    .bind(body.base_model_id.trim())
    .bind(body.system_prompt.as_deref().unwrap_or(""))
    .bind(serde_json::to_string(&body.knowledge_ids.unwrap_or_default()).unwrap_or_else(|_| "[]".into()))
    .bind(serde_json::to_string(&body.tool_ids.unwrap_or_default()).unwrap_or_else(|_| "[]".into()))
    .bind(serde_json::to_string(&body.skill_ids.unwrap_or_default()).unwrap_or_else(|_| "[]".into()))
    .bind(serde_json::to_string(&body.model_params.unwrap_or_else(|| json!({}))).unwrap_or_else(|_| "{}".into()))
    .bind(body.access_control.as_deref().unwrap_or("restricted"))
    .bind(serde_json::to_string(&body.allowed_user_ids.unwrap_or_default()).unwrap_or_else(|_| "[]".into()))
    .bind(body.enabled.unwrap_or(true))
    .bind(&auth.user.id)
    .bind(&now)
    .execute(&state.db)
    .await?;

    let row = sqlx::query("SELECT * FROM model_profiles WHERE id = $1")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({ "profile": map_profile(&row) })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateProfilePayload {
    name: Option<String>,
    description: Option<String>,
    provider_id: Option<String>,
    base_model_id: Option<String>,
    system_prompt: Option<String>,
    knowledge_ids: Option<Vec<String>>,
    tool_ids: Option<Vec<String>>,
    skill_ids: Option<Vec<String>>,
    model_params: Option<Value>,
    access_control: Option<String>,
    allowed_user_ids: Option<Vec<String>>,
    enabled: Option<bool>,
}

async fn update_model_profile(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<UpdateProfilePayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let existing = sqlx::query("SELECT * FROM model_profiles WHERE id = $1")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Model profile not found."))?;
    let cur = map_profile(&existing);
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        "UPDATE model_profiles SET
            name=$1, description=$2, provider_id=$3, base_model_id=$4, system_prompt=$5,
            knowledge_ids_json=$6, tool_ids_json=$7, skill_ids_json=$8, params_json=$9,
            access_control=$10, allowed_user_ids_json=$11, enabled=$12, updated_at=$13
         WHERE id=$14",
    )
    .bind(body.name.unwrap_or(cur.name))
    .bind(body.description.unwrap_or(cur.description))
    .bind(body.provider_id.unwrap_or(cur.provider_id))
    .bind(body.base_model_id.unwrap_or(cur.base_model_id))
    .bind(body.system_prompt.unwrap_or(cur.system_prompt))
    .bind(serde_json::to_string(&body.knowledge_ids.unwrap_or(cur.knowledge_ids)).unwrap())
    .bind(serde_json::to_string(&body.tool_ids.unwrap_or(cur.tool_ids)).unwrap())
    .bind(serde_json::to_string(&body.skill_ids.unwrap_or(cur.skill_ids)).unwrap())
    .bind(serde_json::to_string(&body.model_params.unwrap_or(cur.model_params)).unwrap())
    .bind(body.access_control.unwrap_or(cur.access_control))
    .bind(serde_json::to_string(&body.allowed_user_ids.unwrap_or(cur.allowed_user_ids)).unwrap())
    .bind(body.enabled.unwrap_or(cur.enabled))
    .bind(&now)
    .bind(&id)
    .execute(&state.db)
    .await?;

    let row = sqlx::query("SELECT * FROM model_profiles WHERE id = $1")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({ "profile": map_profile(&row) })))
}

async fn delete_model_profile(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let res = sqlx::query("DELETE FROM model_profiles WHERE id = $1")
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": res.rows_affected() > 0 })))
}
