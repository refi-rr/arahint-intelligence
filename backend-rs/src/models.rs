use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicUser {
    pub id: String,
    pub tenant_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tenant_name: Option<String>,
    pub name: String,
    pub email: String,
    pub role: String,
    pub allowed_model_ids: Vec<String>,
    pub allowed_menus: Vec<String>,
    pub custom_allowed_menus: Option<Vec<String>>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tenant {
    pub id: String,
    pub name: String,
    pub slug: String,
    pub plan: String,
    pub status: String,
    pub user_count: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalAccessToken {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub prefix: String,
    pub scopes: Vec<String>,
    pub expires_at: Option<String>,
    pub last_used_at: Option<String>,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_email: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_role: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicProvider {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub provider_type: String,
    pub base_url: String,
    pub has_api_key: bool,
    pub models: Vec<String>,
    pub enabled: bool,
    pub is_system: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelProfile {
    pub id: String,
    pub name: String,
    pub description: String,
    pub provider_id: String,
    pub base_model_id: String,
    pub system_prompt: String,
    pub knowledge_ids: Vec<String>,
    pub tool_ids: Vec<String>,
    pub skill_ids: Vec<String>,
    pub model_params: Value,
    pub access_control: String,
    pub allowed_user_ids: Vec<String>,
    pub enabled: bool,
    pub created_by: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessibleModelEntry {
    pub id: String,
    pub name: String,
    pub provider_id: String,
    pub provider_name: String,
    pub provider_type: String,
    pub is_profile: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_model_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub knowledge_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_params: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeCollection {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub description: String,
    pub chunk_size: i32,
    pub chunk_overlap: i32,
    pub document_count: i64,
    pub chunk_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeDocument {
    pub id: String,
    pub collection_id: String,
    pub user_id: String,
    pub filename: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub storage_backend: String,
    pub storage_key: String,
    pub chunk_count: i32,
    pub status: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RagCitation {
    pub chunk_id: String,
    pub document_id: String,
    pub document_name: String,
    pub collection_id: String,
    pub collection_name: String,
    pub chunk_index: i32,
    pub score: f64,
    pub excerpt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDefinition {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub description: String,
    pub kind: String,
    pub webhook_url: String,
    pub webhook_method: String,
    pub python_code: String,
    pub python_entrypoint: String,
    pub valves: Value,
    pub parameters: Value,
    pub enabled: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallTrace {
    pub id: String,
    pub tool_id: String,
    pub tool_name: String,
    pub arguments: Value,
    pub result: Value,
    pub status: String,
    pub duration_ms: i64,
    pub timestamp: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatAttachment {
    pub id: String,
    pub filename: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub storage_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extracted_text: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatConversation {
    pub id: String,
    pub user_id: String,
    pub title: String,
    pub model_id: String,
    pub provider_id: String,
    pub system_prompt: String,
    pub collection_ids: Vec<String>,
    pub tool_ids: Vec<String>,
    pub skill_ids: Vec<String>,
    pub model_params: Value,
    pub pinned: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub id: String,
    pub chat_id: String,
    pub role: String,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<ChatAttachment>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub citations: Option<Vec<RagCitation>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Vec<ToolCallTrace>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub governance_meta: Option<Value>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatJobSnapshot {
    pub id: String,
    pub chat_id: String,
    pub user_id: String,
    pub model_id: String,
    pub status: String,
    pub partial_content: String,
    pub reasoning: String,
    pub citations: Vec<RagCitation>,
    pub tool_calls: Vec<ToolCallTrace>,
    pub assistant_message_id: Option<String>,
    pub error_message: Option<String>,
    pub started_at: String,
    pub updated_at: String,
    pub finished_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillRecord {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub category: String,
    pub instructions: String,
    pub tags: Vec<String>,
    pub enabled: bool,
    pub is_builtin: bool,
    pub created_by: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FunctionRecord {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub description: String,
    #[serde(rename = "type")]
    pub fn_type: String,
    pub python_code: String,
    pub valves: Value,
    pub is_global: bool,
    pub enabled: bool,
    pub created_by: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicDataSourceRecord {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub description: String,
    pub tags: Vec<String>,
    pub read_only: bool,
    pub connection_display: String,
    pub auth_header_name: String,
    pub has_auth_secret: bool,
    pub endpoints: Value,
    pub tables: Value,
    pub schema_summary: String,
    pub enabled: bool,
    pub last_tested_at: Option<String>,
    pub last_status: String,
    pub last_error: Option<String>,
    pub created_by: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowRecord {
    pub id: String,
    pub owner_id: String,
    pub tenant_id: Option<String>,
    pub name: String,
    pub description: String,
    pub status: String,
    pub webhook_slug: String,
    pub webhook_secret: String,
    pub schedule_minutes: i32,
    pub nodes: Value,
    pub edges: Value,
    pub settings: Value,
    pub last_run_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowSummary {
    pub id: String,
    pub owner_id: String,
    pub tenant_id: Option<String>,
    pub name: String,
    pub description: String,
    pub status: String,
    pub webhook_slug: String,
    pub schedule_minutes: i32,
    pub node_count: usize,
    pub edge_count: usize,
    pub last_run_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowExecutionRecord {
    pub id: String,
    pub workflow_id: String,
    pub workflow_name: String,
    pub triggered_by: String,
    pub trigger_mode: String,
    pub status: String,
    pub input: Value,
    pub output: Value,
    pub node_runs: Value,
    pub error_message: Option<String>,
    pub duration_ms: i64,
    pub started_at: String,
    pub finished_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowExecutionSummary {
    pub id: String,
    pub workflow_id: String,
    pub workflow_name: String,
    pub triggered_by: String,
    pub trigger_mode: String,
    pub status: String,
    pub error_message: Option<String>,
    pub duration_ms: i64,
    pub node_count: usize,
    pub started_at: String,
    pub finished_at: Option<String>,
}
