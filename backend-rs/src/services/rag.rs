use sha2::{Digest, Sha256};
use sqlx::Row;

use crate::error::AppResult;
use crate::models::RagCitation;
use crate::state::AppState;

pub const EMBEDDING_DIM: usize = 768;

/// Deterministic 768-dim fallback embedding compatible with pgvector HNSW when no embedding API key is set.
pub fn compute_deterministic_embedding_768(text: &str) -> Vec<f32> {
    let mut vec = vec![0.0f32; EMBEDDING_DIM];
    let lower = text.to_lowercase();
    for token in lower.split(|c: char| !c.is_alphanumeric()).filter(|t| t.len() >= 2) {
        let mut h = Sha256::new();
        h.update(token.as_bytes());
        let digest = h.finalize();
        let idx = (u16::from_be_bytes([digest[0], digest[1]]) as usize) % EMBEDDING_DIM;
        let sign = if digest[2] & 1 == 0 { 1.0f32 } else { -1.0f32 };
        vec[idx] += sign;
    }
    let norm = vec.iter().map(|v| v * v).sum::<f32>().sqrt();
    if norm > 0.0 {
        for v in &mut vec {
            *v /= norm;
        }
    }
    vec
}

pub fn to_pgvector_literal(vec: &[f32]) -> String {
    let inner: Vec<String> = vec
        .iter()
        .map(|v| if v.is_finite() { format!("{:.6}", v) } else { "0".into() })
        .collect();
    format!("[{}]", inner.join(","))
}

pub fn chunk_text(content: &str, chunk_size: usize, overlap: usize) -> Vec<String> {
    let clean = content.trim();
    if clean.is_empty() {
        return vec![];
    }
    let size = chunk_size.clamp(120, 4000);
    let ov = overlap.min(size / 2);
    let chars: Vec<char> = clean.chars().collect();
    let mut chunks = Vec::new();
    let mut start = 0usize;
    while start < chars.len() {
        let end = (start + size).min(chars.len());
        let slice: String = chars[start..end].iter().collect();
        if !slice.trim().is_empty() {
            chunks.push(slice.trim().to_string());
        }
        if end >= chars.len() {
            break;
        }
        start = end.saturating_sub(ov);
    }
    chunks
}

pub async fn embed_text(state: &AppState, text: &str) -> Vec<f32> {
    let key = state.config.gemini_api_key.trim();
    if !key.is_empty() {
        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent?key={}",
            key
        );
        let body = serde_json::json!({
            "model": "models/text-embedding-004",
            "content": { "parts": [{ "text": text.chars().take(6000).collect::<String>() }] }
        });
        if let Ok(resp) = state.http.post(&url).json(&body).send().await {
            if let Ok(val) = resp.json::<serde_json::Value>().await {
                if let Some(arr) = val["embedding"]["values"].as_array() {
                    if arr.len() == EMBEDDING_DIM {
                        return arr.iter().map(|v| v.as_f64().unwrap_or(0.0) as f32).collect();
                    }
                }
            }
        }
    }
    compute_deterministic_embedding_768(text)
}

/// Hybrid PostgreSQL pgvector (HNSW cosine distance) + GIN tsvector Full-Text Search.
pub async fn search_hybrid_pgvector(
    state: &AppState,
    query: &str,
    collection_ids: Option<&[String]>,
    top_k: i64,
) -> AppResult<Vec<RagCitation>> {
    let qvec = embed_text(state, query).await;
    let literal = to_pgvector_literal(&qvec);
    let limit = top_k.clamp(1, 20);

    let rows = if let Some(cids) = collection_ids.filter(|c| !c.is_empty()) {
        sqlx::query(
            "SELECT chunk_id, document_id, document_name, collection_id, collection_name,
                    chunk_index, content,
                    ((1.0 - (embedding <=> $1::vector)) * 0.72 +
                     COALESCE(ts_rank_cd(search_tsv, plainto_tsquery('simple', $2)), 0.0) * 0.28) AS hybrid_score
             FROM arahint_knowledge_vectors
             WHERE collection_id = ANY($3)
             ORDER BY hybrid_score DESC
             LIMIT $4",
        )
        .bind(&literal)
        .bind(query)
        .bind(cids)
        .bind(limit)
        .fetch_all(&state.db)
        .await?
    } else {
        sqlx::query(
            "SELECT chunk_id, document_id, document_name, collection_id, collection_name,
                    chunk_index, content,
                    ((1.0 - (embedding <=> $1::vector)) * 0.72 +
                     COALESCE(ts_rank_cd(search_tsv, plainto_tsquery('simple', $2)), 0.0) * 0.28) AS hybrid_score
             FROM arahint_knowledge_vectors
             ORDER BY hybrid_score DESC
             LIMIT $3",
        )
        .bind(&literal)
        .bind(query)
        .bind(limit)
        .fetch_all(&state.db)
        .await?
    };

    Ok(rows
        .into_iter()
        .map(|r| {
            let content: String = r.get("content");
            RagCitation {
                chunk_id: r.get("chunk_id"),
                document_id: r.get("document_id"),
                document_name: r.get("document_name"),
                collection_id: r.get("collection_id"),
                collection_name: r.get("collection_name"),
                chunk_index: r.get("chunk_index"),
                score: r.try_get::<f64, _>("hybrid_score").unwrap_or(0.0),
                excerpt: content.chars().take(420).collect(),
            }
        })
        .collect())
}
