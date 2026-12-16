use std::collections::{HashMap, HashSet};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use chrono::Utc;
use regex::Regex;
use serde_json::{json, Value};
use sqlx::Row;
use uuid::Uuid;

use crate::error::AppResult;
use crate::models::WorkflowExecutionRecord;
use crate::services::ai_gateway::{call_llm_provider, resolve_provider_and_model};
use crate::services::governance::{apply_pii_masking, evaluate_guardrails};
use crate::services::python_runner::execute_workflow_python_snippet;
use crate::services::rag::search_hybrid_pgvector;
use crate::services::sql_guard::validate_outbound_url;
use crate::state::AppState;

fn resolve_template_str(template: &str, data: &Value) -> String {
    let re = Regex::new(r"\{\{\s*\$json\.([a-zA-Z0-9_.\-]+)\s*\}\}").unwrap();
    re.replace_all(template, |caps: &regex::Captures| {
        let path = &caps[1];
        let mut cur = data;
        for seg in path.split('.') {
            if let Some(next) = cur.get(seg) {
                cur = next;
            } else {
                return String::new();
            }
        }
        match cur {
            Value::String(s) => s.clone(),
            Value::Null => String::new(),
            other => other.to_string(),
        }
    })
    .to_string()
}

pub async fn execute_workflow_graph(
    state: &AppState,
    workflow_id: &str,
    workflow_name: &str,
    triggered_by: &str,
    trigger_mode: &str,
    nodes_val: &Value,
    edges_val: &Value,
    input: Value,
) -> AppResult<WorkflowExecutionRecord> {
    let t0 = Instant::now();
    let started_at = Utc::now().to_rfc3339();
    state.metrics.workflow_runs.fetch_add(1, Ordering::Relaxed);

    let nodes = nodes_val.as_array().cloned().unwrap_or_default();
    let edges = edges_val.as_array().cloned().unwrap_or_default();

    let mut node_map: HashMap<String, Value> = HashMap::new();
    for n in &nodes {
        if let Some(id) = n["id"].as_str() {
            node_map.insert(id.to_string(), n.clone());
        }
    }

    let mut outgoing: HashMap<String, Vec<Value>> = HashMap::new();
    let mut incoming_count: HashMap<String, usize> = HashMap::new();
    for e in &edges {
        if let (Some(src), Some(tgt)) = (e["source"].as_str(), e["target"].as_str()) {
            outgoing.entry(src.to_string()).or_default().push(e.clone());
            *incoming_count.entry(tgt.to_string()).or_insert(0) += 1;
        }
    }

    let mut queue: Vec<String> = nodes
        .iter()
        .filter_map(|n| n["id"].as_str().map(|s| s.to_string()))
        .filter(|id| incoming_count.get(id).copied().unwrap_or(0) == 0)
        .collect();
    if queue.is_empty() {
        if let Some(first) = nodes.first().and_then(|n| n["id"].as_str()) {
            queue.push(first.to_string());
        }
    }

    let mut current_data = input.clone();
    let mut visited = HashSet::new();
    let mut node_runs = Vec::new();
    let mut final_output = current_data.clone();
    let mut exec_status = "success".to_string();
    let mut exec_error: Option<String> = None;

    while let Some(node_id) = queue.first().cloned() {
        queue.remove(0);
        if !visited.insert(node_id.clone()) {
            continue;
        }
        let Some(node) = node_map.get(&node_id) else {
            continue;
        };

        let node_t0 = Instant::now();
        let node_type = node["type"].as_str().unwrap_or("noop");
        let label = node["label"].as_str().unwrap_or(node_type);
        let cfg = &node["config"];
        let mut branch_filter: Option<&str> = None;

        let step_result: Result<Value, String> = match node_type {
            "manual_trigger" | "webhook_trigger" | "schedule_trigger" => {
                if current_data.as_object().map(|m| m.is_empty()).unwrap_or(true) {
                    if let Some(sample) = cfg.get("samplePayload") {
                        Ok(sample.clone())
                    } else {
                        Ok(current_data.clone())
                    }
                } else {
                    Ok(current_data.clone())
                }
            }
            "pii_guardrail" => {
                let expr = cfg["textExpression"].as_str().unwrap_or("{{$json.message}}");
                let text = resolve_template_str(expr, &current_data);
                let dir = cfg["direction"].as_str().unwrap_or("input");
                let pii = apply_pii_masking(&state.db, &text, dir).await;
                let gr = evaluate_guardrails(&state.db, &pii.masked_text, dir).await;
                let block = cfg["blockOnViolation"].as_bool().unwrap_or(false);
                if block && !gr.allowed {
                    Err(gr.block_message.unwrap_or_else(|| "Guardrail blocked workflow.".into()))
                } else {
                    let mut merged = current_data.clone();
                    if let Some(obj) = merged.as_object_mut() {
                        obj.insert("maskedText".into(), json!(gr.sanitized_text));
                        obj.insert("redactionCount".into(), json!(pii.redaction_count));
                        obj.insert("guardrailAllowed".into(), json!(gr.allowed));
                    }
                    Ok(merged)
                }
            }
            "ai_classifier" => {
                let expr = cfg["textExpression"].as_str().unwrap_or("{{$json.maskedText}}");
                let text = resolve_template_str(expr, &current_data);
                let cats_raw = cfg["categories"].as_str().unwrap_or("urgent, general");
                let cats: Vec<&str> = cats_raw.split(',').map(|s| s.trim()).filter(|s| !s.is_empty()).collect();
                let lower = text.to_lowercase();
                let matched = cats
                    .iter()
                    .find(|c| lower.contains(&c.to_lowercase()))
                    .copied()
                    .unwrap_or_else(|| cats.first().copied().unwrap_or("general"));
                let mut merged = current_data.clone();
                if let Some(obj) = merged.as_object_mut() {
                    obj.insert("classification".into(), json!(matched));
                }
                Ok(merged)
            }
            "ai_chat" | "ai_agent" => {
                let prompt = resolve_template_str(
                    cfg["prompt"].as_str().unwrap_or("Summarize input."),
                    &current_data,
                );
                let model = cfg["modelId"].as_str().unwrap_or("gemini-2.5-flash");
                match resolve_provider_and_model(state, model, None).await {
                    Ok(resolved) => match call_llm_provider(
                        state,
                        &resolved,
                        cfg["systemPrompt"].as_str().unwrap_or(""),
                        &[json!({ "role": "user", "content": prompt })],
                        None,
                    )
                    .await
                    {
                        Ok(out) => {
                            let mut merged = current_data.clone();
                            if let Some(obj) = merged.as_object_mut() {
                                obj.insert("aiResponse".into(), json!(out.content));
                            }
                            Ok(merged)
                        }
                        Err(e) => Err(e.to_string()),
                    },
                    Err(e) => Err(e.to_string()),
                }
            }
            "rag_search" => {
                let query = resolve_template_str(
                    cfg["query"].as_str().unwrap_or("{{$json.message}}"),
                    &current_data,
                );
                match search_hybrid_pgvector(state, &query, None, 4).await {
                    Ok(hits) => {
                        let mut merged = current_data.clone();
                        if let Some(obj) = merged.as_object_mut() {
                            obj.insert("ragMatches".into(), json!(hits));
                        }
                        Ok(merged)
                    }
                    Err(e) => Err(e.to_string()),
                }
            }
            "if_condition" => {
                let left = resolve_template_str(cfg["leftValue"].as_str().unwrap_or(""), &current_data);
                let right = resolve_template_str(cfg["rightValue"].as_str().unwrap_or(""), &current_data);
                let op = cfg["operator"].as_str().unwrap_or("equals");
                let passed = match op {
                    "equals" => left.eq_ignore_ascii_case(&right),
                    "not_equals" => !left.eq_ignore_ascii_case(&right),
                    "contains" => left.to_lowercase().contains(&right.to_lowercase()),
                    _ => !left.is_empty(),
                };
                branch_filter = Some(if passed { "true" } else { "false" });
                Ok(current_data.clone())
            }
            "set_fields" => {
                let keep = cfg["keepExisting"].as_bool().unwrap_or(true);
                let mut base = if keep {
                    current_data.clone()
                } else {
                    json!({})
                };
                if let (Some(target), Some(fields)) = (base.as_object_mut(), cfg["fields"].as_object()) {
                    for (k, v) in fields {
                        let resolved_v = match v.as_str() {
                            Some(s) => Value::String(resolve_template_str(s, &current_data)),
                            None => v.clone(),
                        };
                        target.insert(k.clone(), resolved_v);
                    }
                }
                Ok(base)
            }
            "python_code" => {
                let code = cfg["pythonCode"].as_str().unwrap_or("result = data");
                match execute_workflow_python_snippet(code, current_data.clone()).await {
                    Ok((val, _)) => {
                        let res = val.get("result").cloned().unwrap_or(val);
                        let mut merged = current_data.clone();
                        if let (Some(dst), Some(src)) = (merged.as_object_mut(), res.as_object()) {
                            for (k, v) in src {
                                dst.insert(k.clone(), v.clone());
                            }
                            Ok(merged)
                        } else {
                            Ok(res)
                        }
                    }
                    Err(e) => Err(e.to_string()),
                }
            }
            "http_request" => {
                let url = resolve_template_str(cfg["url"].as_str().unwrap_or(""), &current_data);
                if let Err(e) = validate_outbound_url(&url) {
                    Err(e.to_string())
                } else {
                    let method = cfg["method"].as_str().unwrap_or("GET");
                    let req = if method.eq_ignore_ascii_case("POST") {
                        state.http.post(&url).json(&current_data)
                    } else {
                        state.http.get(&url)
                    };
                    match req.send().await {
                        Ok(resp) => {
                            let status_code = resp.status().as_u16();
                            let txt = resp.text().await.unwrap_or_default();
                            let body_json: Value = serde_json::from_str(&txt).unwrap_or_else(|_| json!({ "text": txt }));
                            let mut merged = current_data.clone();
                            if let Some(obj) = merged.as_object_mut() {
                                obj.insert("httpStatus".into(), json!(status_code));
                                obj.insert("httpResponse".into(), body_json);
                            }
                            Ok(merged)
                        }
                        Err(e) => Err(e.to_string()),
                    }
                }
            }
            "delay" => {
                let ms = cfg["delayMs"].as_u64().unwrap_or(100).min(10_000);
                tokio::time::sleep(Duration::from_millis(ms)).await;
                Ok(current_data.clone())
            }
            "respond_output" => {
                let raw_tpl = cfg["responseJson"].as_str().unwrap_or("");
                if raw_tpl.trim().is_empty() {
                    Ok(current_data.clone())
                } else {
                    let interpolated = resolve_template_str(raw_tpl, &current_data);
                    Ok(serde_json::from_str(&interpolated).unwrap_or_else(|_| json!({ "output": interpolated })))
                }
            }
            _ => Ok(current_data.clone()),
        };

        let dur_ms = node_t0.elapsed().as_millis() as i64;
        match step_result {
            Ok(out_val) => {
                current_data = out_val.clone();
                final_output = out_val.clone();
                node_runs.push(json!({
                    "nodeId": node_id,
                    "nodeType": node_type,
                    "label": label,
                    "status": "success",
                    "durationMs": dur_ms,
                    "output": out_val,
                }));

                if let Some(out_edges) = outgoing.get(&node_id) {
                    for edge in out_edges {
                        if let Some(wanted) = branch_filter {
                            let handle = edge["sourceHandle"]
                                .as_str()
                                .or_else(|| edge["condition"].as_str())
                                .unwrap_or("");
                            if !handle.is_empty() && !handle.eq_ignore_ascii_case(wanted) {
                                continue;
                            }
                        }
                        if let Some(tgt) = edge["target"].as_str() {
                            queue.push(tgt.to_string());
                        }
                    }
                }
            }
            Err(err) => {
                exec_status = "error".into();
                exec_error = Some(err.clone());
                node_runs.push(json!({
                    "nodeId": node_id,
                    "nodeType": node_type,
                    "label": label,
                    "status": "error",
                    "durationMs": dur_ms,
                    "error": err,
                }));
                break;
            }
        }
    }

    let exec_id = Uuid::new_v4().to_string();
    let finished_at = Utc::now().to_rfc3339();
    let duration_ms = t0.elapsed().as_millis() as i64;
    let node_runs_val = Value::Array(node_runs);

    sqlx::query(
        "INSERT INTO workflow_executions (
            id, workflow_id, workflow_name, triggered_by, trigger_mode, status,
            input_json, output_json, node_runs_json, error_message, duration_ms, started_at, finished_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
    )
    .bind(&exec_id)
    .bind(workflow_id)
    .bind(workflow_name)
    .bind(triggered_by)
    .bind(trigger_mode)
    .bind(&exec_status)
    .bind(input.to_string())
    .bind(final_output.to_string())
    .bind(node_runs_val.to_string())
    .bind(&exec_error)
    .bind(duration_ms)
    .bind(&started_at)
    .bind(&finished_at)
    .execute(&state.db)
    .await?;

    let _ = sqlx::query("UPDATE workflows SET last_run_at = $1 WHERE id = $2")
        .bind(&finished_at)
        .bind(workflow_id)
        .execute(&state.db)
        .await;

    Ok(WorkflowExecutionRecord {
        id: exec_id,
        workflow_id: workflow_id.to_string(),
        workflow_name: workflow_name.to_string(),
        triggered_by: triggered_by.to_string(),
        trigger_mode: trigger_mode.to_string(),
        status: exec_status,
        input,
        output: final_output,
        node_runs: node_runs_val,
        error_message: exec_error,
        duration_ms,
        started_at,
        finished_at: Some(finished_at),
    })
}

/// Lightweight background Tokio cron loop that executes active scheduled workflows.
pub fn spawn_workflow_scheduler(state: AppState) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(60));
        loop {
            interval.tick().await;
            let rows = match sqlx::query(
                "SELECT id, name, owner_id, schedule_minutes, last_run_at, nodes_json, edges_json
                 FROM workflows WHERE status = 'active' AND schedule_minutes > 0",
            )
            .fetch_all(&state.db)
            .await
            {
                Ok(r) => r,
                Err(_) => continue,
            };

            let now = Utc::now();
            for r in rows {
                let mins: i32 = r.get("schedule_minutes");
                let last_run: Option<String> = r.try_get("last_run_at").ok().flatten();
                let due = match last_run
                    .as_deref()
                    .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                {
                    None => true,
                    Some(dt) => (now.timestamp() - dt.timestamp()) >= (mins as i64 * 60),
                };
                if !due {
                    continue;
                }
                let wf_id: String = r.get("id");
                let wf_name: String = r.get("name");
                let owner_id: String = r.get("owner_id");
                let nodes: Value =
                    serde_json::from_str(&r.get::<String, _>("nodes_json")).unwrap_or_else(|_| json!([]));
                let edges: Value =
                    serde_json::from_str(&r.get::<String, _>("edges_json")).unwrap_or_else(|_| json!([]));
                let _ = execute_workflow_graph(
                    &state,
                    &wf_id,
                    &wf_name,
                    &owner_id,
                    "schedule",
                    &nodes,
                    &edges,
                    json!({ "scheduledAt": now.to_rfc3339() }),
                )
                .await;
            }
        }
    });
}
