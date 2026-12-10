import { spawn } from 'node:child_process';
import type { ToolParameterProperty, ToolParametersSchema } from '../types.ts';

export interface ParsedPythonTool {
  entrypoint: string;
  description: string;
  parameters: ToolParametersSchema;
}

const BLOCKED_PYTHON_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\b(import|from)\s+(os|subprocess|sys|socket|shutil|ctypes|importlib|pty|pathlib|http|urllib\.request|multiprocessing|signal|builtins)\b/, reason: 'Restricted system or network module import is not permitted in Python tools.' },
  { pattern: /\b(__import__|eval|exec|compile|open|breakpoint|globals|locals|getattr|setattr|delattr)\s*\(/, reason: 'Restricted builtin call is not permitted in Python tools.' },
  { pattern: /__subclasses__|__builtins__|__class__|__mro__|__globals__/, reason: 'Dunder reflection attributes are blocked in Python tools.' },
];

export function validatePythonToolSource(source: string): void {
  const trimmed = source.trim();
  if (!trimmed) {
    throw new Error('Python tool code cannot be empty.');
  }
  if (trimmed.length > 20000) {
    throw new Error('Python tool source exceeds 20KB limit.');
  }
  if (!/class\s+Tools\b/.test(trimmed)) {
    throw new Error('OpenWebUI Python tools must define a `class Tools:` class.');
  }
  for (const rule of BLOCKED_PYTHON_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      throw new Error(rule.reason);
    }
  }
}

function mapPyTypeToJsonSchema(pyType: string | undefined): ToolParameterProperty['type'] {
  const t = (pyType || '').trim().toLowerCase();
  if (t === 'int' || t === 'float' || t === 'number') return 'number';
  if (t === 'bool' || t === 'boolean') return 'boolean';
  if (t.startsWith('list') || t === 'array') return 'array';
  if (t.startsWith('dict') || t === 'object') return 'object';
  return 'string';
}

/**
 * Parses an OpenWebUI-compatible Python `class Tools:` definition to extract
 * the primary callable method name, docstring description, and JSON Schema parameters.
 */
export function parseOpenWebUIPythonTool(
  source: string,
  preferredEntrypoint?: string
): ParsedPythonTool {
  validatePythonToolSource(source);

  const methodRegex = /^\s{2,8}def\s+([a-zA-Z][a-zA-Z0-9_]*)\s*\(([^)]*)\)\s*(?:->\s*[^:]+)?:/gm;
  const methods: Array<{ name: string; rawParams: string; bodyStart: number }> = [];

  let match: RegExpExecArray | null;
  while ((match = methodRegex.exec(source)) !== null) {
    const methodName = match[1];
    if (methodName.startsWith('_')) continue;
    methods.push({
      name: methodName,
      rawParams: match[2],
      bodyStart: match.index + match[0].length,
    });
  }

  if (methods.length === 0) {
    throw new Error(
      'No public method found inside `class Tools:`. Define at least one `def my_tool(self, ...):` method.'
    );
  }

  const chosen =
    (preferredEntrypoint && methods.find((m) => m.name === preferredEntrypoint)) || methods[0];

  // Extract docstring right after def line if present
  const afterDef = source.slice(chosen.bodyStart, chosen.bodyStart + 600);
  const docMatch = afterDef.match(/^\s*(?:"""([\s\S]*?)"""|'''([\s\S]*?)''')/);
  const description = (docMatch?.[1] || docMatch?.[2] || `Execute Python tool ${chosen.name}`)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 320);

  const properties: Record<string, ToolParameterProperty> = {};
  const required: string[] = [];

  // Split params respecting simple bracket nesting
  const rawList = chosen.rawParams
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const param of rawList) {
    if (param === 'self' || param.startsWith('__')) continue;
    const eqIndex = param.indexOf('=');
    const hasDefault = eqIndex !== -1;
    const leftSide = (hasDefault ? param.slice(0, eqIndex) : param).trim();
    const colonIndex = leftSide.indexOf(':');
    const paramName = (colonIndex !== -1 ? leftSide.slice(0, colonIndex) : leftSide)
      .replace(/^\*+/, '')
      .trim();
    const pyType = colonIndex !== -1 ? leftSide.slice(colonIndex + 1).trim() : undefined;

    if (!paramName || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(paramName)) continue;

    properties[paramName] = {
      type: mapPyTypeToJsonSchema(pyType),
      description: `Parameter ${paramName}${pyType ? ` (${pyType})` : ''}`,
    };
    if (!hasDefault) {
      required.push(paramName);
    }
  }

  return {
    entrypoint: chosen.name,
    description,
    parameters: {
      type: 'object',
      properties,
      required,
    },
  };
}

const PYTHON_SANDBOX_RUNNER = `
import json, sys, math, re, datetime, statistics, hashlib, base64, decimal, collections, itertools, urllib.parse

SAFE_MODULES = {
    "math": math,
    "json": json,
    "re": re,
    "datetime": datetime,
    "statistics": statistics,
    "hashlib": hashlib,
    "base64": base64,
    "decimal": decimal,
    "collections": collections,
    "itertools": itertools,
    "urllib.parse": urllib.parse,
}

def safe_import(name, globals=None, locals=None, fromlist=(), level=0):
    if name in SAFE_MODULES:
        return SAFE_MODULES[name]
    raise ImportError(f"Module '{name}' is not allowed in OpenDeck Python tool sandbox.")

SAFE_BUILTINS = {
    "abs": abs, "all": all, "any": any, "bool": bool, "dict": dict,
    "enumerate": enumerate, "filter": filter, "float": float, "format": format,
    "frozenset": frozenset, "int": int, "isinstance": isinstance, "len": len,
    "list": list, "map": map, "max": max, "min": min, "pow": pow,
    "range": range, "repr": repr, "reversed": reversed, "round": round,
    "set": set, "slice": slice, "sorted": sorted, "str": str, "sum": sum,
    "tuple": tuple, "zip": zip, "Exception": Exception, "ValueError": ValueError,
    "TypeError": TypeError, "KeyError": KeyError, "ZeroDivisionError": ZeroDivisionError,
    "__build_class__": __build_class__,
    "__import__": safe_import,
}

def main():
    payload = json.loads(sys.stdin.read())
    source = payload["source"]
    entrypoint = payload["entrypoint"]
    args = payload.get("args") or {}

    env = {"__builtins__": SAFE_BUILTINS, "__name__": "__opendeck_tool__"}
    exec(compile(source, "<opendeck_python_tool>", "exec"), env, env)

    ToolsClass = env.get("Tools")
    if ToolsClass is None:
        raise ValueError("class Tools not found in script.")

    instance = ToolsClass()
    fn = getattr(instance, entrypoint, None)
    if not callable(fn):
        raise ValueError(f"Method '{entrypoint}' not found on class Tools.")

    result = fn(**args)
    print(json.dumps({"ok": True, "result": result}, default=str))

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}"}))
`;

/**
 * Executes an admin-authored OpenWebUI Python tool inside an isolated Python 3 process.
 * - Uses spawn(..., { shell: false })
 * - Passes code & args exclusively via stdin JSON
 * - Strips all host environment secrets (GEMINI_API_KEY, AUTH_SECRET, S3 credentials)
 * - Uses restricted builtins & safe stdlib allowlist
 */
export async function executePythonToolIsolated(params: {
  source: string;
  entrypoint: string;
  args: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<unknown> {
  validatePythonToolSource(params.source);

  const timeoutMs = Math.min(10000, Math.max(1000, params.timeoutMs ?? 5000));

  return new Promise((resolve, reject) => {
    const child = spawn('python3', ['-I', '-c', PYTHON_SANDBOX_RUNNER], {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        PATH: '/usr/bin:/bin:/usr/local/bin',
        PYTHONDONTWRITEBYTECODE: '1',
        PYTHONIOENCODING: 'utf-8',
      },
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGKILL');
        reject(new Error(`Python tool timed out after ${timeoutMs}ms.`));
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > 100_000) {
        child.kill('SIGKILL');
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Failed to launch python3: ${err.message}`));
      }
    });

    child.on('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      const trimmedOut = stdout.trim();
      if (!trimmedOut) {
        reject(new Error(stderr.trim() || 'Python tool produced no output.'));
        return;
      }

      try {
        const parsed = JSON.parse(trimmedOut) as { ok: boolean; result?: unknown; error?: string };
        if (!parsed.ok) {
          reject(new Error(parsed.error || 'Python execution error.'));
          return;
        }
        resolve(parsed.result);
      } catch {
        reject(new Error(`Invalid Python tool JSON output: ${trimmedOut.slice(0, 300)}`));
      }
    });

    child.stdin.write(
      JSON.stringify({
        source: params.source,
        entrypoint: params.entrypoint,
        args: params.args,
      })
    );
    child.stdin.end();
  });
}
