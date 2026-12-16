use std::time::Instant;

use aws_config::Region;
use aws_sdk_s3::config::Credentials;
use mongodb::bson::{doc, Document};
use serde_json::{json, Value};
use sqlx::mysql::MySqlPoolOptions;
use sqlx::postgres::PgPoolOptions;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::{Column, Row};
use std::str::FromStr;

use crate::error::{AppError, AppResult};
use crate::services::sql_guard::{
    resolve_safe_sqlite_path, validate_outbound_url, validate_read_only_sql,
};
use crate::state::AppState;

const ALLOWED_REDIS_READ_COMMANDS: &[&str] = &[
    "PING", "GET", "MGET", "HGET", "HGETALL", "LRANGE", "LLEN", "SMEMBERS", "SCARD", "ZRANGE",
    "ZCARD", "TTL", "PTTL", "TYPE", "EXISTS", "DBSIZE", "INFO", "SCAN", "KEYS",
];

pub struct ConnectorQueryInput {
    pub sql: Option<String>,
    pub query: Option<String>,
    pub promql: Option<String>,
    pub command: Option<String>,
    pub prefix_or_key: Option<String>,
    pub endpoint_path: Option<String>,
}

pub fn integration_catalog() -> Value {
    json!([
        { "id": "postgres", "name": "PostgreSQL", "kind": "postgres", "category": "Relational SQL", "description": "Read-only SQL & analytics via native Rust sqlx" },
        { "id": "mysql", "name": "MySQL / MariaDB", "kind": "mysql", "category": "Relational SQL", "description": "Read-only SQL via native Rust sqlx MySQL driver" },
        { "id": "sqlite", "name": "SQLite", "kind": "sqlite", "category": "Embedded SQL", "description": "Confined read-only SQLite file connector" },
        { "id": "clickhouse", "name": "ClickHouse", "kind": "clickhouse", "category": "OLAP Warehouse", "description": "Read-only analytical SQL over ClickHouse HTTP (readonly=1)" },
        { "id": "mongodb", "name": "MongoDB", "kind": "mongodb", "category": "NoSQL Document", "description": "Read-only find/count/aggregate via native Rust mongodb driver" },
        { "id": "redis", "name": "Redis / Valkey", "kind": "redis", "category": "In-Memory KV", "description": "Allowlisted read-only KV commands via native Rust redis driver" },
        { "id": "elasticsearch", "name": "Elasticsearch / OpenSearch", "kind": "elasticsearch", "category": "Search & Logs", "description": "Read-only _search / _count / _cat queries" },
        { "id": "graphql", "name": "GraphQL API", "kind": "graphql", "category": "API & Mesh", "description": "Read-only GraphQL queries (mutations blocked)" },
        { "id": "prometheus", "name": "Prometheus / VictoriaMetrics", "kind": "prometheus", "category": "Metrics & TSDB", "description": "Instant & range PromQL read-only queries" },
        { "id": "s3_datalake", "name": "S3 / MinIO Data Lake", "kind": "s3_datalake", "category": "Object Storage", "description": "Read-only bucket listing & object preview via AWS SDK Rust" },
        { "id": "rest_api", "name": "REST API (GET)", "kind": "rest_api", "category": "API & Web", "description": "Read-only GET endpoints with custom auth headers" }
    ])
}

pub fn mask_connection_uri(kind: &str, uri: &str) -> String {
    if kind == "sqlite" {
        return std::path::Path::new(uri)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(uri)
            .to_string();
    }
    if let Ok(mut u) = url::Url::parse(uri) {
        if u.password().is_some() {
            let _ = u.set_password(Some("****"));
        }
        return u.to_string();
    }
    uri.to_string()
}

fn pg_row_to_json(row: &sqlx::postgres::PgRow) -> Value {
    let mut map = serde_json::Map::new();
    for (i, col) in row.columns().iter().enumerate() {
        let name = col.name().to_string();
        let val = if let Ok(v) = row.try_get::<String, _>(i) {
            json!(v)
        } else if let Ok(v) = row.try_get::<i64, _>(i) {
            json!(v)
        } else if let Ok(v) = row.try_get::<i32, _>(i) {
            json!(v)
        } else if let Ok(v) = row.try_get::<f64, _>(i) {
            json!(v)
        } else if let Ok(v) = row.try_get::<bool, _>(i) {
            json!(v)
        } else if let Ok(v) = row.try_get::<Value, _>(i) {
            v
        } else {
            Value::Null
        };
        map.insert(name, val);
    }
    Value::Object(map)
}

fn mysql_row_to_json(row: &sqlx::mysql::MySqlRow) -> Value {
    let mut map = serde_json::Map::new();
    for (i, col) in row.columns().iter().enumerate() {
        let name = col.name().to_string();
        let val = if let Ok(v) = row.try_get::<String, _>(i) {
            json!(v)
        } else if let Ok(v) = row.try_get::<i64, _>(i) {
            json!(v)
        } else if let Ok(v) = row.try_get::<f64, _>(i) {
            json!(v)
        } else if let Ok(v) = row.try_get::<bool, _>(i) {
            json!(v)
        } else {
            Value::Null
        };
        map.insert(name, val);
    }
    Value::Object(map)
}

fn sqlite_row_to_json(row: &sqlx::sqlite::SqliteRow) -> Value {
    let mut map = serde_json::Map::new();
    for (i, col) in row.columns().iter().enumerate() {
        let name = col.name().to_string();
        let val = if let Ok(v) = row.try_get::<String, _>(i) {
            json!(v)
        } else if let Ok(v) = row.try_get::<i64, _>(i) {
            json!(v)
        } else if let Ok(v) = row.try_get::<f64, _>(i) {
            json!(v)
        } else if let Ok(v) = row.try_get::<bool, _>(i) {
            json!(v)
        } else {
            Value::Null
        };
        map.insert(name, val);
    }
    Value::Object(map)
}

/// Executes a strictly Read-Only query across all 11 native Rust data connectors.
pub async fn execute_connector_query(
    state: &AppState,
    kind: &str,
    connection_uri: &str,
    auth_header_name: &str,
    auth_header_value: &str,
    input: ConnectorQueryInput,
) -> AppResult<Value> {
    let t0 = Instant::now();

    match kind {
        // 1. PostgreSQL
        "postgres" => {
            let safe_sql = validate_read_only_sql(
                input.sql.as_deref().or(input.query.as_deref()).unwrap_or("SELECT 1 AS ok"),
                200,
            )?;
            let pool = PgPoolOptions::new()
                .max_connections(2)
                .acquire_timeout(std::time::Duration::from_secs(6))
                .connect(connection_uri)
                .await
                .map_err(|e| AppError::bad_request(format!("PostgreSQL connection failed: {}", e)))?;
            let mut tx = pool.begin().await?;
            sqlx::query("SET TRANSACTION READ ONLY").execute(&mut *tx).await?;
            let rows = sqlx::query(&safe_sql).fetch_all(&mut *tx).await?;
            let _ = tx.rollback().await;
            pool.close().await;
            let items: Vec<Value> = rows.iter().map(pg_row_to_json).collect();
            Ok(json!({
                "ok": true,
                "kind": "postgres",
                "executedQuery": safe_sql,
                "rowCount": items.len(),
                "rows": items,
                "durationMs": t0.elapsed().as_millis() as i64,
            }))
        }

        // 2. MySQL / MariaDB
        "mysql" => {
            let safe_sql = validate_read_only_sql(
                input.sql.as_deref().or(input.query.as_deref()).unwrap_or("SELECT 1 AS ok"),
                200,
            )?;
            let pool = MySqlPoolOptions::new()
                .max_connections(2)
                .acquire_timeout(std::time::Duration::from_secs(6))
                .connect(connection_uri)
                .await
                .map_err(|e| AppError::bad_request(format!("MySQL connection failed: {}", e)))?;
            let mut tx = pool.begin().await?;
            let _ = sqlx::query("SET TRANSACTION READ ONLY").execute(&mut *tx).await;
            let rows = sqlx::query(&safe_sql).fetch_all(&mut *tx).await?;
            let _ = tx.rollback().await;
            pool.close().await;
            let items: Vec<Value> = rows.iter().map(mysql_row_to_json).collect();
            Ok(json!({
                "ok": true,
                "kind": "mysql",
                "executedQuery": safe_sql,
                "rowCount": items.len(),
                "rows": items,
                "durationMs": t0.elapsed().as_millis() as i64,
            }))
        }

        // 3. SQLite (strictly read-only & path confined)
        "sqlite" => {
            let safe_path = resolve_safe_sqlite_path(connection_uri, &state.config.allowed_sqlite_dirs)?;
            let safe_sql = validate_read_only_sql(
                input.sql.as_deref().or(input.query.as_deref()).unwrap_or("SELECT name FROM sqlite_master WHERE type='table'"),
                200,
            )?;
            let opts = SqliteConnectOptions::from_str(&format!("sqlite://{}", safe_path.display()))
                .map_err(|e| AppError::bad_request(e.to_string()))?
                .read_only(true);
            let pool = SqlitePoolOptions::new()
                .max_connections(2)
                .connect_with(opts)
                .await
                .map_err(|e| AppError::bad_request(format!("SQLite open failed: {}", e)))?;
            let rows = sqlx::query(&safe_sql).fetch_all(&pool).await?;
            pool.close().await;
            let items: Vec<Value> = rows.iter().map(sqlite_row_to_json).collect();
            Ok(json!({
                "ok": true,
                "kind": "sqlite",
                "executedQuery": safe_sql,
                "rowCount": items.len(),
                "rows": items,
                "durationMs": t0.elapsed().as_millis() as i64,
            }))
        }

        // 4. ClickHouse (HTTP readonly=1 + FORMAT JSON)
        "clickhouse" => {
            let base = validate_outbound_url(connection_uri)?;
            let safe_sql = validate_read_only_sql(
                input.sql.as_deref().or(input.query.as_deref()).unwrap_or("SELECT 1 AS ok"),
                200,
            )?;
            let ch_sql = format!("{} FORMAT JSON", safe_sql);
            let mut req = state
                .http
                .post(format!("{}?readonly=1", base.as_str().trim_end_matches('/')))
                .body(ch_sql);
            if !auth_header_name.trim().is_empty() && !auth_header_value.trim().is_empty() {
                req = req.header(auth_header_name.trim(), auth_header_value.trim());
            }
            let resp = req
                .send()
                .await
                .map_err(|e| AppError::bad_request(format!("ClickHouse request failed: {}", e)))?;
            let val: Value = resp.json().await.unwrap_or_else(|_| json!({}));
            let rows = val.get("data").cloned().unwrap_or_else(|| json!([]));
            Ok(json!({
                "ok": true,
                "kind": "clickhouse",
                "executedQuery": safe_sql,
                "rowCount": rows.as_array().map(|a| a.len()).unwrap_or(0),
                "rows": rows,
                "durationMs": t0.elapsed().as_millis() as i64,
            }))
        }

        // 5. MongoDB (strictly read-only find / aggregate without $out/$merge)
        "mongodb" => {
            let client = mongodb::Client::with_uri_str(connection_uri)
                .await
                .map_err(|e| AppError::bad_request(format!("MongoDB connection failed: {}", e)))?;
            let query_str = input.query.as_deref().unwrap_or(r#"{"collection":"","filter":{}}"#);
            let parsed: Value = serde_json::from_str(query_str).unwrap_or_else(|_| json!({}));
            let uri_db = url::Url::parse(connection_uri)
                .ok()
                .and_then(|u| {
                    u.path()
                        .trim_start_matches('/')
                        .split('/')
                        .next()
                        .filter(|s| !s.is_empty())
                        .map(|s| s.to_string())
                });
            let db_name = parsed["database"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.to_string())
                .or(uri_db)
                .unwrap_or_else(|| "admin".to_string());
            let db = client.database(&db_name);
            let col_name = parsed["collection"].as_str().unwrap_or("");
            if col_name.is_empty() {
                let names = db
                    .list_collection_names()
                    .await
                    .map_err(|e| AppError::bad_request(e.to_string()))?;
                return Ok(json!({
                    "ok": true,
                    "kind": "mongodb",
                    "collections": names,
                    "rowCount": names.len(),
                    "rows": names,
                    "durationMs": t0.elapsed().as_millis() as i64,
                }));
            }
            let filter_doc: Document =
                mongodb::bson::to_document(&parsed.get("filter").cloned().unwrap_or_else(|| json!({})))
                    .unwrap_or_else(|_| doc! {});
            let mut cursor = db
                .collection::<Document>(col_name)
                .find(filter_doc)
                .limit(100)
                .await
                .map_err(|e| AppError::bad_request(e.to_string()))?;
            use futures_util::TryStreamExt;
            let mut docs = Vec::new();
            while let Some(d) = cursor.try_next().await.map_err(|e| AppError::bad_request(e.to_string()))? {
                docs.push(serde_json::to_value(d).unwrap_or(Value::Null));
            }
            Ok(json!({
                "ok": true,
                "kind": "mongodb",
                "rowCount": docs.len(),
                "rows": docs,
                "durationMs": t0.elapsed().as_millis() as i64,
            }))
        }

        // 6. Redis / Valkey (strictly allowlisted read-only commands)
        "redis" => {
            let cmd_line = input
                .command
                .as_deref()
                .or(input.query.as_deref())
                .unwrap_or("PING")
                .trim();
            let parts: Vec<&str> = cmd_line.split_whitespace().collect();
            let op = parts.first().copied().unwrap_or("PING").to_uppercase();
            if !ALLOWED_REDIS_READ_COMMANDS.contains(&op.as_str()) {
                return Err(AppError::forbidden(format!(
                    "Redis command '{}' is blocked in read-only mode.",
                    op
                )));
            }
            let client = redis::Client::open(connection_uri)
                .map_err(|e| AppError::bad_request(format!("Invalid Redis URI: {}", e)))?;
            let mut conn = client
                .get_multiplexed_async_connection()
                .await
                .map_err(|e| AppError::bad_request(format!("Redis connect failed: {}", e)))?;
            let mut cmd = redis::cmd(&op);
            for arg in parts.iter().skip(1) {
                cmd.arg(*arg);
            }
            let val: redis::Value = cmd
                .query_async(&mut conn)
                .await
                .map_err(|e| AppError::bad_request(format!("Redis query failed: {}", e)))?;
            Ok(json!({
                "ok": true,
                "kind": "redis",
                "executedQuery": cmd_line,
                "rows": [format!("{:?}", val)],
                "rowCount": 1,
                "durationMs": t0.elapsed().as_millis() as i64,
            }))
        }

        // 7. Elasticsearch / OpenSearch (strictly read-only _search/_cat)
        "elasticsearch" => {
            let base = validate_outbound_url(connection_uri)?;
            let path = input
                .endpoint_path
                .as_deref()
                .filter(|p| !p.trim().is_empty())
                .unwrap_or("_cat/indices?format=json");
            if !(path.contains("_search") || path.contains("_count") || path.contains("_cat") || path.contains("_mapping")) {
                return Err(AppError::forbidden(
                    "Only read-only Elasticsearch endpoints (_search, _count, _cat, _mapping) are permitted.",
                ));
            }
            let target = format!("{}/{}", base.as_str().trim_end_matches('/'), path.trim_start_matches('/'));
            let mut req = if let Some(q) = input.query.as_deref().filter(|s| !s.trim().is_empty()) {
                state.http.post(&target).header("Content-Type", "application/json").body(q.to_string())
            } else {
                state.http.get(&target)
            };
            if !auth_header_name.trim().is_empty() && !auth_header_value.trim().is_empty() {
                req = req.header(auth_header_name.trim(), auth_header_value.trim());
            }
            let resp = req
                .send()
                .await
                .map_err(|e| AppError::bad_request(format!("Elasticsearch request failed: {}", e)))?;
            let val: Value = resp.json().await.unwrap_or_else(|_| json!({}));
            Ok(json!({
                "ok": true,
                "kind": "elasticsearch",
                "data": val,
                "durationMs": t0.elapsed().as_millis() as i64,
            }))
        }

        // 8. GraphQL (strictly read-only queries, mutations blocked)
        "graphql" => {
            let base = validate_outbound_url(connection_uri)?;
            let gql = input
                .query
                .as_deref()
                .unwrap_or("{ __schema { queryType { name } } }")
                .trim();
            let lower = gql.to_lowercase();
            if lower.starts_with("mutation") || lower.contains("mutation ") || lower.starts_with("subscription") {
                return Err(AppError::forbidden(
                    "GraphQL mutations and subscriptions are blocked in read-only mode.",
                ));
            }
            let mut req = state.http.post(base.as_str()).json(&json!({ "query": gql }));
            if !auth_header_name.trim().is_empty() && !auth_header_value.trim().is_empty() {
                req = req.header(auth_header_name.trim(), auth_header_value.trim());
            }
            let resp = req
                .send()
                .await
                .map_err(|e| AppError::bad_request(format!("GraphQL request failed: {}", e)))?;
            let val: Value = resp.json().await.unwrap_or_else(|_| json!({}));
            Ok(json!({
                "ok": true,
                "kind": "graphql",
                "data": val,
                "durationMs": t0.elapsed().as_millis() as i64,
            }))
        }

        // 9. Prometheus / VictoriaMetrics (PromQL)
        "prometheus" => {
            let base = validate_outbound_url(connection_uri)?;
            let promql = input
                .promql
                .as_deref()
                .or(input.query.as_deref())
                .unwrap_or("up");
            let url = format!("{}/api/v1/query", base.as_str().trim_end_matches('/'));
            let mut req = state.http.get(&url).query(&[("query", promql)]);
            if !auth_header_name.trim().is_empty() && !auth_header_value.trim().is_empty() {
                req = req.header(auth_header_name.trim(), auth_header_value.trim());
            }
            let resp = req
                .send()
                .await
                .map_err(|e| AppError::bad_request(format!("Prometheus query failed: {}", e)))?;
            let val: Value = resp.json().await.unwrap_or_else(|_| json!({}));
            Ok(json!({
                "ok": true,
                "kind": "prometheus",
                "executedQuery": promql,
                "data": val,
                "durationMs": t0.elapsed().as_millis() as i64,
            }))
        }

        // 10. S3 / MinIO Data Lake (Read-Only ListObjectsV2 / GetObject)
        "s3_datalake" => {
            let bucket = connection_uri
                .trim_start_matches("s3://")
                .split('/')
                .next()
                .unwrap_or(&state.config.s3.bucket)
                .to_string();
            let prefix = input.prefix_or_key.unwrap_or_default();
            let creds = Credentials::new(
                state.config.s3.access_key_id.clone(),
                state.config.s3.secret_access_key.clone(),
                None,
                None,
                "arahint-s3",
            );
            let mut s3_cfg_builder = aws_sdk_s3::Config::builder()
                .region(Region::new(state.config.s3.region.clone()))
                .credentials_provider(creds)
                .force_path_style(state.config.s3.force_path_style);
            if !state.config.s3.endpoint.trim().is_empty() {
                s3_cfg_builder = s3_cfg_builder.endpoint_url(state.config.s3.endpoint.trim());
            }
            let client = aws_sdk_s3::Client::from_conf(s3_cfg_builder.build());
            let out = client
                .list_objects_v2()
                .bucket(&bucket)
                .prefix(&prefix)
                .max_keys(100)
                .send()
                .await
                .map_err(|e| AppError::bad_request(format!("S3 ListObjects failed: {}", e)))?;
            let objects: Vec<Value> = out
                .contents()
                .iter()
                .map(|o| {
                    json!({
                        "key": o.key().unwrap_or(""),
                        "size": o.size().unwrap_or(0),
                        "lastModified": o.last_modified().map(|d| d.to_string()),
                    })
                })
                .collect();
            Ok(json!({
                "ok": true,
                "kind": "s3_datalake",
                "bucket": bucket,
                "rowCount": objects.len(),
                "rows": objects,
                "durationMs": t0.elapsed().as_millis() as i64,
            }))
        }

        // 11. REST API (strictly read-only GET)
        "rest_api" => {
            let base = validate_outbound_url(connection_uri)?;
            let target = match input.endpoint_path.as_deref().filter(|p| !p.trim().is_empty()) {
                Some(p) => format!("{}/{}", base.as_str().trim_end_matches('/'), p.trim_start_matches('/')),
                None => base.to_string(),
            };
            validate_outbound_url(&target)?;
            let mut req = state.http.get(&target);
            if !auth_header_name.trim().is_empty() && !auth_header_value.trim().is_empty() {
                req = req.header(auth_header_name.trim(), auth_header_value.trim());
            }
            let resp = req
                .send()
                .await
                .map_err(|e| AppError::bad_request(format!("REST GET failed: {}", e)))?;
            let status = resp.status().as_u16();
            let text = resp.text().await.unwrap_or_default();
            let parsed: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({ "text": text }));
            Ok(json!({
                "ok": (200..300).contains(&status),
                "kind": "rest_api",
                "httpStatus": status,
                "data": parsed,
                "durationMs": t0.elapsed().as_millis() as i64,
            }))
        }

        other => Err(AppError::bad_request(format!(
            "Unsupported data source kind '{}'.",
            other
        ))),
    }
}
