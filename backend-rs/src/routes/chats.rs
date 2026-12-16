use std::convert::Infallible;
use std::sync::atomic::Ordering;
use std::time::Instant;

use async_stream::stream;
use axum::extract::{Multipart, Path, State};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use chrono::Utc;
use futures_util::Stream;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::middleware::auth::AuthUser;
use crate::models::{ChatAttachment, ChatConversation, ChatJobSnapshot, ChatMessage};
use crate::services::ai_gateway::{call_llm_provider, resolve_provider_and_model};
use crate::services::governance::{apply_pii_masking, evaluate_guardrails, get_kill_switch};
use crate::services::rag::search_hybrid_pgvector;
use crate::state::{AppState, SseJobEvent};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/chats", get(list_chats).post(create_chat))
        .route("/api/chats/attachments/upload", post(upload_attachments))
        .route(
            "/api/chats/:id",
            get(get_chat).patch(update_chat).delete(delete_chat),
        )
        .route("/api/chats/:id/completions", post(start_chat_completion))
        .route("/api/chats/:chat_id/jobs/:job_id/stream", get(stream_job))
        .route("/api/chats/:chat_id/jobs/:job_id/stop", post(stop_job))
        .route("/api/v1/chat/completions", post(openai_chat_completions))
}

fn map_chat(r: &sqlx::postgres::PgRow) -> ChatConversation {
    ChatConversation {
        id: r.get("id"),
        user_id: r.get("user_id"),
        title: r.get("title"),
        model_id: r.get("model_id"),
        provider_id: r.get("provider_id"),
        system_prompt: r.get("system_prompt"),
        collection_ids: serde_json::from_str(&r.get::<String, _>("collection_ids_json")).unwrap_or_default(),
        tool_ids: serde_json::from_str(&r.get::<String, _>("tool_ids_json")).unwrap_or_default(),
        skill_ids: serde_json::from_str(&r.get::<String, _>("skill_ids_json")).unwrap_or_default(),
        model_params: serde_json::from_str(&r.get::<String, _>("params_json")).unwrap_or_else(|_| json!({})),
        pinned: r.get("pinned"),
        created_at: r.get("created_at"),
        updated_at: r.get("updated_at"),
    }
}

fn map_message(r: &sqlx::postgres::PgRow) -> ChatMessage {
    ChatMessage {
        id: r.get("id"),
        chat_id: r.get("chat_id"),
        role: r.get("role"),
        content: r.get("content"),
        attachments: r
            .try_get::<Option<String>, _>("attachments_json")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok()),
        reasoning: r.try_get::<Option<String>, _>("reasoning").ok().flatten(),
        model_id: r.try_get::<Option<String>, _>("model_id").ok().flatten(),
        citations: r
            .try_get::<Option<String>, _>("citations_json")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok()),
        tool_calls: r
            .try_get::<Option<String>, _>("tool_calls_json")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok()),
        governance_meta: r
            .try_get::<Option<String>, _>("governance_json")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok()),
        created_at: r.get("created_at"),
    }
}

fn map_job(r: &sqlx::postgres::PgRow) -> ChatJobSnapshot {
    ChatJobSnapshot {
        id: r.get("id"),
        chat_id: r.get("chat_id"),
        user_id: r.get("user_id"),
        model_id: r.get("model_id"),
        status: r.get("status"),
        partial_content: r.get("partial_content"),
        reasoning: r.get("reasoning"),
        citations: serde_json::from_str(&r.get::<String, _>("citations_json")).unwrap_or_default(),
        tool_calls: serde_json::from_str(&r.get::<String, _>("tool_calls_json")).unwrap_or_default(),
        assistant_message_id: r.try_get("assistant_message_id").ok().flatten(),
        error_message: r.try_get("error_message").ok().flatten(),
        started_at: r.get("started_at"),
        updated_at: r.get("updated_at"),
        finished_at: r.try_get("finished_at").ok().flatten(),
    }
}

async fn list_chats(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    auth.require_menu("chat")?;
    let rows = sqlx::query(
        "SELECT * FROM chats WHERE user_id = $1 ORDER BY pinned DESC, updated_at DESC",
    )
    .bind(&auth.user.id)
    .fetch_all(&state.db)
    .await?;
    let chats: Vec<ChatConversation> = rows.iter().map(map_chat).collect();

    let job_rows = sqlx::query(
        "SELECT * FROM chat_jobs WHERE user_id = $1 AND status IN ('queued','running') ORDER BY started_at DESC",
    )
    .bind(&auth.user.id)
    .fetch_all(&state.db)
    .await?;
    let active_jobs: Vec<ChatJobSnapshot> = job_rows.iter().map(map_job).collect();

    Ok(Json(json!({ "chats": chats, "activeJobs": active_jobs })))
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct CreateChatPayload {
    title: Option<String>,
    model_id: Option<String>,
    provider_id: Option<String>,
    system_prompt: Option<String>,
    collection_ids: Option<Vec<String>>,
    tool_ids: Option<Vec<String>>,
    skill_ids: Option<Vec<String>>,
    model_params: Option<Value>,
}

async fn create_chat(
    auth: AuthUser,
    State(state): State<AppState>,
    body: Option<Json<CreateChatPayload>>,
) -> AppResult<Json<Value>> {
    auth.require_menu("chat")?;
    let payload = body.map(|b| b.0).unwrap_or_default();
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let model_id = payload.model_id.unwrap_or_else(|| "gemini-2.5-flash".into());
    let provider_id = payload.provider_id.unwrap_or_default();

    sqlx::query(
        "INSERT INTO chats (id, user_id, title, model_id, provider_id, system_prompt, collection_ids_json, tool_ids_json, skill_ids_json, params_json, pinned, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,FALSE,$11,$11)",
    )
    .bind(&id)
    .bind(&auth.user.id)
    .bind(payload.title.as_deref().unwrap_or("New Chat").trim())
    .bind(&model_id)
    .bind(&provider_id)
    .bind(payload.system_prompt.as_deref().unwrap_or(""))
    .bind(serde_json::to_string(&payload.collection_ids.unwrap_or_default()).unwrap())
    .bind(serde_json::to_string(&payload.tool_ids.unwrap_or_default()).unwrap())
    .bind(serde_json::to_string(&payload.skill_ids.unwrap_or_default()).unwrap())
    .bind(serde_json::to_string(&payload.model_params.unwrap_or_else(|| json!({}))).unwrap())
    .bind(&now)
    .execute(&state.db)
    .await?;

    let row = sqlx::query("SELECT * FROM chats WHERE id = $1")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({ "chat": map_chat(&row) })))
}

async fn get_chat(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_menu("chat")?;
    let row = sqlx::query("SELECT * FROM chats WHERE id = $1 AND user_id = $2")
        .bind(&id)
        .bind(&auth.user.id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Chat not found."))?;

    let msg_rows = sqlx::query("SELECT * FROM chat_messages WHERE chat_id = $1 ORDER BY created_at ASC")
        .bind(&id)
        .fetch_all(&state.db)
        .await?;
    let messages: Vec<ChatMessage> = msg_rows.iter().map(map_message).collect();

    let active_job = sqlx::query(
        "SELECT * FROM chat_jobs WHERE chat_id = $1 AND user_id = $2 AND status IN ('queued','running') ORDER BY started_at DESC LIMIT 1",
    )
    .bind(&id)
    .bind(&auth.user.id)
    .fetch_optional(&state.db)
    .await?
    .map(|r| map_job(&r));

    let failed_job = sqlx::query(
        "SELECT * FROM chat_jobs WHERE chat_id = $1 AND user_id = $2 AND status = 'failed' ORDER BY started_at DESC LIMIT 1",
    )
    .bind(&id)
    .bind(&auth.user.id)
    .fetch_optional(&state.db)
    .await?
    .map(|r| map_job(&r));

    Ok(Json(json!({
        "chat": map_chat(&row),
        "messages": messages,
        "activeJob": active_job,
        "failedJob": failed_job,
    })))
}

async fn update_chat(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    auth.require_menu("chat")?;
    let existing = sqlx::query("SELECT * FROM chats WHERE id = $1 AND user_id = $2")
        .bind(&id)
        .bind(&auth.user.id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Chat not found."))?;
    let cur = map_chat(&existing);
    let now = Utc::now().to_rfc3339();

    let title = body.get("title").and_then(|v| v.as_str()).unwrap_or(&cur.title);
    let model_id = body.get("modelId").and_then(|v| v.as_str()).unwrap_or(&cur.model_id);
    let provider_id = body.get("providerId").and_then(|v| v.as_str()).unwrap_or(&cur.provider_id);
    let system_prompt = body.get("systemPrompt").and_then(|v| v.as_str()).unwrap_or(&cur.system_prompt);
    let pinned = body.get("pinned").and_then(|v| v.as_bool()).unwrap_or(cur.pinned);
    let col_json = body
        .get("collectionIds")
        .map(|v| v.to_string())
        .unwrap_or_else(|| serde_json::to_string(&cur.collection_ids).unwrap());
    let tool_json = body
        .get("toolIds")
        .map(|v| v.to_string())
        .unwrap_or_else(|| serde_json::to_string(&cur.tool_ids).unwrap());
    let skill_json = body
        .get("skillIds")
        .map(|v| v.to_string())
        .unwrap_or_else(|| serde_json::to_string(&cur.skill_ids).unwrap());
    let params_json = body
        .get("modelParams")
        .map(|v| v.to_string())
        .unwrap_or_else(|| cur.model_params.to_string());

    sqlx::query(
        "UPDATE chats SET title=$1, model_id=$2, provider_id=$3, system_prompt=$4,
                          collection_ids_json=$5, tool_ids_json=$6, skill_ids_json=$7,
                          params_json=$8, pinned=$9, updated_at=$10
         WHERE id=$11 AND user_id=$12",
    )
    .bind(title)
    .bind(model_id)
    .bind(provider_id)
    .bind(system_prompt)
    .bind(col_json)
    .bind(tool_json)
    .bind(skill_json)
    .bind(params_json)
    .bind(pinned)
    .bind(&now)
    .bind(&id)
    .bind(&auth.user.id)
    .execute(&state.db)
    .await?;

    let row = sqlx::query("SELECT * FROM chats WHERE id = $1")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({ "chat": map_chat(&row) })))
}

async fn delete_chat(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_menu("chat")?;
    let res = sqlx::query("DELETE FROM chats WHERE id = $1 AND user_id = $2")
        .bind(&id)
        .bind(&auth.user.id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": res.rows_affected() > 0 })))
}

async fn upload_attachments(
    auth: AuthUser,
    mut multipart: Multipart,
) -> AppResult<Json<Value>> {
    auth.require_menu("chat")?;
    let mut attachments = Vec::new();
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::bad_request(format!("Invalid multipart payload: {}", e)))?
    {
        let filename = field
            .file_name()
            .map(|s| s.to_string())
            .unwrap_or_else(|| "attachment.bin".into());
        let mime_type = field
            .content_type()
            .map(|s| s.to_string())
            .unwrap_or_else(|| "application/octet-stream".into());
        let data = field
            .bytes()
            .await
            .map_err(|e| AppError::bad_request(format!("Failed reading upload: {}", e)))?;

        if data.len() > 15 * 1024 * 1024 {
            return Err(AppError::bad_request("Attachment exceeds 15 MB limit."));
        }

        let is_image = mime_type.starts_with("image/");
        let data_url = if is_image {
            Some(format!("data:{};base64,{}", mime_type, STANDARD.encode(&data)))
        } else {
            None
        };
        let extracted_text = if !is_image {
            String::from_utf8(data.to_vec())
                .ok()
                .map(|s| s.chars().take(24_000).collect())
        } else {
            None
        };

        attachments.push(ChatAttachment {
            id: Uuid::new_v4().to_string(),
            filename,
            mime_type,
            size_bytes: data.len() as i64,
            kind: if is_image { "image".into() } else { "file".into() },
            storage_key: None,
            data_url,
            extracted_text,
        });
    }
    Ok(Json(json!({ "attachments": attachments })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompletionPayload {
    message: String,
    attachments: Option<Vec<ChatAttachment>>,
    model_id: Option<String>,
    provider_id: Option<String>,
    collection_ids: Option<Vec<String>>,
    system_prompt: Option<String>,
}

/// Starts a persistent background Tokio task for chat completion that continues
/// running & saves the final assistant message to PostgreSQL even if the client disconnects.
async fn start_chat_completion(
    auth: AuthUser,
    Path(chat_id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<CompletionPayload>,
) -> AppResult<Sse<impl Stream<Item = Result<Event, Infallible>>>> {
    auth.require_menu("chat")?;

    // Check Kill Switch
    let ks = get_kill_switch(&state.db).await;
    if ks.enabled && !(auth.is_admin() && ks.allow_admins) {
        return Err(AppError::forbidden(if ks.reason.is_empty() {
            "AI requests are paused by administrator kill switch."
        } else {
            &ks.reason
        }));
    }

    let chat_row = sqlx::query("SELECT * FROM chats WHERE id = $1 AND user_id = $2")
        .bind(&chat_id)
        .bind(&auth.user.id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Chat not found."))?;
    let chat = map_chat(&chat_row);

    // Governance: PII Masking + Guardrails on input
    let pii_in = apply_pii_masking(&state.db, &body.message, "input").await;
    let gr_in = evaluate_guardrails(&state.db, &pii_in.masked_text, "input").await;
    if !gr_in.allowed {
        return Err(AppError::forbidden(
            gr_in
                .block_message
                .unwrap_or_else(|| "Prompt blocked by guardrail policy.".into()),
        ));
    }

    let now = Utc::now().to_rfc3339();
    let user_msg_id = Uuid::new_v4().to_string();
    let attachments_json = body
        .attachments
        .as_ref()
        .map(|a| serde_json::to_string(a).unwrap_or_else(|_| "[]".into()));

    sqlx::query(
        "INSERT INTO chat_messages (id, chat_id, role, content, attachments_json, created_at)
         VALUES ($1,$2,'user',$3,$4,$5)",
    )
    .bind(&user_msg_id)
    .bind(&chat_id)
    .bind(&gr_in.sanitized_text)
    .bind(&attachments_json)
    .bind(&now)
    .execute(&state.db)
    .await?;

    let new_title = if chat.title == "New Chat" && !body.message.trim().is_empty() {
        body.message.trim().chars().take(48).collect::<String>()
    } else {
        chat.title.clone()
    };

    let model_id = body
        .model_id
        .clone()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| chat.model_id.clone());
    let provider_id = body
        .provider_id
        .clone()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| chat.provider_id.clone());

    sqlx::query("UPDATE chats SET title = $1, model_id = $2, provider_id = $3, updated_at = $4 WHERE id = $5")
        .bind(&new_title)
        .bind(&model_id)
        .bind(&provider_id)
        .bind(&now)
        .bind(&chat_id)
        .execute(&state.db)
        .await?;

    let job_id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO chat_jobs (id, chat_id, user_id, model_id, status, started_at, updated_at)
         VALUES ($1,$2,$3,$4,'running',$5,$5)",
    )
    .bind(&job_id)
    .bind(&chat_id)
    .bind(&auth.user.id)
    .bind(&model_id)
    .bind(&now)
    .execute(&state.db)
    .await?;

    let user_message = ChatMessage {
        id: user_msg_id,
        chat_id: chat_id.clone(),
        role: "user".into(),
        content: gr_in.sanitized_text.clone(),
        attachments: body.attachments.clone(),
        reasoning: None,
        model_id: None,
        citations: None,
        tool_calls: None,
        governance_meta: None,
        created_at: now.clone(),
    };

    // Spawn decoupled background task so closing browser does NOT abort AI processing
    let bg_state = state.clone();
    let bg_chat_id = chat_id.clone();
    let bg_job_id = job_id.clone();
    let bg_user_id = auth.user.id.clone();
    let bg_tenant_id = auth.user.tenant_id.clone();
    let bg_model_id = model_id.clone();
    let bg_provider_id = provider_id.clone();
    let bg_collections = body
        .collection_ids
        .clone()
        .unwrap_or_else(|| chat.collection_ids.clone());
    let bg_sys_prompt = body
        .system_prompt
        .clone()
        .unwrap_or_else(|| chat.system_prompt.clone());
    let bg_prompt = gr_in.sanitized_text.clone();
    let pii_count = pii_in.redaction_count as i32;

    let (tx_ready, rx_ready) =
        tokio::sync::oneshot::channel::<tokio::sync::broadcast::Sender<SseJobEvent>>();
    let handle = tokio::spawn(async move {
        let tx = match rx_ready.await {
            Ok(t) => t,
            Err(_) => return,
        };
        let started = Instant::now();
        bg_state.metrics.ai_requests.fetch_add(1, Ordering::Relaxed);

        let resolved = match resolve_provider_and_model(
            &bg_state,
            &bg_model_id,
            Some(bg_provider_id.as_str()),
        )
        .await
        {
            Ok(r) => r,
            Err(e) => {
                let err_msg = e.to_string();
                let _ = sqlx::query(
                    "UPDATE chat_jobs SET status='failed', error_message=$1, updated_at=$2, finished_at=$2 WHERE id=$3",
                )
                .bind(&err_msg)
                .bind(Utc::now().to_rfc3339())
                .bind(&bg_job_id)
                .execute(&bg_state.db)
                .await;
                let _ = tx.send(SseJobEvent {
                    event: "error".into(),
                    data: json!({ "error": err_msg }),
                });
                bg_state.chat_jobs.remove(&bg_job_id).await;
                return;
            }
        };

        // Optional pgvector RAG retrieval
        let mut combined_collections = bg_collections;
        for cid in &resolved.knowledge_ids {
            if !combined_collections.contains(cid) {
                combined_collections.push(cid.clone());
            }
        }
        let mut rag_context = String::new();
        let mut citations = Vec::new();
        if !combined_collections.is_empty() {
            if let Ok(matches) =
                search_hybrid_pgvector(&bg_state, &bg_prompt, Some(&combined_collections), 5).await
            {
                if !matches.is_empty() {
                    rag_context.push_str("\n\nRelevant Knowledge Base Context:\n");
                    for (idx, c) in matches.iter().enumerate() {
                        rag_context.push_str(&format!(
                            "[{}] ({}) {}\n",
                            idx + 1,
                            c.document_name,
                            c.excerpt
                        ));
                    }
                    citations = matches;
                    let _ = tx.send(SseJobEvent {
                        event: "citations".into(),
                        data: json!({ "citations": citations }),
                    });
                }
            }
        }

        // Load recent conversation history
        let hist_rows = sqlx::query(
            "SELECT role, content FROM chat_messages WHERE chat_id = $1 ORDER BY created_at ASC LIMIT 30",
        )
        .bind(&bg_chat_id)
        .fetch_all(&bg_state.db)
        .await
        .unwrap_or_default();
        let messages: Vec<Value> = hist_rows
            .into_iter()
            .map(|r| {
                json!({
                    "role": r.get::<String, _>("role"),
                    "content": r.get::<String, _>("content"),
                })
            })
            .collect();

        let effective_sys = format!(
            "{}{}{}",
            resolved.system_prompt,
            if bg_sys_prompt.is_empty() {
                String::new()
            } else {
                format!("\n{}", bg_sys_prompt)
            },
            rag_context
        );

        match call_llm_provider(&bg_state, &resolved, &effective_sys, &messages, None).await {
            Ok(out) => {
                let pii_out = apply_pii_masking(&bg_state.db, &out.content, "output").await;
                let gr_out = evaluate_guardrails(&bg_state.db, &pii_out.masked_text, "output").await;
                let final_text = if gr_out.allowed {
                    gr_out.sanitized_text
                } else {
                    gr_out
                        .block_message
                        .unwrap_or_else(|| "Response blocked by output guardrail.".into())
                };

                if !out.reasoning.is_empty() {
                    let _ = tx.send(SseJobEvent {
                        event: "reasoning".into(),
                        data: json!({ "reasoning": out.reasoning }),
                    });
                }
                let _ = tx.send(SseJobEvent {
                    event: "delta".into(),
                    data: json!({ "delta": final_text }),
                });

                let finish_now = Utc::now().to_rfc3339();
                let assistant_id = Uuid::new_v4().to_string();
                let cit_json = serde_json::to_string(&citations).unwrap_or_else(|_| "[]".into());
                let _ = sqlx::query(
                    "INSERT INTO chat_messages (id, chat_id, role, content, reasoning, model_id, citations_json, created_at)
                     VALUES ($1,$2,'assistant',$3,$4,$5,$6,$7)",
                )
                .bind(&assistant_id)
                .bind(&bg_chat_id)
                .bind(&final_text)
                .bind(if out.reasoning.is_empty() { None } else { Some(out.reasoning.clone()) })
                .bind(&bg_model_id)
                .bind(&cit_json)
                .bind(&finish_now)
                .execute(&bg_state.db)
                .await;

                let _ = sqlx::query(
                    "UPDATE chat_jobs SET status='completed', partial_content=$1, reasoning=$2,
                                          citations_json=$3, assistant_message_id=$4, updated_at=$5, finished_at=$5
                     WHERE id=$6",
                )
                .bind(&final_text)
                .bind(&out.reasoning)
                .bind(&cit_json)
                .bind(&assistant_id)
                .bind(&finish_now)
                .bind(&bg_job_id)
                .execute(&bg_state.db)
                .await;

                let total_tokens = out.prompt_tokens + out.completion_tokens;
                bg_state
                    .metrics
                    .ai_tokens_total
                    .fetch_add(total_tokens.max(0) as u64, Ordering::Relaxed);
                let _ = sqlx::query(
                    "INSERT INTO usage_logs (id, user_id, tenant_id, model_id, provider_id, prompt_tokens, completion_tokens, total_tokens, estimated_cost_usd, latency_ms, status, pii_masked_count, created_at)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,$9,'ok',$10,$11)",
                )
                .bind(Uuid::new_v4().to_string())
                .bind(&bg_user_id)
                .bind(&bg_tenant_id)
                .bind(&bg_model_id)
                .bind(&resolved.provider_id)
                .bind(out.prompt_tokens)
                .bind(out.completion_tokens)
                .bind(total_tokens)
                .bind(started.elapsed().as_millis() as i64)
                .bind(pii_count + pii_out.redaction_count as i32)
                .bind(&finish_now)
                .execute(&bg_state.db)
                .await;

                let saved_msg = ChatMessage {
                    id: assistant_id,
                    chat_id: bg_chat_id.clone(),
                    role: "assistant".into(),
                    content: final_text,
                    attachments: None,
                    reasoning: if out.reasoning.is_empty() {
                        None
                    } else {
                        Some(out.reasoning)
                    },
                    model_id: Some(bg_model_id),
                    citations: if citations.is_empty() { None } else { Some(citations) },
                    tool_calls: None,
                    governance_meta: None,
                    created_at: finish_now,
                };
                let _ = tx.send(SseJobEvent {
                    event: "done".into(),
                    data: json!({ "message": saved_msg }),
                });
            }
            Err(e) => {
                let err_msg = e.to_string();
                let now_err = Utc::now().to_rfc3339();
                let _ = sqlx::query(
                    "UPDATE chat_jobs SET status='failed', error_message=$1, updated_at=$2, finished_at=$2 WHERE id=$3",
                )
                .bind(&err_msg)
                .bind(&now_err)
                .bind(&bg_job_id)
                .execute(&bg_state.db)
                .await;
                let _ = tx.send(SseJobEvent {
                    event: "error".into(),
                    data: json!({ "error": err_msg }),
                });
            }
        }
        bg_state.chat_jobs.remove(&bg_job_id).await;
    });

    let tx = state.chat_jobs.register(job_id.clone(), handle.abort_handle()).await;
    let mut rx = tx.subscribe();
    let _ = tx_ready.send(tx);

    let init_job_id = job_id.clone();
    let init_chat_id = chat_id.clone();
    let init_model_id = model_id.clone();

    let sse_stream = stream! {
        yield Ok::<Event, Infallible>(Event::default().event("user_message").data(json!({ "message": user_message, "title": new_title }).to_string()));
        yield Ok::<Event, Infallible>(Event::default().event("job_started").data(json!({ "jobId": init_job_id, "chatId": init_chat_id, "modelId": init_model_id }).to_string()));

        while let Ok(ev) = rx.recv().await {
            let terminal = matches!(ev.event.as_str(), "done" | "error" | "stopped");
            yield Ok::<Event, Infallible>(Event::default().event(ev.event).data(ev.data.to_string()));
            if terminal {
                break;
            }
        }
    };

    Ok(Sse::new(sse_stream).keep_alive(KeepAlive::default()))
}

async fn stream_job(
    auth: AuthUser,
    Path((chat_id, job_id)): Path<(String, String)>,
    State(state): State<AppState>,
) -> AppResult<Sse<impl Stream<Item = Result<Event, Infallible>>>> {
    auth.require_menu("chat")?;
    let row = sqlx::query("SELECT * FROM chat_jobs WHERE id = $1 AND chat_id = $2 AND user_id = $3")
        .bind(&job_id)
        .bind(&chat_id)
        .bind(&auth.user.id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Chat job not found."))?;
    let snapshot = map_job(&row);
    let maybe_rx = state.chat_jobs.subscribe(&job_id).await;

    let sse_stream = stream! {
        yield Ok::<Event, Infallible>(Event::default().event("snapshot").data(json!({ "job": snapshot }).to_string()));
        if let Some(mut rx) = maybe_rx {
            while let Ok(ev) = rx.recv().await {
                let terminal = matches!(ev.event.as_str(), "done" | "error" | "stopped");
                yield Ok::<Event, Infallible>(Event::default().event(ev.event).data(ev.data.to_string()));
                if terminal {
                    break;
                }
            }
        }
    };
    Ok(Sse::new(sse_stream).keep_alive(KeepAlive::default()))
}

async fn stop_job(
    auth: AuthUser,
    Path((chat_id, job_id)): Path<(String, String)>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_menu("chat")?;
    state.chat_jobs.abort_job(&job_id).await;
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE chat_jobs SET status='stopped', updated_at=$1, finished_at=$1 WHERE id=$2 AND chat_id=$3 AND user_id=$4",
    )
    .bind(&now)
    .bind(&job_id)
    .bind(&chat_id)
    .bind(&auth.user.id)
    .execute(&state.db)
    .await?;

    let job = sqlx::query("SELECT * FROM chat_jobs WHERE id = $1")
        .bind(&job_id)
        .fetch_optional(&state.db)
        .await?
        .map(|r| map_job(&r));
    Ok(Json(json!({ "ok": true, "job": job, "savedMessage": Value::Null })))
}

#[derive(Deserialize)]
struct OpenAiCompletionPayload {
    model: String,
    messages: Vec<Value>,
    temperature: Option<f64>,
}

async fn openai_chat_completions(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<OpenAiCompletionPayload>,
) -> AppResult<Json<Value>> {
    let resolved = resolve_provider_and_model(&state, &body.model, None).await?;
    let out = call_llm_provider(
        &state,
        &resolved,
        &resolved.system_prompt,
        &body.messages,
        body.temperature,
    )
    .await?;
    let _ = auth;
    Ok(Json(json!({
        "id": format!("chatcmpl-{}", Uuid::new_v4().simple()),
        "object": "chat.completion",
        "created": Utc::now().timestamp(),
        "model": body.model,
        "choices": [{
            "index": 0,
            "message": { "role": "assistant", "content": out.content },
            "finish_reason": "stop"
        }],
        "usage": {
            "prompt_tokens": out.prompt_tokens,
            "completion_tokens": out.completion_tokens,
            "total_tokens": out.prompt_tokens + out.completion_tokens
        }
    })))
}
