use std::path::{Path, PathBuf};

use regex::Regex;
use url::Url;

use crate::error::{AppError, AppResult};

const ALLOWED_LEADING: &[&str] = &["SELECT", "WITH", "EXPLAIN", "SHOW", "DESCRIBE", "DESC"];

const FORBIDDEN_WRITE_KEYWORDS: &[&str] = &[
    "INSERT", "UPDATE", "DELETE", "DROP", "ALTER", "TRUNCATE", "CREATE", "REPLACE", "MERGE",
    "UPSERT", "GRANT", "REVOKE", "COMMIT", "ROLLBACK", "SAVEPOINT", "VACUUM", "ATTACH", "DETACH",
    "COPY", "CALL", "EXEC", "EXECUTE", "LOAD", "OUTFILE", "DUMPFILE", "LOCK", "UNLOCK", "REINDEX",
    "SET", "PREPARE", "DEALLOCATE", "DO", "HANDLER", "RENAME", "COMMENT", "ANALYZE", "IMPORT",
];

/// Strips SQL comments (`--`, `#`, `/* ... */`) and quoted string literals for safe static inspection.
pub fn strip_sql_comments_and_literals(sql: &str) -> String {
    let bytes = sql.as_bytes();
    let mut out = String::with_capacity(sql.len());
    let mut i = 0usize;
    let mut in_single = false;
    let mut in_double = false;

    while i < bytes.len() {
        let ch = bytes[i] as char;
        let next = bytes.get(i + 1).map(|b| *b as char);

        if !in_single && !in_double {
            if ch == '-' && next == Some('-') {
                while i < bytes.len() && bytes[i] != b'\n' {
                    i += 1;
                }
                out.push(' ');
                continue;
            }
            if ch == '#' {
                while i < bytes.len() && bytes[i] != b'\n' {
                    i += 1;
                }
                out.push(' ');
                continue;
            }
            if ch == '/' && next == Some('*') {
                i += 2;
                while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                    i += 1;
                }
                i = (i + 2).min(bytes.len());
                out.push(' ');
                continue;
            }
            if ch == '\'' {
                in_single = true;
                out.push_str(" '' ");
                i += 1;
                continue;
            }
            if ch == '"' {
                in_double = true;
                out.push_str(" \"\" ");
                i += 1;
                continue;
            }
            out.push(ch);
            i += 1;
        } else if in_single {
            if ch == '\'' && next == Some('\'') {
                i += 2;
                continue;
            }
            if ch == '\\' && next.is_some() {
                i += 2;
                continue;
            }
            if ch == '\'' {
                in_single = false;
            }
            i += 1;
        } else {
            if ch == '"' && next == Some('"') {
                i += 2;
                continue;
            }
            if ch == '"' {
                in_double = false;
            }
            i += 1;
        }
    }
    out
}

/// Validates a SQL query is strictly Read-Only and enforces a safe LIMIT cap.
pub fn validate_read_only_sql(raw_sql: &str, max_rows: usize) -> AppResult<String> {
    let trimmed = raw_sql.trim();
    if trimmed.is_empty() {
        return Err(AppError::bad_request("SQL query cannot be empty."));
    }
    if trimmed.len() > 10_000 {
        return Err(AppError::bad_request("SQL query exceeds 10,000 characters."));
    }

    let stripped = strip_sql_comments_and_literals(trimmed);
    let without_trailing_semi = stripped.trim().trim_end_matches(';').trim();
    if without_trailing_semi.contains(';') {
        return Err(AppError::forbidden(
            "Multiple SQL statements are prohibited in read-only mode.",
        ));
    }

    let tokens: Vec<String> = without_trailing_semi
        .to_uppercase()
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect();

    let Some(first) = tokens.first().map(|s| s.as_str()) else {
        return Err(AppError::bad_request("No executable SQL tokens found."));
    };

    if !ALLOWED_LEADING.contains(&first) {
        return Err(AppError::forbidden(format!(
            "Write/DDL operation blocked: '{}' is not permitted in read-only mode.",
            first
        )));
    }

    for tok in &tokens {
        if FORBIDDEN_WRITE_KEYWORDS.contains(&tok.as_str()) {
            return Err(AppError::forbidden(format!(
                "Write/DDL keyword '{}' is prohibited in read-only mode.",
                tok
            )));
        }
    }

    let re_into = Regex::new(r"(?i)\bINTO\b").unwrap();
    if re_into.is_match(without_trailing_semi) {
        return Err(AppError::forbidden("SELECT INTO is blocked in read-only mode."));
    }

    let re_lock = Regex::new(r"(?i)\bFOR\s+(?:UPDATE|NO\s+KEY\s+UPDATE|SHARE)\b").unwrap();
    if re_lock.is_match(without_trailing_semi) {
        return Err(AppError::forbidden("Row locking clauses (FOR UPDATE/SHARE) are blocked."));
    }

    let clean = trimmed.trim_end_matches(';').trim();
    let re_limit = Regex::new(r"(?i)\bLIMIT\s+\d+").unwrap();
    let capped = max_rows.clamp(1, 500);
    if (first == "SELECT" || first == "WITH") && !re_limit.is_match(without_trailing_semi) {
        Ok(format!("{} LIMIT {}", clean, capped))
    } else {
        Ok(clean.to_string())
    }
}

/// Confines external SQLite paths to allowed directories and prevents path traversal.
pub fn resolve_safe_sqlite_path(raw_path: &str, allowed_dirs: &[PathBuf]) -> AppResult<PathBuf> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(AppError::bad_request("Invalid SQLite file path."));
    }
    let lower = trimmed.to_lowercase();
    if !(lower.ends_with(".sqlite") || lower.ends_with(".sqlite3") || lower.ends_with(".db")) {
        return Err(AppError::bad_request(
            "SQLite connector file must end with .sqlite, .sqlite3, or .db.",
        ));
    }
    let base = allowed_dirs
        .first()
        .cloned()
        .unwrap_or_else(|| PathBuf::from("/app/data"));
    let candidate = if Path::new(trimmed).is_absolute() {
        PathBuf::from(trimmed)
    } else {
        base.join(trimmed)
    };
    let canonical = std::fs::canonicalize(&candidate)
        .map_err(|_| AppError::not_found("SQLite file does not exist or cannot be accessed."))?;

    if canonical
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.eq_ignore_ascii_case("opendeck.db"))
        .unwrap_or(false)
    {
        return Err(AppError::forbidden(
            "Access to the internal application database is forbidden.",
        ));
    }

    let allowed = allowed_dirs.iter().any(|dir| {
        std::fs::canonicalize(dir)
            .map(|cdir| canonical.starts_with(&cdir))
            .unwrap_or(false)
    });
    if !allowed {
        return Err(AppError::forbidden(
            "SQLite path must reside inside an allowed data directory.",
        ));
    }
    Ok(canonical)
}

/// Validates outbound HTTP/HTTPS URLs to prevent SSRF to cloud metadata endpoints.
pub fn validate_outbound_url(raw_url: &str) -> AppResult<Url> {
    let parsed = Url::parse(raw_url.trim())
        .map_err(|_| AppError::bad_request("Invalid URL format."))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::forbidden("Only http:// and https:// schemes are permitted."));
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| AppError::bad_request("URL must include a hostname."))?
        .to_lowercase();

    if host == "169.254.169.254"
        || host == "metadata.google.internal"
        || host == "metadata.goog"
        || host.ends_with(".internal.metadata")
    {
        return Err(AppError::forbidden(
            "Requests to cloud metadata endpoints are strictly blocked.",
        ));
    }
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_safe_select_and_adds_limit() {
        let res = validate_read_only_sql("SELECT id, name FROM sales_orders", 100).unwrap();
        assert_eq!(res, "SELECT id, name FROM sales_orders LIMIT 100");
    }

    #[test]
    fn blocks_writes_and_comment_smuggling() {
        assert!(validate_read_only_sql("DELETE FROM users", 100).is_err());
        assert!(validate_read_only_sql("SELECT 1; DROP TABLE users", 100).is_err());
        assert!(validate_read_only_sql("WITH x AS (UPDATE t SET a=1 RETURNING *) SELECT * FROM x", 100).is_err());
        assert!(validate_read_only_sql("SELECT * FROM t FOR UPDATE", 100).is_err());
    }

    #[test]
    fn blocks_metadata_ssrf() {
        assert!(validate_outbound_url("http://169.254.169.254/latest/meta-data/").is_err());
        assert!(validate_outbound_url("file:///etc/passwd").is_err());
        assert!(validate_outbound_url("https://api.example.com/v1/health").is_ok());
    }
}
