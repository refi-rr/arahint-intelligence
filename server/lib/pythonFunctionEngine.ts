import { spawn } from 'node:child_process';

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
      /\b(import|from)\s+(os|subprocess|sys|socket|shutil|ctypes|importlib|pty|pathlib|http|urllib\.request|multiprocessing|signal|builtins)\b/,
    reason: 'Restricted system or network module import is not permitted in Python functions.',
  },
  {
    pattern:
      /\b(__import__|eval|exec|compile|open|breakpoint|globals|locals|getattr|setattr|delattr)\s*\(/,
    reason: 'Restricted builtin call is not permitted in Python functions.',
  },
  {
    pattern: /__subclasses__|__builtins__|__class__|__mro__|__globals__/,
    reason: 'Dunder reflection attributes are blocked in Python functions.',
  },
];

export function validatePythonFunctionSource(source: string): { ok: boolean; error?: string } {
  const trimmed = source.trim();
  if (!trimmed) return { ok: false, error: 'Python function code cannot be empty.' };
  if (trimmed.length > 20000) return { ok: false, error: 'Python function exceeds 20KB limit.' };
  for (const rule of BLOCKED_FUNCTION_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      return { ok: false, error: rule.reason };
    }
  }
  return { ok: true };
}

/**
 * Parses OpenWebUI-style Python Functions:
 * - class Filter: with inlet(self, body, user=None) / outlet(self, body, user=None)
 * - class Pipe: with pipe(self, body, user=None)
 * - class Action: with action(self, body, user=None)
 */
export function parseOpenWebUIPythonFunction(
  source: string,
  expectedType?: FunctionType
): ParsedPythonFunctionMeta {
  const validation = validatePythonFunctionSource(source);
  if (!validation.ok) {
    throw new Error(validation.error || 'Unsafe Python function source.');
  }

  const classMatch = source.match(/class\s+(Filter|Pipe|Action)\s*(?:\([^)]*\))?\s*:/);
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

  const methodMatches = [...source.matchAll(/def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g)].map(
    (m) => m[1]
  );

  if (detectedType === 'filter' && !methodMatches.includes('inlet') && !methodMatches.includes('outlet')) {
    throw new Error('Filter function must define at least "def inlet(self, body, user=None):" or "def outlet(self, body, user=None):".');
  }
  if (detectedType === 'pipe' && !methodMatches.includes('pipe')) {
    throw new Error('Pipe function must define "def pipe(self, body, user=None):".');
  }
  if (detectedType === 'action' && !methodMatches.includes('action')) {
    throw new Error('Action function must define "def action(self, body, user=None):".');
  }

  const docMatch = source.match(/class\s+(?:Filter|Pipe|Action)[^:]*:\s*\n\s*(?:"""([\s\S]*?)"""|'''([\s\S]*?)''')/);
  const description = (docMatch?.[1] || docMatch?.[2] || '').trim().replace(/\s+/g, ' ');

  return {
    functionType: detectedType,
    className,
    methods: methodMatches,
    description: description || `OpenWebUI Python ${className} function`,
  };
}

const FUNCTION_RUNNER_SCRIPT = `
import sys, json, inspect, math, statistics, re, datetime, decimal, fractions, collections, itertools, functools, string, textwrap, hashlib, base64, urllib.parse

ALLOWED_MODULES = {
  "math", "statistics", "json", "re", "datetime", "decimal", "fractions",
  "collections", "itertools", "functools", "string", "textwrap", "hashlib",
  "base64", "urllib.parse", "typing"
}

def safe_import(name, globals=None, locals=None, fromlist=(), level=0):
    root = name.split(".")[0]
    if name in ALLOWED_MODULES or root in ALLOWED_MODULES:
        return __import__(name, globals, locals, fromlist, level)
    raise ImportError(f"Module '{name}' is blocked inside OpenDeck Python function sandbox.")

SAFE_BUILTINS = {
    "abs": abs, "all": all, "any": any, "bool": bool, "dict": dict,
    "enumerate": enumerate, "filter": filter, "float": float, "frozenset": frozenset,
    "hasattr": hasattr, "getattr": getattr, "int": int, "isinstance": isinstance,
    "len": len, "list": list, "map": map, "max": max, "min": min, "pow": pow,
    "range": range, "reversed": reversed, "round": round, "set": set,
    "slice": slice, "sorted": sorted, "str": str, "sum": sum, "tuple": tuple,
    "zip": zip, "Exception": Exception, "ValueError": ValueError, "TypeError": TypeError,
    "KeyError": KeyError, "RuntimeError": RuntimeError, "__build_class__": __build_class__,
    "__import__": safe_import, "object": object, "property": property,
    "staticmethod": staticmethod, "classmethod": classmethod
}

def main():
    payload = json.loads(sys.stdin.read() or "{}")
    source = payload["source"]
    class_name = payload["className"]
    method_name = payload["methodName"]
    body = payload.get("body", {})
    user = payload.get("user", {})
    valves = payload.get("valves", {})

    ns = {"__builtins__": SAFE_BUILTINS, "__name__": "__opendeck_function__"}
    exec(compile(source, "<opendeck_function>", "exec"), ns, ns)

    cls = ns.get(class_name)
    if cls is None:
        raise RuntimeError(f"Class '{class_name}' not found.")

    instance = cls()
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
        # Optional hook (e.g. Filter without outlet) returns body unchanged
        sys.stdout.write(json.dumps({"ok": True, "skipped": True, "result": body}, default=str))
        return

    sig = inspect.signature(fn)
    params = list(sig.parameters.keys())
    if len(params) >= 2:
        result = fn(body, user)
    elif len(params) == 1:
        result = fn(body)
    else:
        result = fn()

    sys.stdout.write(json.dumps({"ok": True, "skipped": False, "result": result}, default=str))

try:
    main()
except Exception as e:
    sys.stdout.write(json.dumps({"ok": False, "error": str(e)}))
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

  const timeoutMs = Math.min(Math.max(params.timeoutMs ?? 6000, 500), 15000);

  return new Promise((resolve) => {
    const child = spawn('python3', ['-I', '-c', FUNCTION_RUNNER_SCRIPT], {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH || '/usr/bin:/bin',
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
