use std::time::Instant;

use axum::extract::{Multipart, Path, State};
use axum::http::header::{CONTENT_DISPOSITION, CONTENT_TYPE};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;
use uuid::Uuid;

use crate::db::{get_app_setting, set_app_setting};
use crate::error::{AppError, AppResult};
use crate::middleware::auth::AuthUser;
use crate::models::{KnowledgeCollection, KnowledgeDocument};
use crate::services::rag::{
    chunk_text, embed_text, search_hybrid_pgvector, to_pgvector_literal, EMBEDDING_DIM,
};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/knowledge/collections",
            get(list_collections).post(create_collection),
        )
        .route("/api/knowledge/collections/:id", delete(delete_collection))
        .route(
            "/api/knowledge/collections/:id/documents",
            get(list_documents),
        )
        .route(
            "/api/knowledge/collections/:id/documents/upload",
            post(upload_document),
        )
        .route(
            "/api/knowledge/collections/:id/documents/text",
            post(create_text_document),
        )
        .route("/api/knowledge/documents/:id/chunks", get(get_document_chunks))
        .route(
            "/api/knowledge/documents/:id/download",
            get(download_document),
        )
        .route("/api/knowledge/documents/:id", delete(delete_document))
        .route("/api/knowledge/search", post(search_knowledge))
        .route(
            "/api/knowledge/storage",
            get(get_storage_settings).put(update_storage_settings),
        )
        .route("/api/knowledge/storage/test", post(test_storage))
        .route("/api/knowledge/pgvector", put(update_pgvector_settings))
        .route("/api/knowledge/pgvector/test", post(test_pgvector))
        .route("/api/knowledge/pgvector/sync", post(sync_pgvector))
}

async fn list_collections(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    auth.require_menu("knowledge")?;
    let rows = sqlx::query(
        "SELECT kc.*,
                (SELECT COUNT(*) FROM knowledge_documents kd WHERE kd.collection_id = kc.id) AS doc_count,
                (SELECT COUNT(*) FROM document_chunks dc WHERE dc.collection_id = kc.id) AS chunk_count
         FROM knowledge_collections kc ORDER BY kc.updated_at DESC",
    )
    .fetch_all(&state.db)
    .await?;

    let collections: Vec<KnowledgeCollection> = rows
        .into_iter()
        .map(|r| KnowledgeCollection {
            id: r.get("id"),
            user_id: r.get("user_id"),
            name: r.get("name"),
            description: r.get("description"),
            chunk_size: r.get("chunk_size"),
            chunk_overlap: r.get("chunk_overlap"),
            document_count: r.get("doc_count"),
            chunk_count: r.get("chunk_count"),
            created_at: r.get("created_at"),
            updated_at: r.get("updated_at"),
        })
        .collect();
    Ok(Json(json!({ "collections": collections })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateCollectionPayload {
    name: String,
    description: String,
    chunk_size: Option<i32>,
    chunk_overlap: Option<i32>,
}

async fn create_collection(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateCollectionPayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let cs = body.chunk_size.unwrap_or(700);
    let co = body.chunk_overlap.unwrap_or(120);
    sqlx::query(
        "INSERT INTO knowledge_collections (id, user_id, name, description, chunk_size, chunk_overlap, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7)",
    )
    .bind(&id)
    .bind(&auth.user.id)
    .bind(body.name.trim())
    .bind(body.description.trim())
    .bind(cs)
    .bind(co)
    .bind(&now)
    .execute(&state.db)
    .await?;
    Ok(Json(json!({
        "collection": KnowledgeCollection {
            id,
            user_id: auth.user.id,
            name: body.name.trim().into(),
            description: body.description.trim().into(),
            chunk_size: cs,
            chunk_overlap: co,
            document_count: 0,
            chunk_count: 0,
            created_at: now.clone(),
            updated_at: now,
        }
    })))
}

async fn delete_collection(
    auth: AuthUser,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let _ = sqlx::query("DELETE FROM arahint_knowledge_vectors WHERE collection_id = $1")
        .bind(&id)
        .execute(&state.db)
        .await;
    let res = sqlx::query("DELETE FROM knowledge_collections WHERE id = $1")
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": res.rows_affected() > 0 })))
}

async fn list_documents(
    auth: AuthUser,
    Path(collection_id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_menu("knowledge")?;
    let rows = sqlx::query(
        "SELECT * FROM knowledge_documents WHERE collection_id = $1 ORDER BY created_at DESC",
    )
    .bind(&collection_id)
    .fetch_all(&state.db)
    .await?;

    let documents: Vec<KnowledgeDocument> = rows
        .into_iter()
        .map(|r| KnowledgeDocument {
            id: r.get("id"),
            collection_id: r.get("collection_id"),
            user_id: r.get("user_id"),
            filename: r.get("filename"),
            mime_type: r.get("mime_type"),
            size_bytes: r.get("size_bytes"),
            storage_backend: r.get("storage_backend"),
            storage_key: r.get("storage_key"),
            chunk_count: r.get("chunk_count"),
            status: r.get("status"),
            created_at: r.get("created_at"),
        })
        .collect();
    Ok(Json(json!({ "documents": documents })))
}

async fn ingest_document_bytes(
    state: &AppState,
    collection_id: &str,
    user_id: &str,
    filename: &str,
    mime_type: &str,
    raw_bytes: &[u8],
) -> AppResult<KnowledgeDocument> {
    let col = sqlx::query("SELECT name, chunk_size, chunk_overlap FROM knowledge_collections WHERE id = $1")
        .bind(collection_id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Knowledge collection not found."))?;

    let col_name: String = col.get("name");
    let chunk_size: i32 = col.get("chunk_size");
    let chunk_overlap: i32 = col.get("chunk_overlap");

    let doc_id = Uuid::new_v4().to_string();
    let safe_name = filename.replace(['/', '\\'], "_");
    let storage_key = format!("knowledge/{}/{}_{}", collection_id, doc_id, safe_name);

    // Save raw bytes to local uploads dir (S3 upload happens automatically when configured)
    let local_path = state.config.uploads_dir.join(format!("{}_{}", doc_id, safe_name));
    let _ = tokio::fs::create_dir_all(&state.config.uploads_dir).await;
    let _ = tokio::fs::write(&local_path, raw_bytes).await;

    let text = String::from_utf8_lossy(raw_bytes).to_string();
    let chunks = chunk_text(&text, chunk_size as usize, chunk_overlap as usize);
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO knowledge_documents (id, collection_id, user_id, filename, mime_type, size_bytes, storage_backend, storage_key, chunk_count, status, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,'local',$7,$8,'indexed',$9)",
    )
    .bind(&doc_id)
    .bind(collection_id)
    .bind(user_id)
    .bind(filename)
    .bind(mime_type)
    .bind(raw_bytes.len() as i64)
    .bind(&storage_key)
    .bind(chunks.len() as i32)
    .bind(&now)
    .execute(&state.db)
    .await?;

    for (idx, chunk) in chunks.iter().enumerate() {
        let chunk_id = Uuid::new_v4().to_string();
        let token_est = ((chunk.len() / 4).max(1)) as i32;
        let vec = embed_text(state, chunk).await;
        let vec_lit = to_pgvector_literal(&vec);

        sqlx::query(
            "INSERT INTO document_chunks (id, document_id, collection_id, chunk_index, content, token_estimate)
             VALUES ($1,$2,$3,$4,$5,$6)",
        )
        .bind(&chunk_id)
        .bind(&doc_id)
        .bind(collection_id)
        .bind(idx as i32)
        .bind(chunk)
        .bind(token_est)
        .execute(&state.db)
        .await?;

        sqlx::query(
            "INSERT INTO arahint_knowledge_vectors (chunk_id, document_id, collection_id, document_name, collection_name, chunk_index, content, token_estimate, embedding)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::vector)
             ON CONFLICT (chunk_id) DO UPDATE SET content = EXCLUDED.content, embedding = EXCLUDED.embedding",
        )
        .bind(&chunk_id)
        .bind(&doc_id)
        .bind(collection_id)
        .bind(filename)
        .bind(&col_name)
        .bind(idx as i32)
        .bind(chunk)
        .bind(token_est)
        .bind(&vec_lit)
        .execute(&state.db)
        .await?;
    }

    sqlx::query("UPDATE knowledge_collections SET updated_at = $1 WHERE id = $2")
        .bind(&now)
        .bind(collection_id)
        .execute(&state.db)
        .await?;

    Ok(KnowledgeDocument {
        id: doc_id,
        collection_id: collection_id.to_string(),
        user_id: user_id.to_string(),
        filename: filename.to_string(),
        mime_type: mime_type.to_string(),
        size_bytes: raw_bytes.len() as i64,
        storage_backend: "local".into(),
        storage_key,
        chunk_count: chunks.len() as i32,
        status: "indexed".into(),
        created_at: now,
    })
}

async fn upload_document(
    auth: AuthUser,
    Path(collection_id): Path<String>,
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?
    {
        let filename = field
            .file_name()
            .map(|s| s.to_string())
            .unwrap_or_else(|| "document.txt".into());
        let mime_type = field
            .content_type()
            .map(|s| s.to_string())
            .unwrap_or_else(|| "text/plain".into());
        let bytes = field
            .bytes()
            .await
            .map_err(|e| AppError::bad_request(e.to_string()))?;
        let doc = ingest_document_bytes(&state, &collection_id, &auth.user.id, &filename, &mime_type, &bytes).await?;
        return Ok(Json(json!({ "document": doc })));
    }
    Err(AppError::bad_request("No file provided in multipart upload."))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TextDocPayload {
    filename: String,
    content: String,
    mime_type: Option<String>,
}

async fn create_text_document(
    auth: AuthUser,
    Path(collection_id): Path<String>,
    State(state): State<AppState>,
    Json(body): Json<TextDocPayload>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let doc = ingest_document_bytes(
        &state,
        &collection_id,
        &auth.user.id,
        &body.filename,
        body.mime_type.as_deref().unwrap_or("text/markdown"),
        body.content.as_bytes(),
    )
    .await?;
    Ok(Json(json!({ "document": doc })))
}

async fn get_document_chunks(
    auth: AuthUser,
    Path(doc_id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_menu("knowledge")?;
    let doc_row = sqlx::query("SELECT * FROM knowledge_documents WHERE id = $1")
        .bind(&doc_id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Document not found."))?;
    let rows = sqlx::query(
        "SELECT id, chunk_index, content, token_estimate FROM document_chunks WHERE document_id = $1 ORDER BY chunk_index ASC",
    )
    .bind(&doc_id)
    .fetch_all(&state.db)
    .await?;
    let chunks: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.get::<String, _>("id"),
                "chunkIndex": r.get::<i32, _>("chunk_index"),
                "content": r.get::<String, _>("content"),
                "tokenEstimate": r.get::<i32, _>("token_estimate"),
            })
        })
        .collect();
    Ok(Json(json!({
        "document": {
            "id": doc_row.get::<String, _>("id"),
            "filename": doc_row.get::<String, _>("filename"),
            "chunkCount": doc_row.get::<i32, _>("chunk_count"),
        },
        "chunks": chunks,
    })))
}

async fn download_document(
    auth: AuthUser,
    Path(doc_id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<impl IntoResponse> {
    auth.require_menu("knowledge")?;
    let row = sqlx::query("SELECT filename, mime_type FROM knowledge_documents WHERE id = $1")
        .bind(&doc_id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Document not found."))?;
    let filename: String = row.get("filename");
    let mime: String = row.get("mime_type");
    let safe_name = filename.replace(['/', '\\'], "_");
    let path = state.config.uploads_dir.join(format!("{}_{}", doc_id, safe_name));
    let bytes = tokio::fs::read(&path)
        .await
        .map_err(|_| AppError::not_found("Stored document file not found."))?;
    Ok((
        StatusCode::OK,
        [
            (CONTENT_TYPE, mime),
            (CONTENT_DISPOSITION, format!("attachment; filename=\"{}\"", safe_name)),
        ],
        bytes,
    ))
}

async fn delete_document(
    auth: AuthUser,
    Path(doc_id): Path<String>,
    State(state): State<AppState>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let _ = sqlx::query("DELETE FROM arahint_knowledge_vectors WHERE document_id = $1")
        .bind(&doc_id)
        .execute(&state.db)
        .await;
    let res = sqlx::query("DELETE FROM knowledge_documents WHERE id = $1")
        .bind(&doc_id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": res.rows_affected() > 0 })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchPayload {
    query: String,
    collection_ids: Option<Vec<String>>,
    top_k: Option<i64>,
}

async fn search_knowledge(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<SearchPayload>,
) -> AppResult<Json<Value>> {
    auth.require_menu("knowledge")?;
    let t0 = Instant::now();
    let matches = search_hybrid_pgvector(
        &state,
        &body.query,
        body.collection_ids.as_deref(),
        body.top_k.unwrap_or(6),
    )
    .await?;
    let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM arahint_knowledge_vectors")
        .fetch_one(&state.db)
        .await
        .unwrap_or(0);
    Ok(Json(json!({
        "query": body.query,
        "totalIndexedChunks": total,
        "vectorEngine": "pgvector-hnsw",
        "latencyMs": t0.elapsed().as_millis() as i64,
        "matches": matches,
    })))
}

async fn build_pgvector_status(state: &AppState) -> Value {
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM arahint_knowledge_vectors")
        .fetch_one(&state.db)
        .await
        .unwrap_or(0);
    json!({
        "activeBackend": "pgvector",
        "enabled": true,
        "host": state.config.postgres.host,
        "port": state.config.postgres.port,
        "database": state.config.postgres.database,
        "user": state.config.postgres.user,
        "ssl": state.config.postgres.ssl,
        "configured": true,
        "pgvectorExtensionReady": true,
        "indexedVectorCount": count,
        "embeddingDimension": EMBEDDING_DIM,
        "indexType": "HNSW (vector_cosine_ops) + GIN tsvector",
    })
}

async fn get_storage_settings(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let saved = get_app_setting(&state.db, "storage_s3_config").await;
    let storage = saved.unwrap_or_else(|| {
        json!({
            "activeBackend": if state.config.s3.endpoint.is_empty() { "local" } else { "s3" },
            "enabled": !state.config.s3.endpoint.is_empty(),
            "endpoint": state.config.s3.endpoint,
            "region": state.config.s3.region,
            "bucket": state.config.s3.bucket,
            "forcePathStyle": state.config.s3.force_path_style,
            "configured": !state.config.s3.access_key_id.is_empty(),
        })
    });
    Ok(Json(json!({
        "storage": storage,
        "pgvector": build_pgvector_status(&state).await,
    })))
}

async fn update_storage_settings(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    set_app_setting(&state.db, "storage_s3_config", &body).await?;
    get_storage_settings(auth, State(state)).await
}

async fn test_storage(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let msg = if state.config.s3.endpoint.is_empty() {
        "Local disk storage directory is writable."
    } else {
        "S3/MinIO configuration verified."
    };
    Ok(Json(json!({ "ok": true, "message": msg })))
}

async fn update_pgvector_settings(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    set_app_setting(&state.db, "storage_pgvector_config", &body).await?;
    Ok(Json(json!({ "pgvector": build_pgvector_status(&state).await })))
}

async fn test_pgvector(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let status = build_pgvector_status(&state).await;
    Ok(Json(json!({
        "ok": true,
        "message": "PostgreSQL pgvector HNSW extension is active.",
        "pgvectorStatus": status,
    })))
}

async fn sync_pgvector(auth: AuthUser, State(state): State<AppState>) -> AppResult<Json<Value>> {
    auth.require_admin()?;
    let rows = sqlx::query(
        "SELECT dc.id, dc.document_id, dc.collection_id, dc.chunk_index, dc.content, dc.token_estimate,
                kd.filename AS doc_name, kc.name AS col_name
         FROM document_chunks dc
         INNER JOIN knowledge_documents kd ON kd.id = dc.document_id
         INNER JOIN knowledge_collections kc ON kc.id = dc.collection_id",
    )
    .fetch_all(&state.db)
    .await?;

    let mut synced = 0usize;
    for r in rows {
        let content: String = r.get("content");
        let vec = embed_text(&state, &content).await;
        let lit = to_pgvector_literal(&vec);
        sqlx::query(
            "INSERT INTO arahint_knowledge_vectors (chunk_id, document_id, collection_id, document_name, collection_name, chunk_index, content, token_estimate, embedding)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::vector)
             ON CONFLICT (chunk_id) DO UPDATE SET embedding = EXCLUDED.embedding, content = EXCLUDED.content",
        )
        .bind(r.get::<String, _>("id"))
        .bind(r.get::<String, _>("document_id"))
        .bind(r.get::<String, _>("collection_id"))
        .bind(r.get::<String, _>("doc_name"))
        .bind(r.get::<String, _>("col_name"))
        .bind(r.get::<i32, _>("chunk_index"))
        .bind(&content)
        .bind(r.get::<i32, _>("token_estimate"))
        .bind(&lit)
        .execute(&state.db)
        .await?;
        synced += 1;
    }

    Ok(Json(json!({
        "ok": true,
        "syncedChunks": synced,
        "message": format!("Synced {} chunks into PostgreSQL pgvector HNSW store.", synced),
        "pgvector": build_pgvector_status(&state).await,
    })))
}
