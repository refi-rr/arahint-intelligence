use std::sync::atomic::Ordering;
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
use crate::models::{FunctionRecord, SkillRecord, ToolCallTrace, ToolDefinition};
use crate::services::python_runner::{
    execute_openwebui_function, execute_openwebui_python_tool, inspect_openwebui_python_tool,
};
use crate::services::sql_guard::validate_outbound_url;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/tools", get(list_tools).post(create_tool))
        .route("/api/tools/inspect-python", post(inspect_python))
        .route("/api/tools/:id", patch(update_tool).delete(delete_tool))
        .route("/api/tools/:id/execute", post(execute_tool))
        .route("/api/skills", get(list_skills).post(create_skill))
        .route("/api/v1/skills", get(list_skills).post(create_skill))
        .route("/api/skills/:id", patch(update_skill).delete(delete_skill))
        .route("/api/functions", get(list_functions).post(create_function))
        .route("/api/v1/functions", get(list_functions).post(create_function))
        .route(
            "/api/functions/:id",
            patch(update_function).delete(delete_function),
        )
        .route("/api/functions/:id/test", post(test_function))
        .route("/api/functions/:id/run-action", post(run_action_function))
}

fn map_tool(r: &sqlx::postgres::PgRow) -> ToolDefinition {
    ToolDefinition {
        id: r.get("id"),
        user_id: r.get("user_id"),
        name: r.get("name"),
        description: r.get("description"),
        kind: r.get("kind"),
        webhook_url: r.get("webhook_url"),
        webhook_method: r.get("webhook_method"),
        python_code: r.get("python_code"),
        python_entrypoint: r.get("python_entrypoint"),
        valves: serde_json::from_str(&r.get::<String, _>("valves_json")).unwrap_or_else(|_| json!({})),
        parameters: serde_json::from_str(&r.get::<String, _>("parameters_json")).unwrap_or_else(|_| json!({})),
        enabled: r.get("enabled"),
        created_at: r.get("created_at"),
    }
}

async fn list_tools(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    auth.require_menu("tools")?;
    let rows = sqlx::query(
        "SELECT * FROM tools ORDER BY CASE kind WHEN 'python' THEN 0 WHEN 'builtin' THEN 1 ELSE 2 END, created_at ASC",
    )
    .fetch_all(&state.db)
    .await?;
    let tools: Vec<ToolDefinition> = rows.iter().map(map_tool).collect();
    Ok(Json(json!({ "tools": tools })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InspectPayload {
    python_code: String,
    python_entrypoint: Option<String>,
}

async fn inspect_python(auth: AuthUser, Json(body): Json<InspectPayload>) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let res = inspect_openwebui_python_tool(&body.python_code, body.python_entrypoint.as_deref()).await?;
    Ok(Json(res))
}

async fn create_tool(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let kind = body.get("kind").and_then(|v| v.as_str()).unwrap_or("webhook");
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let python_code = body.get("pythonCode").and_then(|v| v.as_str()).unwrap_or("");
    let mut python_entry = body
        .get("pythonEntrypoint")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let mut name = body.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let mut desc = body
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let mut params = body
        .get("parameters")
        .cloned()
        .unwrap_or_else(|| json!({ "type": "object", "properties": {}, "required": [] }));

    if kind == "python" && !python_code.trim().is_empty() {
        if let Ok(meta) = inspect_openwebui_python_tool(python_code, Some(&python_entry)).await {
            if python_entry.is_empty() {
                python_entry = meta["entrypoint"].as_str().unwrap_or("run").to_string();
            }
            if name.trim().is_empty() {
                name = python_entry.clone();
            }
            if desc.trim().is_empty() {
                desc = meta["description"].as_str().unwrap_or("Python Tool").to_string();
            }
            params = meta["parameters"].clone();
        }
    }

    let webhook_url = body.get("webhookUrl").and_then(|v| v.as_str()).unwrap_or("");
    if kind == "webhook" {
        validate_outbound_url(webhook_url)?;
    }

    sqlx::query(
        "INSERT INTO tools (id, user_id, name, description, kind, webhook_url, webhook_method, python_code, python_entrypoint, valves_json, parameters_json, enabled, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
    )
    .bind(&id)
    .bind(&auth.user.id)
    .bind(name.trim())
    .bind(desc.trim())
    .bind(kind)
    .bind(webhook_url)
    .bind(body.get("webhookMethod").and_then(|v| v.as_str()).unwrap_or("POST"))
    .bind(python_code)
    .bind(&python_entry)
    .bind(body.get("valves").map(|v| v.to_string()).unwrap_or_else(|| "{}".into()))
    .bind(params.to_string())
    .bind(body.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true))
    .bind(&now)
    .execute(&state.db)
    .await?;

    let row = sqlx::query("SELECT * FROM tools WHERE id = $1")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({ "tool": map_tool(&row) })))
}

async fn update_tool(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let existing = sqlx::query("SELECT * FROM tools WHERE id = $1")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Tool not found."))?;
    let cur = map_tool(&existing);

    let webhook_url = body.get("webhookUrl").and_then(|v| v.as_str()).unwrap_or(&cur.webhook_url);
    if cur.kind == "webhook" && !webhook_url.is_empty() {
        validate_outbound_url(webhook_url)?;
    }

    sqlx::query(
        "UPDATE tools SET name=$1, description=$2, webhook_url=$3, webhook_method=$4,
                          python_code=$5, python_entrypoint=$6, valves_json=$7, parameters_json=$8, enabled=$9
         WHERE id=$10",
    )
    .bind(body.get("name").and_then(|v| v.as_str()).unwrap_or(&cur.name))
    .bind(body.get("description").and_then(|v| v.as_str()).unwrap_or(&cur.description))
    .bind(webhook_url)
    .bind(body.get("webhookMethod").and_then(|v| v.as_str()).unwrap_or(&cur.webhook_method))
    .bind(body.get("pythonCode").and_then(|v| v.as_str()).unwrap_or(&cur.python_code))
    .bind(body.get("pythonEntrypoint").and_then(|v| v.as_str()).unwrap_or(&cur.python_entrypoint))
    .bind(body.get("valves").map(|v| v.to_string()).unwrap_or_else(|| cur.valves.to_string()))
    .bind(body.get("parameters").map(|v| v.to_string()).unwrap_or_else(|| cur.parameters.to_string()))
    .bind(body.get("enabled").and_then(|v| v.as_bool()).unwrap_or(cur.enabled))
    .bind(&id)
    .execute(&state.db)
    .await?;

    let row = sqlx::query("SELECT * FROM tools WHERE id = $1")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({ "tool": map_tool(&row) })))
}

async fn delete_tool(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let res = sqlx::query("DELETE FROM tools WHERE id = $1 AND kind != 'builtin'")
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": res.rows_affected() > 0 })))
}

#[derive(Deserialize)]
struct ExecToolPayload {
    args: Value,
    entrypoint: Option<String>,
}

async fn execute_tool(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<ExecToolPayload>,
) -> AppResult<Json<Value>> {
    auth.require_menu("tools")?;
    let row = sqlx::query("SELECT * FROM tools WHERE id = $1")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Tool not found."))?;
    let tool = map_tool(&row);
    state.metrics.tool_executions.fetch_add(1, Ordering::Relaxed);
    let t0 = Instant::now();

    let (status, result_val) = if tool.kind == "python" {
        let ep = body
            .entrypoint
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(&tool.python_entrypoint);
        match execute_openwebui_python_tool(&tool.python_code, ep, body.args.clone(), tool.valves).await {
            Ok((val, _)) => ("success".into(), val.get("result").cloned().unwrap_or(val)),
            Err(e) => ("error".into(), json!({ "error": e.to_string() })),
        }
    } else if tool.kind == "webhook" {
        validate_outbound_url(&tool.webhook_url)?;
        let req = if tool.webhook_method.eq_ignore_ascii_case("GET") {
            state.http.get(&tool.webhook_url)
        } else {
            state.http.post(&tool.webhook_url).json(&body.args)
        };
        match req.send().await {
            Ok(resp) => {
                let text = resp.text().await.unwrap_or_default();
                let parsed = serde_json::from_str(&text).unwrap_or_else(|_| json!({ "text": text }));
                ("success".into(), parsed)
            }
            Err(e) => ("error".into(), json!({ "error": e.to_string() })),
        }
    } else {
        ("success".into(), json!({ "tool": tool.name, "args": body.args }))
    };

    let trace = ToolCallTrace {
        id: Uuid::new_v4().to_string(),
        tool_id: tool.id,
        tool_name: tool.name,
        arguments: body.args,
        result: result_val,
        status,
        duration_ms: t0.elapsed().as_millis() as i64,
        timestamp: Utc::now().to_rfc3339(),
    };
    Ok(Json(json!({ "trace": trace })))
}

fn map_skill(r: &sqlx::postgres::PgRow) -> SkillRecord {
    SkillRecord {
        id: r.get("id"),
        slug: r.get("slug"),
        name: r.get("name"),
        description: r.get("description"),
        category: r.get("category"),
        instructions: r.get("instructions"),
        tags: serde_json::from_str(&r.get::<String, _>("tags_json")).unwrap_or_default(),
        enabled: r.get("enabled"),
        is_builtin: r.get("is_builtin"),
        created_by: r.get("created_by"),
        created_at: r.get("created_at"),
        updated_at: r.get("updated_at"),
    }
}

async fn list_skills(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    auth.require_menu("extensions")?;
    let rows = sqlx::query("SELECT * FROM skills ORDER BY is_builtin DESC, created_at ASC")
        .fetch_all(&state.db)
        .await?;
    let skills: Vec<SkillRecord> = rows.iter().map(map_skill).collect();
    Ok(Json(json!({ "skills": skills })))
}

async fn create_skill(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO skills (id, slug, name, description, category, instructions, tags_json, enabled, is_builtin, created_by, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,FALSE,$9,$10,$10)",
    )
    .bind(&id)
    .bind(body.get("slug").and_then(|v| v.as_str()).unwrap_or(&id))
    .bind(body.get("name").and_then(|v| v.as_str()).unwrap_or("Skill"))
    .bind(body.get("description").and_then(|v| v.as_str()).unwrap_or(""))
    .bind(body.get("category").and_then(|v| v.as_str()).unwrap_or("general"))
    .bind(body.get("instructions").and_then(|v| v.as_str()).unwrap_or(""))
    .bind(body.get("tags").map(|v| v.to_string()).unwrap_or_else(|| "[]".into()))
    .bind(body.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true))
    .bind(&auth.user.id)
    .bind(&now)
    .execute(&state.db)
    .await?;

    let row = sqlx::query("SELECT * FROM skills WHERE id = $1")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({ "skill": map_skill(&row) })))
}

async fn update_skill(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let existing = sqlx::query("SELECT * FROM skills WHERE id = $1")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Skill not found."))?;
    let cur = map_skill(&existing);
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE skills SET name=$1, description=$2, category=$3, instructions=$4, tags_json=$5, enabled=$6, updated_at=$7 WHERE id=$8",
    )
    .bind(body.get("name").and_then(|v| v.as_str()).unwrap_or(&cur.name))
    .bind(body.get("description").and_then(|v| v.as_str()).unwrap_or(&cur.description))
    .bind(body.get("category").and_then(|v| v.as_str()).unwrap_or(&cur.category))
    .bind(body.get("instructions").and_then(|v| v.as_str()).unwrap_or(&cur.instructions))
    .bind(body.get("tags").map(|v| v.to_string()).unwrap_or_else(|| serde_json::to_string(&cur.tags).unwrap()))
    .bind(body.get("enabled").and_then(|v| v.as_bool()).unwrap_or(cur.enabled))
    .bind(&now)
    .bind(&id)
    .execute(&state.db)
    .await?;
    let row = sqlx::query("SELECT * FROM skills WHERE id = $1")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({ "skill": map_skill(&row) })))
}

async fn delete_skill(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let res = sqlx::query("DELETE FROM skills WHERE id = $1 AND is_builtin = FALSE")
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": res.rows_affected() > 0 })))
}

fn map_function(r: &sqlx::postgres::PgRow) -> FunctionRecord {
    FunctionRecord {
        id: r.get("id"),
        slug: r.get("slug"),
        name: r.get("name"),
        description: r.get("description"),
        fn_type: r.get("type"),
        python_code: r.get("python_code"),
        valves: serde_json::from_str(&r.get::<String, _>("valves_json")).unwrap_or_else(|_| json!({})),
        is_global: r.get("is_global"),
        enabled: r.get("enabled"),
        created_by: r.get("created_by"),
        created_at: r.get("created_at"),
        updated_at: r.get("updated_at"),
    }
}

async fn list_functions(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    auth.require_menu("extensions")?;
    let rows = sqlx::query("SELECT * FROM functions ORDER BY created_at ASC")
        .fetch_all(&state.db)
        .await?;
    let functions: Vec<FunctionRecord> = rows.iter().map(map_function).collect();
    Ok(Json(json!({ "functions": functions })))
}

async fn create_function(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO functions (id, slug, name, description, type, python_code, valves_json, is_global, enabled, created_by, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)",
    )
    .bind(&id)
    .bind(body.get("slug").and_then(|v| v.as_str()).unwrap_or(&id))
    .bind(body.get("name").and_then(|v| v.as_str()).unwrap_or("Function"))
    .bind(body.get("description").and_then(|v| v.as_str()).unwrap_or(""))
    .bind(body.get("type").and_then(|v| v.as_str()).unwrap_or("pipe"))
    .bind(body.get("pythonCode").and_then(|v| v.as_str()).unwrap_or(""))
    .bind(body.get("valves").map(|v| v.to_string()).unwrap_or_else(|| "{}".into()))
    .bind(body.get("isGlobal").and_then(|v| v.as_bool()).unwrap_or(false))
    .bind(body.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true))
    .bind(&auth.user.id)
    .bind(&now)
    .execute(&state.db)
    .await?;

    let row = sqlx::query("SELECT * FROM functions WHERE id = $1")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({ "function": map_function(&row) })))
}

async fn update_function(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let existing = sqlx::query("SELECT * FROM functions WHERE id = $1")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Function not found."))?;
    let cur = map_function(&existing);
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE functions SET name=$1, description=$2, python_code=$3, valves_json=$4, is_global=$5, enabled=$6, updated_at=$7 WHERE id=$8",
    )
    .bind(body.get("name").and_then(|v| v.as_str()).unwrap_or(&cur.name))
    .bind(body.get("description").and_then(|v| v.as_str()).unwrap_or(&cur.description))
    .bind(body.get("pythonCode").and_then(|v| v.as_str()).unwrap_or(&cur.python_code))
    .bind(body.get("valves").map(|v| v.to_string()).unwrap_or_else(|| cur.valves.to_string()))
    .bind(body.get("isGlobal").and_then(|v| v.as_bool()).unwrap_or(cur.is_global))
    .bind(body.get("enabled").and_then(|v| v.as_bool()).unwrap_or(cur.enabled))
    .bind(&now)
    .bind(&id)
    .execute(&state.db)
    .await?;
    let row = sqlx::query("SELECT * FROM functions WHERE id = $1")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({ "function": map_function(&row) })))
}

async fn delete_function(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let res = sqlx::query("DELETE FROM functions WHERE id = $1")
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": res.rows_affected() > 0 })))
}

async fn test_function(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let row = sqlx::query("SELECT * FROM functions WHERE id = $1")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Function not found."))?;
    let f = map_function(&row);
    let method = body
        .get("method")
        .and_then(|v| v.as_str())
        .unwrap_or(&f.fn_type);
    let fn_body = body.get("body").cloned().unwrap_or_else(|| json!({}));
    let user_val = json!({ "id": auth.user.id, "name": auth.user.name, "email": auth.user.email });
    match execute_openwebui_function(&f.python_code, &f.fn_type, method, fn_body, user_val).await {
        Ok((res, ms)) => Ok(Json(json!({
            "ok": true,
            "skipped": res.get("skipped").and_then(|v| v.as_bool()).unwrap_or(false),
            "result": res.get("result").cloned().unwrap_or(res),
            "durationMs": ms,
        }))),
        Err(e) => Ok(Json(json!({ "ok": false, "error": e.to_string(), "durationMs": 0 }))),
    }
}

async fn run_action_function(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let row = sqlx::query("SELECT * FROM functions WHERE id = $1 AND enabled = TRUE")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Action function not found."))?;
    let f = map_function(&row);
    let user_val = json!({ "id": auth.user.id, "name": auth.user.name, "email": auth.user.email });
    let (res, ms) = execute_openwebui_function(&f.python_code, "action", "action", body, user_val).await?;
    Ok(Json(json!({
        "ok": true,
        "functionName": f.name,
        "result": res.get("result").cloned().unwrap_or(res),
        "durationMs": ms,
    })))
}
