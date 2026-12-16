use std::env;
use std::path::PathBuf;

use rand::RngCore;

#[derive(Debug, Clone)]
pub struct S3Config {
    pub endpoint: String,
    pub region: String,
    pub bucket: String,
    pub access_key_id: String,
    pub secret_access_key: String,
    pub force_path_style: bool,
}

#[derive(Debug, Clone)]
pub struct PgConfig {
    pub host: String,
    pub port: u16,
    pub database: String,
    pub user: String,
    pub password: String,
    pub ssl: bool,
}

impl PgConfig {
    pub fn connection_url(&self) -> String {
        if let Ok(url) = env::var("DATABASE_URL") {
            if !url.trim().is_empty() {
                return url.trim().to_string();
            }
        }
        let ssl_mode = if self.ssl { "require" } else { "prefer" };
        format!(
            "postgres://{}:{}@{}:{}/{}?sslmode={}",
            urlencoding_minimal(&self.user),
            urlencoding_minimal(&self.password),
            self.host,
            self.port,
            self.database,
            ssl_mode
        )
    }
}

fn urlencoding_minimal(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub port: u16,
    pub data_dir: PathBuf,
    pub uploads_dir: PathBuf,
    pub auth_secret: String,
    pub bootstrap_passcode: String,
    pub gemini_api_key: String,
    pub app_url: String,
    pub cors_origins: Vec<String>,
    pub prometheus_scrape_token: String,
    pub allowed_sqlite_dirs: Vec<PathBuf>,
    pub postgres: PgConfig,
    pub s3: S3Config,
    pub forge_enabled: bool,
}

impl AppConfig {
    pub fn from_env() -> Self {
        let port = env::var("PORT")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(3000);

        let data_dir = PathBuf::from(env::var("DATA_DIR").unwrap_or_else(|_| "/app/data".into()));
        let uploads_dir = data_dir.join("uploads");

        let auth_secret = match env::var("AUTH_SECRET") {
            Ok(v) if !v.trim().is_empty() => v.trim().to_string(),
            _ => {
                let mut bytes = [0u8; 32];
                rand::thread_rng().fill_bytes(&mut bytes);
                hex::encode(bytes)
            }
        };

        let cors_raw = env::var("CORS_ORIGIN")
            .unwrap_or_else(|_| "http://localhost:8120,http://localhost:3000".into());
        let cors_origins = cors_raw
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();

        let mut allowed_sqlite_dirs = vec![data_dir.clone()];
        if let Ok(extra) = env::var("ALLOWED_SQLITE_DIRS") {
            for dir in extra.split(',') {
                let d = dir.trim();
                if !d.is_empty() {
                    allowed_sqlite_dirs.push(PathBuf::from(d));
                }
            }
        }

        let postgres = PgConfig {
            host: env::var("PG_HOST").unwrap_or_else(|_| "host.docker.internal".into()),
            port: env::var("PG_PORT")
                .ok()
                .and_then(|v| v.parse::<u16>().ok())
                .unwrap_or(5432),
            database: env::var("PG_DATABASE").unwrap_or_else(|_| "arahint".into()),
            user: env::var("PG_USER").unwrap_or_else(|_| "arahint".into()),
            password: env::var("PG_PASSWORD").unwrap_or_default(),
            ssl: env::var("PG_SSL")
                .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
                .unwrap_or(false),
        };

        let s3 = S3Config {
            endpoint: env::var("S3_ENDPOINT").unwrap_or_default(),
            region: env::var("S3_REGION").unwrap_or_else(|_| "us-east-1".into()),
            bucket: env::var("S3_BUCKET").unwrap_or_else(|_| "arahint-knowledge".into()),
            access_key_id: env::var("S3_ACCESS_KEY_ID").unwrap_or_default(),
            secret_access_key: env::var("S3_SECRET_ACCESS_KEY").unwrap_or_default(),
            force_path_style: env::var("S3_FORCE_PATH_STYLE")
                .map(|v| !v.eq_ignore_ascii_case("false"))
                .unwrap_or(true),
        };

        let forge_enabled = env::var("FORGE_ENABLED")
            .map(|v| !v.eq_ignore_ascii_case("false") && v != "0")
            .unwrap_or(true);

        Self {
            port,
            data_dir,
            uploads_dir,
            auth_secret,
            bootstrap_passcode: env::var("OPENDECK_ADMIN_BOOTSTRAP_PASSCODE").unwrap_or_default(),
            gemini_api_key: env::var("GEMINI_API_KEY").unwrap_or_default(),
            app_url: env::var("APP_URL").unwrap_or_else(|_| "http://localhost:8120".into()),
            cors_origins,
            prometheus_scrape_token: env::var("PROMETHEUS_SCRAPE_TOKEN").unwrap_or_default(),
            allowed_sqlite_dirs,
            postgres,
            s3,
            forge_enabled,
        }
    }
}
