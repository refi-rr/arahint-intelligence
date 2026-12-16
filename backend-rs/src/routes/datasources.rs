use std::time::Instant;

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
use crate::models::PublicDataSourceRecord;
use crate::services::connectors::{
    execute_connector_query, integration_catalog, mask_connection_uri, ConnectorQueryInput,
};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/datasources/catalog", get(list_catalog))
        .route("/api/datasources", get(list_sources).post(create_source))
        .route("/api/v1/datasources", get(list_sources).post(create_source))
        .route("/api/datasources/smart-query", post(smart_query))
        .route(
            "/api/datasources/:id",
            patch(update_source).delete(delete_source),
        )
        .route("/api/datasources/:id/test", post(test_source))
        .route("/api/datasources/:id/query", post(query_source))
}

fn map_public_source(r: &sqlx::postgres::PgRow) -> PublicDataSourceRecord {
    let kind: String = r.get("kind");
    let uri: String = r.get("connection_uri");
    let secret: String = r.get("auth_header_value");
    PublicDataSourceRecord {
        id: r.get("id"),
        name: r.get("name"),
        kind: kind.clone(),
        description: r.get("description"),
        tags: serde_json::from_str(&r.get::<String, _>("tags_json")).unwrap_or_default(),
        read_only: true,
        connection_display: mask_connection_uri(&kind, &uri),
        auth_header_name: r.get("auth_header_name"),
        has_auth_secret: !secret.trim().is_empty(),
        endpoints: serde_json::from_str(&r.get::<String, _>("endpoints_json")).unwrap_or_else(|_| json!([])),
        tables: serde_json::from_str(&r.get::<String, _>("tables_json")).unwrap_or_else(|_| json!([])),
        schema_summary: r.get("schema_summary"),
        enabled: r.get("enabled"),
        last_tested_at: r.try_get("last_tested_at").ok().flatten(),
        last_status: r.get("last_status"),
        last_error: r.try_get("last_error").ok().flatten(),
        created_by: r.get("created_by"),
        created_at: r.get("created_at"),
        updated_at: r.get("updated_at"),
    }
}

async fn list_catalog(auth: AuthUser) -> AppResult<Json<Value>> {
    auth.require_menu("datasources")?;
    Ok(Json(json!({ "presets": integration_catalog() })))
}

async fn list_sources(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    auth.require_menu("datasources")?;
    let rows = sqlx::query("SELECT * FROM data_sources ORDER BY created_at DESC")
        .fetch_all(&state.db)
        .await?;
    let sources: Vec<PublicDataSourceRecord> = rows.iter().map(map_public_source).collect();
    Ok(Json(json!({ "sources": sources })))
}

async fn create_source(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO data_sources (
            id, name, kind, description, tags_json, connection_uri,
            auth_header_name, auth_header_value, endpoints_json, tables_json,
            schema_summary, enabled, last_status, created_by, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'[]','',$10,'untested',$11,$12,$12)",
    )
    .bind(&id)
    .bind(body.get("name").and_then(|v| v.as_str()).unwrap_or("Data Source").trim())
    .bind(body.get("kind").and_then(|v| v.as_str()).unwrap_or("postgres").trim())
    .bind(body.get("description").and_then(|v| v.as_str()).unwrap_or(""))
    .bind(body.get("tags").map(|v| v.to_string()).unwrap_or_else(|| "[]".into()))
    .bind(body.get("connectionUri").and_then(|v| v.as_str()).unwrap_or("").trim())
    .bind(body.get("authHeaderName").and_then(|v| v.as_str()).unwrap_or(""))
    .bind(body.get("authHeaderValue").and_then(|v| v.as_str()).unwrap_or(""))
    .bind(body.get("endpoints").map(|v| v.to_string()).unwrap_or_else(|| "[]".into()))
    .bind(body.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true))
    .bind(&auth.user.id)
    .bind(&now)
    .execute(&state.db)
    .await?;

    let row = sqlx::query("SELECT * FROM data_sources WHERE id = $1")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({ "source": map_public_source(&row) })))
}

async fn update_source(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let existing = sqlx::query("SELECT * FROM data_sources WHERE id = $1")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Data source not found."))?;
    let now = Utc::now().to_rfc3339();
    let cur_name: String = existing.get("name");
    let cur_desc: String = existing.get("description");
    let cur_uri: String = existing.get("connection_uri");
    let cur_ah_name: String = existing.get("auth_header_name");
    let cur_ah_val: String = existing.get("auth_header_value");
    let cur_tags: String = existing.get("tags_json");
    let cur_eps: String = existing.get("endpoints_json");
    let cur_enabled: bool = existing.get("enabled");

    sqlx::query(
        "UPDATE data_sources SET name=$1, description=$2, tags_json=$3, connection_uri=$4,
                                 auth_header_name=$5, auth_header_value=$6, endpoints_json=$7,
                                 enabled=$8, updated_at=$9
         WHERE id=$10",
    )
    .bind(body.get("name").and_then(|v| v.as_str()).unwrap_or(&cur_name))
    .bind(body.get("description").and_then(|v| v.as_str()).unwrap_or(&cur_desc))
    .bind(body.get("tags").map(|v| v.to_string()).unwrap_or(cur_tags))
    .bind(body.get("connectionUri").and_then(|v| v.as_str()).unwrap_or(&cur_uri))
    .bind(body.get("authHeaderName").and_then(|v| v.as_str()).unwrap_or(&cur_ah_name))
    .bind(body.get("authHeaderValue").and_then(|v| v.as_str()).unwrap_or(&cur_ah_val))
    .bind(body.get("endpoints").map(|v| v.to_string()).unwrap_or(cur_eps))
    .bind(body.get("enabled").and_then(|v| v.as_bool()).unwrap_or(cur_enabled))
    .bind(&now)
    .bind(&id)
    .execute(&state.db)
    .await?;

    let row = sqlx::query("SELECT * FROM data_sources WHERE id = $1")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({ "source": map_public_source(&row) })))
}

async fn delete_source(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let res = sqlx::query("DELETE FROM data_sources WHERE id = $1")
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": res.rows_affected() > 0 })))
}

async fn test_source(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_menu("datasources")?;
    let row = sqlx::query("SELECT * FROM data_sources WHERE id = $1")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Data source not found."))?;
    let kind: String = row.get("kind");
    let uri: String = row.get("connection_uri");
    let ah_name: String = row.get("auth_header_name");
    let ah_val: String = row.get("auth_header_value");

    let t0 = Instant::now();
    let res = execute_connector_query(
        &state,
        &kind,
        &uri,
        &ah_name,
        &ah_val,
        ConnectorQueryInput {
            sql: None,
            query: None,
            promql: None,
            command: None,
            prefix_or_key: None,
            endpoint_path: None,
        },
    )
    .await;

    let now = Utc::now().to_rfc3339();
    let (ok, message, status_str, err_opt) = match res {
        Ok(_) => (
            true,
            format!("Read-only {} connection verified.", kind),
            "connected",
            None,
        ),
        Err(e) => {
            let msg = e.to_string();
            (false, msg.clone(), "error", Some(msg))
        }
    };

    let _ = sqlx::query(
        "UPDATE data_sources SET last_tested_at=$1, last_status=$2, last_error=$3, updated_at=$1 WHERE id=$4",
    )
    .bind(&now)
    .bind(status_str)
    .bind(&err_opt)
    .bind(&id)
    .execute(&state.db)
    .await;

    let updated = sqlx::query("SELECT * FROM data_sources WHERE id = $1")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;

    Ok(Json(json!({
        "ok": ok,
        "message": message,
        "durationMs": t0.elapsed().as_millis() as i64,
        "source": map_public_source(&updated),
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct QueryPayload {
    sql: Option<String>,
    query: Option<String>,
    promql: Option<String>,
    command: Option<String>,
    prefix_or_key: Option<String>,
    endpoint_path: Option<String>,
}

async fn query_source(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<QueryPayload>,
) -> AppResult<Json<Value>> {
    auth.require_menu("datasources")?;
    let row = sqlx::query("SELECT * FROM data_sources WHERE id = $1 AND enabled = TRUE")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Enabled data source not found."))?;
    let kind: String = row.get("kind");
    let uri: String = row.get("connection_uri");
    let ah_name: String = row.get("auth_header_name");
    let ah_val: String = row.get("auth_header_value");

    let out = execute_connector_query(
        &state,
        &kind,
        &uri,
        &ah_name,
        &ah_val,
        ConnectorQueryInput {
            sql: body.sql,
            query: body.query,
            promql: body.promql,
            command: body.command,
            prefix_or_key: body.prefix_or_key,
            endpoint_path: body.endpoint_path,
        },
    )
    .await?;
    Ok(Json(out))
}

#[derive(Deserialize)]
struct SmartQueryPayload {
    question: String,
}

async fn smart_query(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<SmartQueryPayload>,
) -> AppResult<Json<Value>> {
    auth.require_menu("datasources")?;
    let rows = sqlx::query("SELECT * FROM data_sources WHERE enabled = TRUE ORDER BY created_at ASC")
        .fetch_all(&state.db)
        .await?;
    let Some(first) = rows.first() else {
        return Err(AppError::not_found("No enabled data sources available for smart query."));
    };
    let kind: String = first.get("kind");
    let name: String = first.get("name");
    let id: String = first.get("id");
    let uri: String = first.get("connection_uri");
    let ah_name: String = first.get("auth_header_name");
    let ah_val: String = first.get("auth_header_value");

    let result = execute_connector_query(
        &state,
        &kind,
        &uri,
        &ah_name,
        &ah_val,
        ConnectorQueryInput {
            sql: None,
            query: None,
            promql: None,
            command: None,
            prefix_or_key: None,
            endpoint_path: None,
        },
    )
    .await?;

    Ok(Json(json!({
        "matched": true,
        "question": body.question,
        "sourceId": id,
        "sourceName": name,
        "sourceKind": kind,
        "result": result,
    })))
}
