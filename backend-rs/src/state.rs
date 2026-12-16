use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;

use serde_json::Value;
use sqlx::PgPool;
use tokio::sync::{broadcast, RwLock};
use tokio::task::AbortHandle;

use crate::config::AppConfig;

#[derive(Debug, Clone)]
pub struct SseJobEvent {
    pub event: String,
    pub data: Value,
}

pub struct LiveChatJob {
    pub tx: broadcast::Sender<SseJobEvent>,
    pub abort_handle: AbortHandle,
}

#[derive(Default)]
pub struct ChatJobHub {
    jobs: RwLock<HashMap<String, LiveChatJob>>,
}

impl ChatJobHub {
    pub async fn register(&self, job_id: String, abort_handle: AbortHandle) -> broadcast::Sender<SseJobEvent> {
        let (tx, _) = broadcast::channel(256);
        let mut map = self.jobs.write().await;
        map.insert(
            job_id,
            LiveChatJob {
                tx: tx.clone(),
                abort_handle,
            },
        );
        tx
    }

    pub async fn subscribe(&self, job_id: &str) -> Option<broadcast::Receiver<SseJobEvent>> {
        let map = self.jobs.read().await;
        map.get(job_id).map(|j| j.tx.subscribe())
    }

    pub async fn abort_job(&self, job_id: &str) -> bool {
        let mut map = self.jobs.write().await;
        if let Some(job) = map.remove(job_id) {
            job.abort_handle.abort();
            let _ = job.tx.send(SseJobEvent {
                event: "stopped".into(),
                data: serde_json::json!({ "jobId": job_id }),
            });
            return true;
        }
        false
    }

    pub async fn remove(&self, job_id: &str) {
        let mut map = self.jobs.write().await;
        map.remove(job_id);
    }
}

pub struct MetricsState {
    pub started_at: Instant,
    pub total_requests: AtomicU64,
    pub total_errors: AtomicU64,
    pub ai_requests: AtomicU64,
    pub ai_tokens_total: AtomicU64,
    pub tool_executions: AtomicU64,
    pub workflow_runs: AtomicU64,
}

impl Default for MetricsState {
    fn default() -> Self {
        Self {
            started_at: Instant::now(),
            total_requests: AtomicU64::new(0),
            total_errors: AtomicU64::new(0),
            ai_requests: AtomicU64::new(0),
            ai_tokens_total: AtomicU64::new(0),
            tool_executions: AtomicU64::new(0),
            workflow_runs: AtomicU64::new(0),
        }
    }
}

impl MetricsState {
    pub fn uptime_seconds(&self) -> u64 {
        self.started_at.elapsed().as_secs()
    }

    pub fn inc_requests(&self) {
        self.total_requests.fetch_add(1, Ordering::Relaxed);
    }

    pub fn inc_errors(&self) {
        self.total_errors.fetch_add(1, Ordering::Relaxed);
    }
}

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<AppConfig>,
    pub db: PgPool,
    pub forge: Option<Arc<forgelib::Forge>>,
    pub http: reqwest::Client,
    pub metrics: Arc<MetricsState>,
    pub chat_jobs: Arc<ChatJobHub>,
}
