import { spawn } from 'node:child_process';
import { PYTHON_OPENWEBUI_SHIM } from './pythonSandboxShim.ts';
import type { ToolParameterProperty, ToolParametersSchema } from '../types.ts';

export interface ParsedPythonTool {
  entrypoint: string;
  availableEntrypoints: string[];
  description: string;
  parameters: ToolParametersSchema;
  hasValves: boolean;
}

export const MAX_PYTHON_SOURCE_LENGTH = 100_000;

const BLOCKED_PYTHON_RULES: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern:
      /\b(?:import|from)\s+(?:subprocess|socket|shutil|ctypes|importlib|pty|pathlib|multiprocessing|signal|builtins|resource|fcntl|termios|pickle|marshal)\b/,
    reason: 'Restricted low-level system module import is not permitted in Python tools.',
  },
  {
    pattern: /\b(__import__|eval|exec|compile|open|breakpoint|globals|locals|delattr)\s*\(/,
    reason: 'Restricted builtin call (eval/exec/open/compile) is not permitted in Python tools.',
  },
  {
    pattern: /__subclasses__|__builtins__|__class__|__mro__|__globals__|__code__|__closure__/,
    reason: 'Dunder reflection attributes are blocked in Python tools.',
  },
];

/**
 * Strips Python comments and string literals (preserving newlines) so security pattern checks
 * do not false-positive on docstrings, help text, or SQL/prompt strings.
 */
export function stripPythonCommentsAndStrings(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;

  while (i < n) {
    const ch = source[i];
    // Line comment
    if (ch === '#') {
      while (i < n && source[i] !== '\n') i++;
      continue;
    }
    // Triple or single quoted strings (ignoring optional f/r/b/u prefix)
    if (ch === '"' || ch === "'") {
      const triple = source.slice(i, i + 3);
      if (triple === '"""' || triple === "'''") {
        i += 3;
        while (i < n) {
          if (source[i] === '\\') {
            i += 2;
            continue;
          }
          if (source.slice(i, i + 3) === triple) {
            i += 3;
            break;
          }
          if (source[i] === '\n') out += '\n';
          i++;
        }
        out += ' ';
        continue;
      }
      const quote = ch;
      i++;
      while (i < n) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === quote || source[i] === '\n') {
          if (source[i] === '\n') out += '\n';
          i++;
          break;
        }
        i++;
      }
      out += ' ';
      continue;
    }
    out += ch;
    i++;
  }

  return out;
}

export function validatePythonToolSource(source: string): void {
  const trimmed = source.trim();
  if (!trimmed) {
    throw new Error('Python tool code cannot be empty.');
  }
  if (trimmed.length > MAX_PYTHON_SOURCE_LENGTH) {
    throw new Error('Python tool source exceeds 100KB limit.');
  }

  const codeOnly = stripPythonCommentsAndStrings(source);
  if (!/\bclass\s+Tools\b/.test(codeOnly)) {
    throw new Error('OpenWebUI Python tools must define a `class Tools:` class.');
  }
  for (const rule of BLOCKED_PYTHON_RULES) {
    if (rule.pattern.test(codeOnly)) {
      throw new Error(rule.reason);
    }
  }
}

function mapPyTypeToJsonSchema(pyType: string | undefined): ToolParameterProperty['type'] {
  const raw = (pyType || '').trim();
  // Handle Optional[T] or Union[T, None]
  const unwrapped = raw
    .replace(/^Optional\s*\[([\s\S]+)\]$/i, '$1')
    .replace(/\|\s*None/gi, '')
    .replace(/None\s*\|/gi, '')
    .trim()
    .toLowerCase();

  if (unwrapped === 'int' || unwrapped === 'float' || unwrapped === 'number') return 'number';
  if (unwrapped === 'bool' || unwrapped === 'boolean') return 'boolean';
  if (unwrapped.startsWith('list') || unwrapped.startsWith('sequence') || unwrapped.startsWith('tuple') || unwrapped === 'array') {
    return 'array';
  }
  if (unwrapped.startsWith('dict') || unwrapped.startsWith('mapping') || unwrapped === 'object') {
    return 'object';
  }
  return 'string';
}

/**
 * Splits a Python parameter list by top-level commas, respecting (), [], {}, and string literals.
 */
function splitTopLevelParams(rawParams: string): string[] {
  const params: string[] = [];
  let current = '';
  let depth = 0;
  let quote: string | null = null;

  for (let i = 0; i < rawParams.length; i++) {
    const ch = rawParams[i];
    if (quote) {
      current += ch;
      if (ch === '\\') {
        if (i + 1 < rawParams.length) {
          current += rawParams[++i];
        }
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth++;
      current += ch;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
      current += ch;
      continue;
    }
    if (ch === ',' && depth === 0) {
      if (current.trim()) params.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }

  if (current.trim()) params.push(current.trim());
  return params;
}

/**
 * Finds the top-level `=` (default separator) and `:` (type annotation separator) outside brackets/quotes.
 */
function splitParamParts(param: string): {
  name: string;
  pyType?: string;
  hasDefault: boolean;
  fieldDescription?: string;
} {
  let depth = 0;
  let quote: string | null = null;
  let colonIdx = -1;
  let eqIdx = -1;

  for (let i = 0; i < param.length; i++) {
    const ch = param[i];
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth++;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0) {
      if (ch === ':' && colonIdx === -1 && eqIdx === -1) {
        colonIdx = i;
      } else if (ch === '=' && eqIdx === -1) {
        eqIdx = i;
        break;
      }
    }
  }

  const hasDefault = eqIdx !== -1;
  const defaultExpr = hasDefault ? param.slice(eqIdx + 1).trim() : '';
  const fieldDescMatch = defaultExpr.match(/Field\s*\([\s\S]*?\bdescription\s*=\s*(?:"([^"]*)"|'([^']*)')/);
  const fieldDescription = fieldDescMatch?.[1] || fieldDescMatch?.[2];

  const leftSide = (hasDefault ? param.slice(0, eqIdx) : param).trim();
  const rawName = (colonIdx !== -1 ? leftSide.slice(0, colonIdx) : leftSide)
    .replace(/^\*+/, '')
    .trim();
  const pyType = colonIdx !== -1 ? leftSide.slice(colonIdx + 1).trim() : undefined;

  return { name: rawName, pyType, hasDefault, fieldDescription };
}

interface ExtractedMethod {
  name: string;
  rawParams: string;
  bodyStart: number;
}

/**
 * Extracts direct public methods of `class Tools:` while ignoring inner classes (like `class Valves:`)
 * and supporting `async def`, multiline parameters, decorators, and arbitrary indentation.
 */
function extractToolsClassMethods(source: string): ExtractedMethod[] {
  const lines = source.split('\n');
  let toolsClassLineIdx = -1;
  let toolsClassIndent = 0;

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^([ \t]*)class\s+Tools\b[^:]*:/);
    if (m) {
      toolsClassLineIdx = i;
      toolsClassIndent = m[1].replace(/\t/g, '    ').length;
      break;
    }
  }

  if (toolsClassLineIdx === -1) return [];

  // Calculate byte offsets per line
  const lineStarts: number[] = [];
  let pos = 0;
  for (const l of lines) {
    lineStarts.push(pos);
    pos += l.length + 1;
  }

  let methodIndent: number | null = null;
  const methods: ExtractedMethod[] = [];

  for (let i = toolsClassLineIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = (line.match(/^([ \t]*)/)?.[1] || '').replace(/\t/g, '    ').length;
    if (indent <= toolsClassIndent) {
      // Left class Tools block
      break;
    }

    if (methodIndent === null) {
      // Skip class-level docstrings or attributes until first method/inner class
      if (/^(?:async\s+)?def\s+/.test(trimmed) || /^class\s+/.test(trimmed) || trimmed.startsWith('@')) {
        methodIndent = indent;
      } else {
        continue;
      }
    }

    if (indent !== methodIndent) {
      // Inside inner class (like class Valves:) or inside method body
      continue;
    }

    const defMatch = trimmed.match(/^(?:async\s+)?def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/);
    if (!defMatch) continue;

    const methodName = defMatch[1];
    const openParenOffset = lineStarts[i] + line.indexOf('(');

    // Scan forward with balanced parens & string awareness to find closing `)` and trailing `:`
    let depth = 0;
    let quote: string | null = null;
    let closeParenOffset = -1;
    let p = openParenOffset;

    while (p < source.length) {
      const ch = source[p];
      if (quote) {
        if (ch === '\\') {
          p += 2;
          continue;
        }
        if (ch === quote) quote = null;
        p++;
        continue;
      }
      if (ch === '#') {
        while (p < source.length && source[p] !== '\n') p++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        p++;
        continue;
      }
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) {
          closeParenOffset = p;
          break;
        }
      }
      p++;
    }

    if (closeParenOffset === -1) continue;

    // Find the `:` ending the def header (after optional `-> ReturnType`)
    let headerEnd = closeParenOffset + 1;
    let bDepth = 0;
    let q: string | null = null;
    while (headerEnd < source.length) {
      const ch = source[headerEnd];
      if (q) {
        if (ch === '\\') {
          headerEnd += 2;
          continue;
        }
        if (ch === q) q = null;
        headerEnd++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        q = ch;
        headerEnd++;
        continue;
      }
      if (ch === '(' || ch === '[' || ch === '{') bDepth++;
      else if (ch === ')' || ch === ']' || ch === '}') bDepth = Math.max(0, bDepth - 1);
      else if (ch === ':' && bDepth === 0) {
        headerEnd++;
        break;
      }
      headerEnd++;
    }

    // Advance line index past signature lines
    while (i + 1 < lines.length && lineStarts[i + 1] < headerEnd) {
      i++;
    }

    if (methodName.startsWith('_')) continue;

    methods.push({
      name: methodName,
      rawParams: source.slice(openParenOffset + 1, closeParenOffset),
      bodyStart: headerEnd,
    });
  }

  return methods;
}

function parseDocstringParamDescriptions(docstring: string): Record<string, string> {
  const descMap: Record<string, string> = {};
  // Support Sphinx `:param foo: desc` and Google style `foo (str): desc`
  const sphinxRegex = /^\s*:param\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(.+)$/gm;
  let m: RegExpExecArray | null;
  while ((m = sphinxRegex.exec(docstring)) !== null) {
    descMap[m[1]] = m[2].trim();
  }
  const googleRegex = /^\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\([^)]*\))?\s*:\s*(.+)$/gm;
  while ((m = googleRegex.exec(docstring)) !== null) {
    if (!descMap[m[1]] && m[1] !== 'Args' && m[1] !== 'Returns' && m[1] !== 'Raises') {
      descMap[m[1]] = m[2].trim();
    }
  }
  return descMap;
}

/**
 * Parses an OpenWebUI-compatible Python `class Tools:` definition to extract
 * callable method names, docstring description, Valves metadata, and JSON Schema parameters.
 */
export function parseOpenWebUIPythonTool(
  source: string,
  preferredEntrypoint?: string
): ParsedPythonTool {
  validatePythonToolSource(source);

  const methods = extractToolsClassMethods(source);
  if (methods.length === 0) {
    throw new Error(
      'No public method found inside `class Tools:`. Define at least one `def my_tool(self, ...):` or `async def my_tool(self, ...):` method.'
    );
  }

  const chosen =
    (preferredEntrypoint && methods.find((m) => m.name === preferredEntrypoint)) || methods[0];

  const afterDef = source.slice(chosen.bodyStart, chosen.bodyStart + 1500);
  const docMatch = afterDef.match(/^\s*(?:"""([\s\S]*?)"""|'''([\s\S]*?)''')/);
  const rawDocstring = docMatch?.[1] || docMatch?.[2] || '';
  const docParamMap = rawDocstring ? parseDocstringParamDescriptions(rawDocstring) : {};

  // Clean summary line for LLM tool description (stop before `:param` or `Args:`)
  const summaryDoc = rawDocstring
    .split(/\n\s*(?::param\b|:return\b|Args:|Returns:|Raises:)/)[0]
    .replace(/\s+/g, ' ')
    .trim();
  const description = (summaryDoc || `Execute Python tool ${chosen.name}`).slice(0, 320);

  const properties: Record<string, ToolParameterProperty> = {};
  const required: string[] = [];

  const rawList = splitTopLevelParams(chosen.rawParams);
  for (const param of rawList) {
    if (param === 'self' || param === '*' || param === '/') continue;
    const part = splitParamParts(param);
    if (!part.name || part.name.startsWith('__') || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(part.name)) {
      continue;
    }

    const desc =
      part.fieldDescription ||
      docParamMap[part.name] ||
      `Parameter ${part.name}${part.pyType ? ` (${part.pyType})` : ''}`;

    properties[part.name] = {
      type: mapPyTypeToJsonSchema(part.pyType),
      description: desc.slice(0, 240),
    };
    if (!part.hasDefault) {
      required.push(part.name);
    }
  }

  return {
    entrypoint: chosen.name,
    availableEntrypoints: methods.map((m) => m.name),
    description,
    parameters: {
      type: 'object',
      properties,
      required,
    },
    hasValves: /\bclass\s+(?:User)?Valves\b/.test(source),
  };
}

const PYTHON_SANDBOX_RUNNER = `
${PYTHON_OPENWEBUI_SHIM}

def main():
    payload = json.loads(sys.stdin.read() or "{}")
    source = payload["source"]
    entrypoint = payload["entrypoint"]
    args = payload.get("args") or {}
    valves_override = payload.get("valves") or {}

    env = {"__builtins__": _SAFE_BUILTINS, "__name__": "__opendeck_tool__"}
    exec(compile(source, "<opendeck_python_tool>", "exec"), env, env)

    ToolsClass = env.get("Tools")
    if ToolsClass is None:
        raise ValueError("class Tools not found in script.")

    instance = ToolsClass()
    if not hasattr(instance, "valves") and hasattr(ToolsClass, "Valves"):
        try:
            instance.valves = ToolsClass.Valves()
        except Exception:
            pass
    if hasattr(instance, "valves") and isinstance(valves_override, dict):
        for k, v in valves_override.items():
            try:
                setattr(instance.valves, k, v)
            except Exception:
                pass

    fn = getattr(instance, entrypoint, None)
    if not callable(fn):
        raise ValueError(f"Method '{entrypoint}' not found on class Tools.")

    result = _invoke_callable_openwebui(fn, args)
    sys.stdout.write(json.dumps({"ok": True, "result": result, "logs": _TOOL_LOGS}, default=str))

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        sys.stdout.write(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}", "logs": _TOOL_LOGS}))
`;

/**
 * Executes an admin-authored OpenWebUI Python tool inside an isolated Python 3 process.
 * - Uses spawn(..., { shell: false })
 * - Passes code & args exclusively via stdin JSON
 * - Strips all host environment secrets (GEMINI_API_KEY, AUTH_SECRET, S3 credentials)
 * - Provides OpenWebUI shims (pydantic, typing, async/await, __user__, __event_emitter__, SSRF-safe requests/httpx)
 */
export async function executePythonToolIsolated(params: {
  source: string;
  entrypoint: string;
  args: Record<string, unknown>;
  valves?: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<unknown> {
  validatePythonToolSource(params.source);

  const timeoutMs = Math.min(15000, Math.max(1000, params.timeoutMs ?? 8000));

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
      if (stdout.length > 512_000) {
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
        valves: params.valves || {},
      })
    );
    child.stdin.end();
  });
}
