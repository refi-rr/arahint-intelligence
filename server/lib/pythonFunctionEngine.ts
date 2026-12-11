import { spawn } from 'node:child_process';
import { PYTHON_OPENWEBUI_SHIM } from './pythonSandboxShim.ts';
import {
  MAX_PYTHON_SOURCE_LENGTH,
  normalizePythonSource,
  stripPythonCommentsAndStrings,
} from './pythonToolEngine.ts';

export type FunctionType = 'filter' | 'pipe' | 'action';

export interface ParsedPythonFunctionMeta {
  functionType: FunctionType;
  className: 'Filter' | 'Pipe' | 'Action';
  methods: string[];
  description: string;
}

const BLOCKED_FUNCTION_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern:
      /\b(?:import|from)\s+(?:subprocess|shutil|ctypes|importlib|pty|multiprocessing|signal|builtins|resource|fcntl|termios|pickle|marshal)\b/,
    reason: 'Restricted low-level system module import is not permitted in Python functions.',
  },
  {
    pattern: /(?<!\bdef\s+)(?<![.\w])(__import__|eval|exec|compile|open|breakpoint|globals|locals|delattr)\s*\(/,
    reason: 'Restricted builtin call is not permitted in Python functions.',
  },
  {
    pattern: /__subclasses__|__builtins__|__bases__|__mro__|__globals__|__code__|__closure__|__getattribute__/,
    reason: 'Dunder reflection attributes are blocked in Python functions.',
  },
];

export function validatePythonFunctionSource(source: string): { ok: boolean; error?: string } {
  const normalized = normalizePythonSource(source);
  const trimmed = normalized.trim();
  if (!trimmed) return { ok: false, error: 'Python function code cannot be empty.' };
  if (trimmed.length > MAX_PYTHON_SOURCE_LENGTH) {
    return { ok: false, error: 'Python function exceeds 200KB limit.' };
  }
  const codeOnly = stripPythonCommentsAndStrings(normalized);
  for (const rule of BLOCKED_FUNCTION_PATTERNS) {
    if (rule.pattern.test(codeOnly)) {
      return { ok: false, error: rule.reason };
    }
  }
  return { ok: true };
}

/**
 * Parses OpenWebUI-style Python Functions (both sync and async defs):
 * - class Filter: with inlet(self, body, __user__=None) / outlet(self, body, __user__=None)
 * - class Pipe: with pipe(self, body, __user__=None)
 * - class Action: with action(self, body, __user__=None)
 */
export function parseOpenWebUIPythonFunction(
  source: string,
  expectedType?: FunctionType
): ParsedPythonFunctionMeta {
  const normalized = normalizePythonSource(source);
  const validation = validatePythonFunctionSource(normalized);
  if (!validation.ok) {
    throw new Error(validation.error || 'Unsafe Python function source.');
  }

  const codeOnly = stripPythonCommentsAndStrings(normalized);
  const classMatch = codeOnly.match(/\bclass\s+(Filter|Pipe|Action)\s*(?:\([^)]*\))?\s*:/);
  if (!classMatch) {
    throw new Error(
      'OpenWebUI Python functions must define "class Filter:", "class Pipe:", or "class Action:".'
    );
  }

  const className = classMatch[1] as 'Filter' | 'Pipe' | 'Action';
  const detectedType = className.toLowerCase() as FunctionType;

  if (expectedType && detectedType !== expectedType) {
    throw new Error(
      `Function type mismatch: expected "class ${expectedType[0].toUpperCase()}${expectedType.slice(1)}:" but found "class ${className}:".`
    );
  }

  const methodMatches = [...codeOnly.matchAll(/(?:async\s+)?def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g)].map(
    (m) => m[1]
  );

  if (detectedType === 'filter' && !methodMatches.includes('inlet') && !methodMatches.includes('outlet')) {
    throw new Error(
      'Filter function must define at least "def inlet(self, body, ...):" or "def outlet(self, body, ...):".'
    );
  }
  if (detectedType === 'pipe' && !methodMatches.includes('pipe')) {
    throw new Error('Pipe function must define "def pipe(self, body, ...):" or "async def pipe(...)".');
  }
  if (detectedType === 'action' && !methodMatches.includes('action')) {
    throw new Error(
      'Action function must define "def action(self, body, ...):" or "async def action(...)".'
    );
  }

  const docMatch = normalized.match(
    /class\s+(?:Filter|Pipe|Action)[^:]*:\s*\n\s*(?:"""([\s\S]*?)"""|'''([\s\S]*?)''')/
  );
  const description = (docMatch?.[1] || docMatch?.[2] || '').trim().replace(/\s+/g, ' ');

  return {
    functionType: detectedType,
    className,
    methods: methodMatches,
    description: description || `OpenWebUI Python ${className} function`,
  };
}

const FUNCTION_RUNNER_SCRIPT = `
${PYTHON_OPENWEBUI_SHIM}

def main():
    payload = json.loads(_host_sys.stdin.read() or "{}")
    source = payload["source"]
    class_name = payload["className"]
    method_name = payload["methodName"]
    body = payload.get("body", {})
    user = payload.get("user", {})
    valves = payload.get("valves", {})

    ns = _prepare_sandbox_namespace("__opendeck_function__")
    exec(compile(source, "<opendeck_function>", "exec"), ns, ns)

    cls = ns.get(class_name)
    if cls is None:
        raise RuntimeError(f"Class '{class_name}' not found.")

    instance = cls()
    if not hasattr(instance, "valves") and hasattr(cls, "Valves"):
        try:
            instance.valves = cls.Valves()
        except Exception:
            pass
    if hasattr(instance, "valves") and isinstance(valves, dict):
        for k, v in valves.items():
            try:
                setattr(instance.valves, k, v)
            except Exception:
                pass
    elif isinstance(valves, dict):
        try:
            instance.valves = valves
        except Exception:
            pass

    fn = getattr(instance, method_name, None)
    if fn is None:
        _host_sys.stdout.write(json.dumps({"ok": True, "skipped": True, "result": body}, default=str))
        return

    sig = inspect.signature(fn)
    call_kwargs = {}
    ctx = {
        "body": body,
        "user": user,
        "__user__": user,
        "__event_emitter__": _noop_event_emitter,
        "__event_call__": _noop_event_emitter,
        "__metadata__": {},
        "__request__": None,
        "__model__": {},
        "__files__": [],
        "__id__": body.get("id", ""),
    }
    params = [p for p in sig.parameters.values()]
    has_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params)
    for p in params:
        if p.name in ctx:
            call_kwargs[p.name] = ctx[p.name]
    if not call_kwargs and len(params) >= 1 and params[0].kind in (
        inspect.Parameter.POSITIONAL_ONLY,
        inspect.Parameter.POSITIONAL_OR_KEYWORD,
    ):
        call_kwargs[params[0].name] = body
    if has_var_kw and "body" not in call_kwargs:
        call_kwargs["body"] = body

    result = fn(**call_kwargs)
    if inspect.isawaitable(result):
        result = asyncio.run(result)
    elif inspect.isgenerator(result):
        result = "".join(str(chunk) for chunk in result)

    _host_sys.stdout.write(json.dumps({"ok": True, "skipped": False, "result": result, "logs": _TOOL_LOGS}, default=str))

try:
    main()
except Exception as e:
    _host_sys.stdout.write(json.dumps({"ok": False, "error": f"{type(e).__name__}: {e}", "logs": _TOOL_LOGS}))
`;

export async function executePythonFunctionIsolated(params: {
  source: string;
  className: 'Filter' | 'Pipe' | 'Action';
  methodName: 'inlet' | 'outlet' | 'pipe' | 'action';
  body: Record<string, unknown>;
  user: Record<string, unknown>;
  valves?: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<{ ok: boolean; skipped?: boolean; result?: unknown; error?: string; durationMs: number }> {
  const started = Date.now();
  const validation = validatePythonFunctionSource(params.source);
  if (!validation.ok) {
    return {
      ok: false,
      error: validation.error || 'Unsafe Python function source.',
      durationMs: Date.now() - started,
    };
  }

  const timeoutMs = Math.min(Math.max(params.timeoutMs ?? 8000, 500), 15000);

  return new Promise((resolve) => {
    const child = spawn('python3', ['-I', '-c', FUNCTION_RUNNER_SCRIPT], {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH || '/usr/bin:/bin',
        PYTHONDONTWRITEBYTECODE: '1',
        PYTHONIOENCODING: 'utf-8',
      },
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const finish = (res: {
      ok: boolean;
      skipped?: boolean;
      result?: unknown;
      error?: string;
    }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...res, durationMs: Date.now() - started });
    };

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({ ok: false, error: `Python function timed out after ${timeoutMs}ms.` });
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > 512_000) {
        child.kill('SIGKILL');
        finish({ ok: false, error: 'Python function output exceeded 512KB limit.' });
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      finish({ ok: false, error: `Failed to spawn python3: ${err.message}` });
    });

    child.on('close', () => {
      if (settled) return;
      try {
        const parsed = JSON.parse(stdout.trim() || '{}') as {
          ok?: boolean;
          skipped?: boolean;
          result?: unknown;
          error?: string;
        };
        if (parsed.ok) {
          finish({ ok: true, skipped: Boolean(parsed.skipped), result: parsed.result });
        } else {
          finish({
            ok: false,
            error: parsed.error || stderr.trim() || 'Python function execution failed.',
          });
        }
      } catch {
        finish({
          ok: false,
          error: stderr.trim() || stdout.trim() || 'Invalid output from Python function runner.',
        });
      }
    });

    child.stdin.write(
      JSON.stringify({
        source: params.source,
        className: params.className,
        methodName: params.methodName,
        body: params.body,
        user: params.user,
        valves: params.valves || {},
      })
    );
    child.stdin.end();
  });
}
