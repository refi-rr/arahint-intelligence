use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{PgPool, Row};

use crate::db::get_app_setting;

pub const KILL_SWITCH_KEY: &str = "governance_kill_switch";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KillSwitchState {
    pub enabled: bool,
    pub reason: String,
    pub allow_admins: bool,
    pub updated_at: Option<String>,
    pub updated_by: Option<String>,
}

impl Default for KillSwitchState {
    fn default() -> Self {
        Self {
            enabled: false,
            reason: String::new(),
            allow_admins: true,
            updated_at: None,
            updated_by: None,
        }
    }
}

pub async fn get_kill_switch(pool: &PgPool) -> KillSwitchState {
    get_app_setting(pool, KILL_SWITCH_KEY)
        .await
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default()
}

pub struct PiiResult {
    pub masked_text: String,
    pub redaction_count: usize,
    pub matches: Vec<Value>,
}

pub struct GuardrailResult {
    pub allowed: bool,
    pub action: String,
    pub block_message: Option<String>,
    pub sanitized_text: String,
    pub hits: Vec<Value>,
}

fn builtin_pii_regex(rule_type: &str) -> Option<&'static str> {
    match rule_type {
        "email" => Some(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}"),
        "nik_id" => Some(r"\b\d{16}\b"),
        "phone" => Some(r"(?:\+62|62|0)8[1-9][0-9]{7,10}\b"),
        "credit_card" => Some(r"\b(?:\d[ -]*?){13,16}\b"),
        "api_key" => Some(r"\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|odk_[A-Za-z0-9_-]{16,})\b"),
        _ => None,
    }
}

pub async fn apply_pii_masking(pool: &PgPool, text: &str, direction: &str) -> PiiResult {
    let rows = sqlx::query(
        "SELECT name, rule_type, pattern, replacement, direction FROM pii_rules WHERE enabled = TRUE",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let mut current = text.to_string();
    let mut total_count = 0usize;
    let mut matches = Vec::new();

    for r in rows {
        let dir: String = r.get("direction");
        if dir != "both" && dir != direction {
            continue;
        }
        let name: String = r.get("name");
        let rtype: String = r.get("rule_type");
        let pattern: String = r.get("pattern");
        let repl: String = r.get("replacement");

        let rx_str = if let Some(b) = builtin_pii_regex(&rtype) {
            b.to_string()
        } else if rtype == "custom_keyword" {
            format!("(?i){}", regex::escape(&pattern))
        } else {
            pattern
        };

        if rx_str.trim().is_empty() {
            continue;
        }
        if let Ok(re) = Regex::new(&rx_str) {
            let cnt = re.find_iter(&current).count();
            if cnt > 0 {
                current = re.replace_all(&current, repl.as_str()).to_string();
                total_count += cnt;
                matches.push(json!({ "ruleName": name, "count": cnt }));
            }
        }
    }

    PiiResult {
        masked_text: current,
        redaction_count: total_count,
        matches,
    }
}

pub async fn evaluate_guardrails(pool: &PgPool, text: &str, direction: &str) -> GuardrailResult {
    let rows = sqlx::query(
        "SELECT name, rule_type, pattern, direction, action, block_message FROM guardrail_rules WHERE enabled = TRUE",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let mut sanitized = text.to_string();
    let mut allowed = true;
    let mut top_action = "allow".to_string();
    let mut block_message = None;
    let mut hits = Vec::new();

    for r in rows {
        let dir: String = r.get("direction");
        if dir != "both" && dir != direction {
            continue;
        }
        let name: String = r.get("name");
        let rtype: String = r.get("rule_type");
        let pattern: String = r.get("pattern");
        let action: String = r.get("action");
        let msg: String = r.get("block_message");

        if pattern.trim().is_empty() {
            continue;
        }
        let rx_str = if rtype == "keyword" {
            format!("(?i){}", regex::escape(&pattern))
        } else {
            pattern
        };

        if let Ok(re) = Regex::new(&rx_str) {
            if let Some(m) = re.find(&sanitized) {
                hits.push(json!({
                    "ruleName": name,
                    "action": action,
                    "matchedSnippet": m.as_str(),
                }));
                if action == "block" {
                    allowed = false;
                    top_action = "block".into();
                    block_message = Some(if msg.trim().is_empty() {
                        format!("Blocked by guardrail rule: {}", name)
                    } else {
                        msg
                    });
                } else if action == "redact" {
                    sanitized = re.replace_all(&sanitized, "[REDACTED]").to_string();
                    if top_action != "block" {
                        top_action = "redact".into();
                    }
                } else if top_action == "allow" {
                    top_action = "warn".into();
                }
            }
        }
    }

    GuardrailResult {
        allowed,
        action: top_action,
        block_message,
        sanitized_text: sanitized,
        hits,
    }
}
