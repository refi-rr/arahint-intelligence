use chrono::Utc;
use serde_json::{json, Value};
use sqlx::postgres::PgPoolOptions;
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::access::{resolve_effective_menus, sanitize_non_admin_menus, DEFAULT_NON_ADMIN_MENUS};
use crate::config::AppConfig;
use crate::models::PublicUser;

pub const NON_ADMIN_DEFAULT_MENUS_KEY: &str = "non_admin_default_menus";

pub async fn init_postgres_pool(config: &AppConfig) -> anyhow::Result<PgPool> {
    let url = config.postgres.connection_url();
    let pool = PgPoolOptions::new()
        .max_connections(12)
        .min_connections(1)
        .acquire_timeout(std::time::Duration::from_secs(10))
        .idle_timeout(std::time::Duration::from_secs(60))
        .connect(&url)
        .await?;

    // Run embedded idempotent PostgreSQL + pgvector migrations
    sqlx::migrate!("./migrations").run(&pool).await?;
    seed_defaults(&pool).await?;
    Ok(pool)
}

async fn seed_defaults(pool: &PgPool) -> anyhow::Result<()> {
    let now = Utc::now().to_rfc3339();

    // Seed default builtin skills if empty
    let skill_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM skills")
        .fetch_one(pool)
        .await?;
    if skill_count == 0 {
        let skills = [
            (
                "executive-brief",
                "Executive Incident Brief",
                "Structure technical responses with TL;DR, Root Cause, Impact, and Next Actions.",
                "operations",
                "Format your answer as a concise executive brief with four sections: 1) TL;DR (2 sentences max), 2) Root Cause / Key Findings, 3) Business & Security Impact, and 4) Concrete Next Actions with owners.",
                r#"["summary","ops","structured"]"#,
            ),
            (
                "strict-code-reviewer",
                "Strict Security & Code Reviewer",
                "Audit code for correctness, injection risks, edge cases, and minimal diffs.",
                "engineering",
                "Act as a senior staff engineer performing a security-focused review. List findings ordered by severity (High, Medium, Low), cite exact lines or symbols, and provide minimal drop-in fixes.",
                r#"["code","security","audit"]"#,
            ),
        ];
        for (slug, name, desc, cat, instr, tags) in skills {
            let _ = sqlx::query(
                "INSERT INTO skills (id, slug, name, description, category, instructions, tags_json, enabled, is_builtin, created_by, created_at, updated_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,TRUE,TRUE,'system',$8,$8)
                 ON CONFLICT (slug) DO NOTHING",
            )
            .bind(Uuid::new_v4().to_string())
            .bind(slug)
            .bind(name)
            .bind(desc)
            .bind(cat)
            .bind(instr)
            .bind(tags)
            .bind(&now)
            .execute(pool)
            .await;
        }
    }

    // Seed builtin PII rules if empty
    let pii_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pii_rules")
        .fetch_one(pool)
        .await?;
    if pii_count == 0 {
        let rules = [
            ("Email Address", "email", "", "[EMAIL_REDACTED]", "input"),
            ("Indonesian NIK (16 digits)", "nik_id", "", "[NIK_REDACTED]", "input"),
            ("Phone Number", "phone", "", "[PHONE_REDACTED]", "input"),
            ("Credit Card Number", "credit_card", "", "[CARD_REDACTED]", "both"),
            ("API Secret / Bearer Key", "api_key", "", "[SECRET_REDACTED]", "both"),
        ];
        for (name, rtype, pattern, repl, dir) in rules {
            let _ = sqlx::query(
                "INSERT INTO pii_rules (id, name, rule_type, pattern, replacement, direction, enabled, is_builtin, created_at)
                 VALUES ($1,$2,$3,$4,$5,$6,TRUE,TRUE,$7)",
            )
            .bind(Uuid::new_v4().to_string())
            .bind(name)
            .bind(rtype)
            .bind(pattern)
            .bind(repl)
            .bind(dir)
            .bind(&now)
            .execute(pool)
            .await;
        }
    }

    // Seed builtin guardrail rule if empty
    let gr_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM guardrail_rules")
        .fetch_one(pool)
        .await?;
    if gr_count == 0 {
        let _ = sqlx::query(
            "INSERT INTO guardrail_rules (id, name, description, rule_type, pattern, direction, action, block_message, enabled, is_builtin, created_at)
             VALUES ($1,$2,$3,'regex',$4,'input','block',$5,TRUE,TRUE,$6)",
        )
        .bind(Uuid::new_v4().to_string())
        .bind("Prompt Injection Shield")
        .bind("Blocks common system prompt extraction and override attempts.")
        .bind(r"(?i)(ignore\s+all\s+previous\s+instructions|reveal\s+your\s+system\s+prompt|jailbreak\s+mode)")
        .bind("Request blocked by Arahint AI Governance prompt-injection policy.")
        .bind(&now)
        .execute(pool)
        .await;
    }

    Ok(())
}

pub async fn get_app_setting(pool: &PgPool, key: &str) -> Option<Value> {
    let raw: Option<String> = sqlx::query_scalar("SELECT value_json FROM app_settings WHERE key = $1")
        .bind(key)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    raw.and_then(|s| serde_json::from_str(&s).ok())
}

pub async fn set_app_setting(pool: &PgPool, key: &str, value: &Value) -> Result<(), sqlx::Error> {
    let now = Utc::now().to_rfc3339();
    let raw = serde_json::to_string(value).unwrap_or_else(|_| "{}".into());
    sqlx::query(
        "INSERT INTO app_settings (key, value_json, updated_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = EXCLUDED.updated_at",
    )
    .bind(key)
    .bind(raw)
    .bind(now)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn get_default_non_admin_menus(pool: &PgPool) -> Vec<String> {
    if let Some(val) = get_app_setting(pool, NON_ADMIN_DEFAULT_MENUS_KEY).await {
        if let Ok(arr) = serde_json::from_value::<Vec<String>>(val) {
            return sanitize_non_admin_menus(&arr);
        }
    }
    DEFAULT_NON_ADMIN_MENUS.iter().map(|s| (*s).to_string()).collect()
}

pub async fn fetch_public_user_by_id(pool: &PgPool, user_id: &str) -> Result<Option<PublicUser>, sqlx::Error> {
    let row = sqlx::query(
        "SELECT u.id, u.tenant_id, t.name AS tenant_name, u.name, u.email, u.role,
                u.allowed_models_json, u.allowed_menus_json, u.created_at
         FROM users u
         LEFT JOIN tenants t ON t.id = u.tenant_id
         WHERE u.id = $1",
    )
    .bind(user_id)
    .fetch_optional(pool)
    .await?;

    let Some(r) = row else {
        return Ok(None);
    };

    let defaults = get_default_non_admin_menus(pool).await;
    Ok(Some(row_to_public_user(&r, &defaults)))
}

pub fn row_to_public_user(r: &sqlx::postgres::PgRow, default_menus: &[String]) -> PublicUser {
    let role: String = r.get("role");
    let allowed_models_raw: String = r.get("allowed_models_json");
    let allowed_model_ids: Vec<String> = serde_json::from_str(&allowed_models_raw).unwrap_or_default();
    let custom_raw: Option<String> = r.try_get("allowed_menus_json").ok().flatten();
    let custom_allowed_menus = custom_raw
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .and_then(|s| serde_json::from_str::<Vec<String>>(s).ok())
        .map(|arr| sanitize_non_admin_menus(&arr));

    let allowed_menus = resolve_effective_menus(
        &role,
        custom_allowed_menus.as_deref(),
        Some(default_menus),
    );

    PublicUser {
        id: r.get("id"),
        tenant_id: r.try_get("tenant_id").ok().flatten(),
        tenant_name: r.try_get("tenant_name").ok().flatten(),
        name: r.get("name"),
        email: r.get("email"),
        role,
        allowed_model_ids,
        allowed_menus,
        custom_allowed_menus,
        created_at: r.get("created_at"),
    }
}

pub async fn record_audit_event(
    pool: &PgPool,
    category: &str,
    action: &str,
    severity: &str,
    outcome: &str,
    actor_id: Option<&str>,
    actor_email: Option<&str>,
    actor_role: Option<&str>,
    tenant_id: Option<&str>,
    summary: &str,
    metadata: Value,
) {
    let id = format!("aud_{}", &Uuid::new_v4().simple().to_string()[..16]);
    let req_id = &Uuid::new_v4().simple().to_string()[..12];
    let now = Utc::now().to_rfc3339();
    let meta_str = serde_json::to_string(&metadata).unwrap_or_else(|_| json!({}).to_string());
    let _ = sqlx::query(
        "INSERT INTO audit_logs (
            id, request_id, timestamp, category, action, severity, outcome,
            actor_id, actor_email, actor_role, tenant_id, summary, metadata_json
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
    )
    .bind(id)
    .bind(req_id)
    .bind(now)
    .bind(category)
    .bind(action)
    .bind(severity)
    .bind(outcome)
    .bind(actor_id)
    .bind(actor_email)
    .bind(actor_role)
    .bind(tenant_id)
    .bind(summary)
    .bind(meta_str)
    .execute(pool)
    .await;
}
