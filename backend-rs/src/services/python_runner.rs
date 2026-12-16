use std::process::Stdio;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::error::{AppError, AppResult};

const PYTHON_INSPECT_DRIVER: &str = r#"
import ast, json, sys
payload = json.loads(sys.stdin.read())
code = payload.get("code", "")
preferred = payload.get("entrypoint", "")
tree = ast.parse(code)
methods = []
doc = ""
has_valves = False
for node in tree.body:
    if isinstance(node, ast.ClassDef) and node.name == "Tools":
        doc = ast.get_docstring(node) or ""
        for item in node.body:
            if isinstance(item, ast.ClassDef) and item.name == "Valves":
                has_valves = True
            if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)) and not item.name.startswith("_"):
                args = [a.arg for a in item.args.args if a.arg not in ("self", "__user__", "__event_emitter__")]
                methods.append({"name": item.name, "doc": ast.get_docstring(item) or "", "args": args})
entry = preferred if any(m["name"] == preferred for m in methods) else (methods[0]["name"] if methods else "run")
selected = next((m for m in methods if m["name"] == entry), None)
props = {a: {"type": "string", "description": f"Parameter {a}"} for a in (selected["args"] if selected else [])}
print(json.dumps({
    "entrypoint": entry,
    "availableEntrypoints": [m["name"] for m in methods],
    "description": (selected["doc"] if selected and selected["doc"] else doc) or "OpenWebUI Python 3 Tool",
    "parameters": {"type": "object", "properties": props, "required": selected["args"] if selected else []},
    "hasValves": has_valves,
    "defaultValves": {}
}))
"#;

const PYTHON_EXEC_TOOL_DRIVER: &str = r#"
import asyncio, inspect, json, sys
payload = json.loads(sys.stdin.read())
code = payload["code"]
entry = payload.get("entrypoint", "")
args = payload.get("args", {})
valves = payload.get("valves", {})
ns = {}
exec(compile(code, "<arahint_tool>", "exec"), ns)
cls = ns.get("Tools")
if cls is None:
    raise RuntimeError("Python tool script must define `class Tools:`")
inst = cls()
if hasattr(inst, "valves") and isinstance(valves, dict):
    for k, v in valves.items():
        try:
            setattr(inst.valves, k, v)
        except Exception:
            pass
fn = getattr(inst, entry, None)
if fn is None:
    cands = [m for m in dir(inst) if not m.startswith("_") and callable(getattr(inst, m))]
    if not cands:
        raise RuntimeError("No callable method found on class Tools")
    fn = getattr(inst, cands[0])
res = fn(**args) if isinstance(args, dict) else fn()
if inspect.isawaitable(res):
    res = asyncio.run(res)
print(json.dumps({"ok": True, "result": res}, default=str))
"#;

const PYTHON_EXEC_FN_DRIVER: &str = r#"
import asyncio, inspect, json, sys
payload = json.loads(sys.stdin.read())
code = payload["code"]
fn_type = payload.get("fnType", "pipe")
method = payload.get("method", fn_type)
body = payload.get("body", {})
user = payload.get("user", {})
ns = {}
exec(compile(code, "<arahint_function>", "exec"), ns)
cls_name = {"filter": "Filter", "pipe": "Pipe", "action": "Action"}.get(fn_type, "Pipe")
cls = ns.get(cls_name)
if cls is None:
    raise RuntimeError(f"Function script must define `class {cls_name}:`")
inst = cls()
fn = getattr(inst, method, None)
if fn is None:
    print(json.dumps({"ok": True, "skipped": True, "result": body}))
    sys.exit(0)
res = fn(body, user=user)
if inspect.isawaitable(res):
    res = asyncio.run(res)
print(json.dumps({"ok": True, "result": res}, default=str))
"#;

const PYTHON_SNIPPET_DRIVER: &str = r#"
import json, sys
payload = json.loads(sys.stdin.read())
code = payload["code"]
data = payload.get("data", {})
ns = {"data": data, "result": data}
exec(compile(code, "<arahint_workflow_python>", "exec"), ns)
print(json.dumps({"ok": True, "result": ns.get("result", data)}, default=str))
"#;

async fn run_python_driver(driver: &str, stdin_payload: Value, timeout_secs: u64) -> AppResult<(Value, i64)> {
    let t0 = Instant::now();
    // Spawn python3 directly without a shell to prevent command injection
    let mut child = Command::new("python3")
        .arg("-I")
        .arg("-c")
        .arg(driver)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| AppError::internal(format!("Failed to launch python3: {}", e)))?;

    if let Some(mut stdin) = child.stdin.take() {
        let bytes = serde_json::to_vec(&stdin_payload).unwrap_or_default();
        let _ = stdin.write_all(&bytes).await;
    }

    let output = tokio::time::timeout(Duration::from_secs(timeout_secs), child.wait_with_output())
        .await
        .map_err(|_| AppError::bad_request(format!("Python execution timed out after {}s.", timeout_secs)))?
        .map_err(|e| AppError::internal(format!("Python process failed: {}", e)))?;

    let duration_ms = t0.elapsed().as_millis() as i64;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(AppError::bad_request(if stderr.is_empty() {
            "Python execution exited with non-zero status.".into()
        } else {
            stderr
        }));
    }

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let parsed: Value = serde_json::from_str(&stdout)
        .unwrap_or_else(|_| json!({ "ok": true, "result": stdout }));
    Ok((parsed, duration_ms))
}

pub async fn inspect_openwebui_python_tool(code: &str, entrypoint: Option<&str>) -> AppResult<Value> {
    let (val, _) = run_python_driver(
        PYTHON_INSPECT_DRIVER,
        json!({ "code": code, "entrypoint": entrypoint.unwrap_or("") }),
        10,
    )
    .await?;
    Ok(val)
}

pub async fn execute_openwebui_python_tool(
    code: &str,
    entrypoint: &str,
    args: Value,
    valves: Value,
) -> AppResult<(Value, i64)> {
    run_python_driver(
        PYTHON_EXEC_TOOL_DRIVER,
        json!({ "code": code, "entrypoint": entrypoint, "args": args, "valves": valves }),
        30,
    )
    .await
}

pub async fn execute_openwebui_function(
    code: &str,
    fn_type: &str,
    method: &str,
    body: Value,
    user: Value,
) -> AppResult<(Value, i64)> {
    run_python_driver(
        PYTHON_EXEC_FN_DRIVER,
        json!({ "code": code, "fnType": fn_type, "method": method, "body": body, "user": user }),
        20,
    )
    .await
}

pub async fn execute_workflow_python_snippet(code: &str, data: Value) -> AppResult<(Value, i64)> {
    run_python_driver(
        PYTHON_SNIPPET_DRIVER,
        json!({ "code": code, "data": data }),
        20,
    )
    .await
}
