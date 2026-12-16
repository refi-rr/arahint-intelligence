use serde_json::{json, Value};
use sqlx::Row;

use crate::error::{AppError, AppResult};
use crate::state::AppState;

pub struct ResolvedProvider {
    pub provider_id: String,
    pub provider_type: String,
    pub base_url: String,
    pub api_key: String,
    pub actual_model_id: String,
    pub system_prompt: String,
    pub knowledge_ids: Vec<String>,
    pub tool_ids: Vec<String>,
}

pub async fn resolve_provider_and_model(
    state: &AppState,
    requested_model: &str,
    requested_provider_id: Option<&str>,
) -> AppResult<ResolvedProvider> {
    // 1. Check Model Profile first
    if let Some(prof) = sqlx::query("SELECT * FROM model_profiles WHERE id = $1 AND enabled = TRUE")
        .bind(requested_model)
        .fetch_optional(&state.db)
        .await?
    {
        let pid: String = prof.get("provider_id");
        let prov = sqlx::query("SELECT * FROM providers WHERE id = $1 AND enabled = TRUE")
            .bind(&pid)
            .fetch_optional(&state.db)
            .await?
            .ok_or_else(|| AppError::bad_request("Mapped provider for model profile is disabled or missing."))?;

        return Ok(ResolvedProvider {
            provider_id: pid,
            provider_type: prov.get("type"),
            base_url: prov.get("base_url"),
            api_key: prov.get("api_key"),
            actual_model_id: prof.get("base_model_id"),
            system_prompt: prof.get("system_prompt"),
            knowledge_ids: serde_json::from_str(&prof.get::<String, _>("knowledge_ids_json")).unwrap_or_default(),
            tool_ids: serde_json::from_str(&prof.get::<String, _>("tool_ids_json")).unwrap_or_default(),
        });
    }

    // 2. Direct provider match
    let prov = if let Some(pid) = requested_provider_id.filter(|s| !s.trim().is_empty()) {
        sqlx::query("SELECT * FROM providers WHERE id = $1 AND enabled = TRUE")
            .bind(pid)
            .fetch_optional(&state.db)
            .await?
    } else {
        sqlx::query("SELECT * FROM providers WHERE enabled = TRUE ORDER BY is_system DESC, created_at ASC LIMIT 1")
            .fetch_optional(&state.db)
            .await?
    };

    let Some(prov) = prov else {
        return Ok(ResolvedProvider {
            provider_id: "builtin".into(),
            provider_type: "gemini-builtin".into(),
            base_url: "https://generativelanguage.googleapis.com".into(),
            api_key: state.config.gemini_api_key.clone(),
            actual_model_id: if requested_model.is_empty() {
                "gemini-2.5-flash".into()
            } else {
                requested_model.to_string()
            },
            system_prompt: String::new(),
            knowledge_ids: vec![],
            tool_ids: vec![],
        });
    };

    Ok(ResolvedProvider {
        provider_id: prov.get("id"),
        provider_type: prov.get("type"),
        base_url: prov.get("base_url"),
        api_key: prov.get("api_key"),
        actual_model_id: requested_model.to_string(),
        system_prompt: String::new(),
        knowledge_ids: vec![],
        tool_ids: vec![],
    })
}

pub struct CompletionOutput {
    pub content: String,
    pub reasoning: String,
    pub prompt_tokens: i64,
    pub completion_tokens: i64,
}

/// Unified multi-provider completion caller (Gemini, OpenAI-compatible, Anthropic, Ollama).
pub async fn call_llm_provider(
    state: &AppState,
    resolved: &ResolvedProvider,
    system_prompt: &str,
    messages: &[Value],
    temperature: Option<f64>,
) -> AppResult<CompletionOutput> {
    let ptype = resolved.provider_type.as_str();
    let api_key = if resolved.api_key.trim().is_empty() && (ptype == "gemini-builtin" || ptype == "gemini") {
        state.config.gemini_api_key.trim().to_string()
    } else {
        resolved.api_key.trim().to_string()
    };

    if ptype == "gemini-builtin" || ptype == "gemini" {
        if api_key.is_empty() {
            return Err(AppError::bad_request(
                "GEMINI_API_KEY is not configured on the backend server.",
            ));
        }
        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent?key={}",
            resolved.actual_model_id, api_key
        );

        let contents: Vec<Value> = messages
            .iter()
            .filter(|m| m["role"].as_str() != Some("system"))
            .map(|m| {
                let role = if m["role"].as_str() == Some("assistant") {
                    "model"
                } else {
                    "user"
                };
                let text = m["content"].as_str().unwrap_or("");
                json!({ "role": role, "parts": [{ "text": text }] })
            })
            .collect();

        let mut body = json!({ "contents": contents });
        if !system_prompt.trim().is_empty() {
            body["systemInstruction"] = json!({ "parts": [{ "text": system_prompt }] });
        }
        if let Some(t) = temperature {
            body["generationConfig"] = json!({ "temperature": t });
        }

        let resp = state
            .http
            .post(&url)
            .json(&body)
            .send()
            .await
            .map_err(|e| AppError::internal(format!("Gemini request failed: {}", e)))?;

        let status = resp.status();
        let data: Value = resp
            .json()
            .await
            .map_err(|e| AppError::internal(format!("Invalid Gemini response: {}", e)))?;
        if !status.is_success() {
            let msg = data["error"]["message"]
                .as_str()
                .unwrap_or("Gemini API returned an error");
            return Err(AppError::bad_request(msg));
        }

        let content = data["candidates"][0]["content"]["parts"]
            .as_array()
            .map(|parts| {
                parts
                    .iter()
                    .filter_map(|p| p["text"].as_str())
                    .collect::<Vec<_>>()
                    .join("")
            })
            .unwrap_or_default();

        let prompt_tokens = data["usageMetadata"]["promptTokenCount"].as_i64().unwrap_or(0);
        let completion_tokens = data["usageMetadata"]["candidatesTokenCount"].as_i64().unwrap_or(0);

        return Ok(CompletionOutput {
            content,
            reasoning: String::new(),
            prompt_tokens,
            completion_tokens,
        });
    }

    if ptype == "anthropic" {
        let base = if resolved.base_url.trim().is_empty() {
            "https://api.anthropic.com"
        } else {
            resolved.base_url.trim().trim_end_matches('/')
        };
        let url = format!("{}/v1/messages", base);
        let filtered: Vec<Value> = messages
            .iter()
            .filter(|m| m["role"].as_str() != Some("system"))
            .cloned()
            .collect();
        let body = json!({
            "model": resolved.actual_model_id,
            "max_tokens": 4096,
            "system": system_prompt,
            "messages": filtered,
        });
        let resp = state
            .http
            .post(&url)
            .header("x-api-key", &api_key)
            .header("anthropic-version", "2023-06-01")
            .json(&body)
            .send()
            .await
            .map_err(|e| AppError::internal(format!("Anthropic request failed: {}", e)))?;
        let data: Value = resp
            .json()
            .await
            .map_err(|e| AppError::internal(format!("Invalid Anthropic response: {}", e)))?;
        let content = data["content"][0]["text"].as_str().unwrap_or("").to_string();
        return Ok(CompletionOutput {
            content,
            reasoning: String::new(),
            prompt_tokens: data["usage"]["input_tokens"].as_i64().unwrap_or(0),
            completion_tokens: data["usage"]["output_tokens"].as_i64().unwrap_or(0),
        });
    }

    // Default: OpenAI-compatible / Ollama
    let base = resolved.base_url.trim().trim_end_matches('/');
    let url = if ptype == "ollama" {
        format!("{}/v1/chat/completions", base.trim_end_matches("/v1"))
    } else {
        format!("{}/chat/completions", base)
    };

    let mut full_msgs = Vec::new();
    if !system_prompt.trim().is_empty() {
        full_msgs.push(json!({ "role": "system", "content": system_prompt }));
    }
    full_msgs.extend(messages.iter().cloned());

    let mut body = json!({
        "model": resolved.actual_model_id,
        "messages": full_msgs,
        "stream": false,
    });
    if let Some(t) = temperature {
        body["temperature"] = json!(t);
    }

    let mut req = state.http.post(&url).json(&body);
    if !api_key.is_empty() {
        req = req.bearer_auth(&api_key);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| AppError::internal(format!("Upstream AI provider request failed: {}", e)))?;
    let status = resp.status();
    let data: Value = resp
        .json()
        .await
        .map_err(|e| AppError::internal(format!("Invalid upstream JSON: {}", e)))?;
    if !status.is_success() {
        let msg = data["error"]["message"]
            .as_str()
            .unwrap_or("Upstream provider returned an error");
        return Err(AppError::bad_request(msg));
    }

    let msg_obj = &data["choices"][0]["message"];
    let content = msg_obj["content"].as_str().unwrap_or("").to_string();
    let reasoning = msg_obj["reasoning_content"]
        .as_str()
        .or_else(|| msg_obj["reasoning"].as_str())
        .unwrap_or("")
        .to_string();
    let prompt_tokens = data["usage"]["prompt_tokens"].as_i64().unwrap_or(0);
    let completion_tokens = data["usage"]["completion_tokens"].as_i64().unwrap_or(0);

    Ok(CompletionOutput {
        content,
        reasoning,
        prompt_tokens,
        completion_tokens,
    })
}
