use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;
use uuid::Uuid;

use crate::access::can_owner_access_workflow;
use crate::error::{AppError, AppResult};
use crate::middleware::auth::AuthUser;
use crate::models::{
    WorkflowExecutionRecord, WorkflowExecutionSummary, WorkflowRecord, WorkflowSummary,
};
use crate::services::workflow_engine::execute_workflow_graph;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/workflows", get(list_workflows).post(create_workflow))
        .route("/api/v1/workflows", get(list_workflows).post(create_workflow))
        .route("/api/workflows/executions", get(list_all_executions))
        .route("/api/workflows/executions/:exec_id", get(get_execution_detail))
        .route(
            "/api/workflows/:id",
            get(get_workflow).patch(update_workflow).delete(delete_workflow),
        )
        .route("/api/workflows/:id/execute", post(execute_workflow))
        .route("/api/workflows/:id/executions", get(list_workflow_executions))
        .route("/api/webhooks/:slug", post(trigger_webhook))
}

fn map_workflow(r: &sqlx::postgres::PgRow) -> WorkflowRecord {
    WorkflowRecord {
        id: r.get("id"),
        owner_id: r.get("owner_id"),
        tenant_id: r.try_get("tenant_id").ok().flatten(),
        name: r.get("name"),
        description: r.get("description"),
        status: r.get("status"),
        webhook_slug: r.get("webhook_slug"),
        webhook_secret: r.get("webhook_secret"),
        schedule_minutes: r.get("schedule_minutes"),
        nodes: serde_json::from_str(&r.get::<String, _>("nodes_json")).unwrap_or_else(|_| json!([])),
        edges: serde_json::from_str(&r.get::<String, _>("edges_json")).unwrap_or_else(|_| json!([])),
        settings: serde_json::from_str(&r.get::<String, _>("settings_json")).unwrap_or_else(|_| json!({})),
        last_run_at: r.try_get("last_run_at").ok().flatten(),
        created_at: r.get("created_at"),
        updated_at: r.get("updated_at"),
    }
}

fn map_exec_summary(r: &sqlx::postgres::PgRow) -> WorkflowExecutionSummary {
    WorkflowExecutionSummary {
        id: r.get("id"),
        workflow_id: r.get("workflow_id"),
        workflow_name: r.get("workflow_name"),
        triggered_by: r.get("triggered_by"),
        trigger_mode: r.get("trigger_mode"),
        status: r.get("status"),
        error_message: r.try_get("error_message").ok().flatten(),
        duration_ms: r.get("duration_ms"),
        node_count: r.try_get::<i64, _>("node_count").unwrap_or(0) as usize,
        started_at: r.get("started_at"),
        finished_at: r.try_get("finished_at").ok().flatten(),
    }
}

fn map_exec_full(r: &sqlx::postgres::PgRow) -> WorkflowExecutionRecord {
    WorkflowExecutionRecord {
        id: r.get("id"),
        workflow_id: r.get("workflow_id"),
        workflow_name: r.get("workflow_name"),
        triggered_by: r.get("triggered_by"),
        trigger_mode: r.get("trigger_mode"),
        status: r.get("status"),
        input: serde_json::from_str(&r.get::<String, _>("input_json")).unwrap_or_else(|_| json!({})),
        output: serde_json::from_str(&r.get::<String, _>("output_json")).unwrap_or_else(|_| json!({})),
        node_runs: serde_json::from_str(&r.get::<String, _>("node_runs_json")).unwrap_or_else(|_| json!([])),
        error_message: r.try_get("error_message").ok().flatten(),
        duration_ms: r.get("duration_ms"),
        started_at: r.get("started_at"),
        finished_at: r.try_get("finished_at").ok().flatten(),
    }
}

fn workflow_templates() -> Value {
    json!([
        {
            "id": "tpl-pii-support-triage",
            "name": "PII-Safe Support Triage & Escalation",
            "category": "Governance & Ops",
            "description": "Webhook -> PII Mask & Guardrail -> AI Classifier -> IF -> Python Escalation -> JSON Output",
            "scheduleMinutes": 0,
            "nodeCount": 7
        },
        {
            "id": "tpl-rag-digest",
            "name": "Scheduled RAG Knowledge Digest",
            "category": "Knowledge & AI",
            "description": "Cron Schedule -> pgvector RAG Search -> AI Summary -> Respond JSON",
            "scheduleMinutes": 60,
            "nodeCount": 4
        }
    ])
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListWorkflowsQuery {
    summary: Option<String>,
    selected_id: Option<String>,
}

/// Strictly per-user isolated workflow listing with fast SQL summary mode (`?summary=1`).
async fn list_workflows(
    auth: AuthUser,
    Query(q): Query<ListWorkflowsQuery>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_menu("workflows")?;

    if q.summary.as_deref() == Some("1") {
        let rows = sqlx::query(
            "SELECT id, owner_id, tenant_id, name, description, status, webhook_slug, schedule_minutes,
                    jsonb_array_length(nodes_json::jsonb)::bigint AS node_count,
                    jsonb_array_length(edges_json::jsonb)::bigint AS edge_count,
                    last_run_at, created_at, updated_at
             FROM workflows
             WHERE owner_id = $1
             ORDER BY updated_at DESC",
        )
        .bind(&auth.user.id)
        .fetch_all(&state.db)
        .await?;

        let summaries: Vec<WorkflowSummary> = rows
            .iter()
            .map(|r| WorkflowSummary {
                id: r.get("id"),
                owner_id: r.get("owner_id"),
                tenant_id: r.try_get("tenant_id").ok().flatten(),
                name: r.get("name"),
                description: r.get("description"),
                status: r.get("status"),
                webhook_slug: r.get("webhook_slug"),
                schedule_minutes: r.get("schedule_minutes"),
                node_count: r.try_get::<i64, _>("node_count").unwrap_or(0) as usize,
                edge_count: r.try_get::<i64, _>("edge_count").unwrap_or(0) as usize,
                last_run_at: r.try_get("last_run_at").ok().flatten(),
                created_at: r.get("created_at"),
                updated_at: r.get("updated_at"),
            })
            .collect();

        let target_id = q
            .selected_id
            .filter(|sid| summaries.iter().any(|w| &w.id == sid))
            .or_else(|| summaries.first().map(|w| w.id.clone()));

        let initial_workflow = if let Some(tid) = target_id {
            sqlx::query("SELECT * FROM workflows WHERE id = $1 AND owner_id = $2")
                .bind(&tid)
                .bind(&auth.user.id)
                .fetch_optional(&state.db)
                .await?
                .map(|r| map_workflow(&r))
        } else {
            None
        };

        let total_exec: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM workflow_executions e
             INNER JOIN workflows w ON w.id = e.workflow_id
             WHERE w.owner_id = $1",
        )
        .bind(&auth.user.id)
        .fetch_one(&state.db)
        .await?;

        return Ok(Json(json!({
            "workflows": summaries,
            "initialWorkflow": initial_workflow,
            "templates": workflow_templates(),
            "totalExecutionCount": total_exec,
        })));
    }

    let rows = sqlx::query("SELECT * FROM workflows WHERE owner_id = $1 ORDER BY updated_at DESC")
        .bind(&auth.user.id)
        .fetch_all(&state.db)
        .await?;
    let workflows: Vec<WorkflowRecord> = rows.iter().map(map_workflow).collect();
    Ok(Json(json!({ "workflows": workflows, "templates": workflow_templates() })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GetWfQuery {
    include_executions: Option<String>,
}

async fn get_workflow(
    auth: AuthUser,
    Path(id): Path<String>,
    Query(q): Query<GetWfQuery>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_menu("workflows")?;
    let row = sqlx::query("SELECT * FROM workflows WHERE id = $1")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Workflow not found."))?;
    let wf = map_workflow(&row);
    if !can_owner_access_workflow(&auth.user.id, &wf.owner_id) {
        return Err(AppError::forbidden("You can only access your own automations."));
    }

    let executions = if q.include_executions.as_deref() == Some("0") {
        vec![]
    } else {
        let erows = sqlx::query(
            "SELECT id, workflow_id, workflow_name, triggered_by, trigger_mode, status, error_message,
                    duration_ms, jsonb_array_length(node_runs_json::jsonb)::bigint AS node_count, started_at, finished_at
             FROM workflow_executions WHERE workflow_id = $1 ORDER BY started_at DESC LIMIT 30",
        )
        .bind(&id)
        .fetch_all(&state.db)
        .await?;
        erows.iter().map(map_exec_summary).collect()
    };

    Ok(Json(json!({ "workflow": wf, "executions": executions })))
}

async fn create_workflow(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    auth.require_menu("workflows")?;
    let id = Uuid::new_v4().to_string();
    let slug = format!("wf-{}", &Uuid::new_v4().simple().to_string()[..10]);
    let now = Utc::now().to_rfc3339();
    let name = body
        .get("name")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("Untitled Automation");
    let desc = body.get("description").and_then(|v| v.as_str()).unwrap_or("");
    let status = body.get("status").and_then(|v| v.as_str()).unwrap_or("draft");
    let sched = body.get("scheduleMinutes").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
    let secret = body.get("webhookSecret").and_then(|v| v.as_str()).unwrap_or("");
    let nodes = body.get("nodes").cloned().unwrap_or_else(|| json!([]));
    let edges = body.get("edges").cloned().unwrap_or_else(|| json!([]));

    sqlx::query(
        "INSERT INTO workflows (id, owner_id, tenant_id, name, description, status, webhook_slug, webhook_secret, schedule_minutes, nodes_json, edges_json, settings_json, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'{}',$12,$12)",
    )
    .bind(&id)
    .bind(&auth.user.id)
    .bind(&auth.user.tenant_id)
    .bind(name.trim())
    .bind(desc)
    .bind(status)
    .bind(&slug)
    .bind(secret)
    .bind(sched)
    .bind(nodes.to_string())
    .bind(edges.to_string())
    .bind(&now)
    .execute(&state.db)
    .await?;

    let row = sqlx::query("SELECT * FROM workflows WHERE id = $1")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({ "workflow": map_workflow(&row) })))
}

async fn update_workflow(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    auth.require_menu("workflows")?;
    let existing = sqlx::query("SELECT * FROM workflows WHERE id = $1")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Workflow not found."))?;
    let cur = map_workflow(&existing);
    if !can_owner_access_workflow(&auth.user.id, &cur.owner_id) {
        return Err(AppError::forbidden("You can only edit your own automations."));
    }
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE workflows SET name=$1, description=$2, status=$3, webhook_secret=$4,
                              schedule_minutes=$5, nodes_json=$6, edges_json=$7, settings_json=$8, updated_at=$9
         WHERE id=$10 AND owner_id=$11",
    )
    .bind(body.get("name").and_then(|v| v.as_str()).unwrap_or(&cur.name))
    .bind(body.get("description").and_then(|v| v.as_str()).unwrap_or(&cur.description))
    .bind(body.get("status").and_then(|v| v.as_str()).unwrap_or(&cur.status))
    .bind(body.get("webhookSecret").and_then(|v| v.as_str()).unwrap_or(&cur.webhook_secret))
    .bind(body.get("scheduleMinutes").and_then(|v| v.as_i64()).map(|n| n as i32).unwrap_or(cur.schedule_minutes))
    .bind(body.get("nodes").map(|v| v.to_string()).unwrap_or_else(|| cur.nodes.to_string()))
    .bind(body.get("edges").map(|v| v.to_string()).unwrap_or_else(|| cur.edges.to_string()))
    .bind(body.get("settings").map(|v| v.to_string()).unwrap_or_else(|| cur.settings.to_string()))
    .bind(&now)
    .bind(&id)
    .bind(&auth.user.id)
    .execute(&state.db)
    .await?;

    let row = sqlx::query("SELECT * FROM workflows WHERE id = $1")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({ "workflow": map_workflow(&row) })))
}

async fn delete_workflow(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_menu("workflows")?;
    let res = sqlx::query("DELETE FROM workflows WHERE id = $1 AND owner_id = $2")
        .bind(&id)
        .bind(&auth.user.id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::not_found("Workflow not found or access denied."));
    }
    Ok(Json(json!({ "ok": true })))
}

async fn execute_workflow(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> AppResult<Json<Value>> {
    auth.require_menu("workflows")?;
    let row = sqlx::query("SELECT * FROM workflows WHERE id = $1")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Workflow not found."))?;
    let wf = map_workflow(&row);
    if !can_owner_access_workflow(&auth.user.id, &wf.owner_id) {
        return Err(AppError::forbidden("You can only run your own automations."));
    }
    let payload = body.map(|b| b.0).unwrap_or_else(|| json!({}));
    let nodes = payload.get("nodes").unwrap_or(&wf.nodes);
    let edges = payload.get("edges").unwrap_or(&wf.edges);
    let input = payload.get("input").cloned().unwrap_or_else(|| json!({}));
    let exec = execute_workflow_graph(
        &state,
        &wf.id,
        &wf.name,
        &auth.user.email,
        "manual",
        nodes,
        edges,
        input,
    )
    .await?;
    Ok(Json(json!({ "execution": exec })))
}

#[derive(Deserialize)]
struct ExecListQuery {
    summary: Option<String>,
    limit: Option<i64>,
}

async fn list_all_executions(
    auth: AuthUser,
    Query(q): Query<ExecListQuery>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_menu("workflows")?;
    let limit = q.limit.unwrap_or(40).clamp(1, 200);
    if q.summary.as_deref() == Some("1") {
        let rows = sqlx::query(
            "SELECT e.id, e.workflow_id, e.workflow_name, e.triggered_by, e.trigger_mode, e.status, e.error_message,
                    e.duration_ms, jsonb_array_length(e.node_runs_json::jsonb)::bigint AS node_count, e.started_at, e.finished_at
             FROM workflow_executions e
             INNER JOIN workflows w ON w.id = e.workflow_id
             WHERE w.owner_id = $1
             ORDER BY e.started_at DESC LIMIT $2",
        )
        .bind(&auth.user.id)
        .bind(limit)
        .fetch_all(&state.db)
        .await?;
        let executions: Vec<WorkflowExecutionSummary> = rows.iter().map(map_exec_summary).collect();
        return Ok(Json(json!({ "executions": executions })));
    }
    let rows = sqlx::query(
        "SELECT e.* FROM workflow_executions e
         INNER JOIN workflows w ON w.id = e.workflow_id
         WHERE w.owner_id = $1
         ORDER BY e.started_at DESC LIMIT $2",
    )
    .bind(&auth.user.id)
    .bind(limit)
    .fetch_all(&state.db)
    .await?;
    let executions: Vec<WorkflowExecutionRecord> = rows.iter().map(map_exec_full).collect();
    Ok(Json(json!({ "executions": executions })))
}

async fn list_workflow_executions(
    auth: AuthUser,
    Path(wf_id): Path<String>,
    Query(q): Query<ExecListQuery>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_menu("workflows")?;
    let owner: Option<String> = sqlx::query_scalar("SELECT owner_id FROM workflows WHERE id = $1")
        .bind(&wf_id)
        .fetch_optional(&state.db)
        .await?;
    let Some(owner_id) = owner else {
        return Err(AppError::not_found("Workflow not found."));
    };
    if !can_owner_access_workflow(&auth.user.id, &owner_id) {
        return Err(AppError::forbidden("Access denied."));
    }
    let limit = q.limit.unwrap_or(40).clamp(1, 200);
    let rows = sqlx::query(
        "SELECT id, workflow_id, workflow_name, triggered_by, trigger_mode, status, error_message,
                duration_ms, jsonb_array_length(node_runs_json::jsonb)::bigint AS node_count, started_at, finished_at
         FROM workflow_executions WHERE workflow_id = $1 ORDER BY started_at DESC LIMIT $2",
    )
    .bind(&wf_id)
    .bind(limit)
    .fetch_all(&state.db)
    .await?;
    let executions: Vec<WorkflowExecutionSummary> = rows.iter().map(map_exec_summary).collect();
    Ok(Json(json!({ "executions": executions })))
}

async fn get_execution_detail(
    auth: AuthUser,
    Path(exec_id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_menu("workflows")?;
    let row = sqlx::query(
        "SELECT e.* FROM workflow_executions e
         INNER JOIN workflows w ON w.id = e.workflow_id
         WHERE e.id = $1 AND w.owner_id = $2",
    )
    .bind(&exec_id)
    .bind(&auth.user.id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Execution not found."))?;
    Ok(Json(json!({ "execution": map_exec_full(&row) })))
}

async fn trigger_webhook(
    Path(slug): Path<String>,
    headers: HeaderMap,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let row = sqlx::query("SELECT * FROM workflows WHERE webhook_slug = $1 AND status = 'active'")
        .bind(&slug)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Active webhook workflow not found."))?;
    let wf = map_workflow(&row);
    if !wf.webhook_secret.trim().is_empty() {
        let supplied = headers
            .get("x-webhook-secret")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if supplied != wf.webhook_secret.trim() {
            return Err(AppError::unauthorized("Invalid webhook secret."));
        }
    }
    let exec = execute_workflow_graph(
        &state,
        &wf.id,
        &wf.name,
        "webhook",
        "webhook",
        &wf.nodes,
        &wf.edges,
        body,
    )
    .await?;
    Ok(Json(json!({ "ok": exec.status == "success", "execution": exec })))
}
