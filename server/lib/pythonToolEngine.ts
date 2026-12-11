import { spawn } from 'node:child_process';
import { PYTHON_OPENWEBUI_SHIM } from './pythonSandboxShim.ts';
import type { ToolDefinitionRecord, ToolParameterProperty, ToolParametersSchema } from '../types.ts';

export interface ParsedPythonToolMethod {
  name: string;
  description: string;
  parameters: ToolParametersSchema;
  isAsync?: boolean;
}

export interface ParsedPythonTool {
  entrypoint: string;
  availableEntrypoints: string[];
  availableMethods?: ParsedPythonToolMethod[];
  description: string;
  parameters: ToolParametersSchema;
  hasValves: boolean;
  defaultValves?: Record<string, unknown>;
}

export const MAX_PYTHON_SOURCE_LENGTH = 200_000;

export function normalizePythonSource(source: string): string {
  return String(source || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

const BLOCKED_PYTHON_RULES: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern:
      /\b(?:import|from)\s+(?:subprocess|shutil|ctypes|importlib|pty|multiprocessing|signal|builtins|resource|fcntl|termios|pickle|marshal)\b/,
    reason: 'Restricted low-level system module import is not permitted in Python tools.',
  },
  {
    pattern: /(?<!\bdef\s+)(?<![.\w])(__import__|eval|exec|compile|open|breakpoint|globals|locals|delattr)\s*\(/,
    reason: 'Restricted builtin call (eval/exec/open/compile) is not permitted in Python tools.',
  },
  {
    pattern: /__subclasses__|__builtins__|__bases__|__mro__|__globals__|__code__|__closure__|__getattribute__/,
    reason: 'Dunder reflection attributes are blocked in Python tools.',
  },
];

/**
 * Strips Python comments and string literals (preserving newlines) so security pattern checks
 * do not false-positive on docstrings, help text, or SQL/prompt strings.
 */
export function stripPythonCommentsAndStrings(source: string): string {
  const normalized = normalizePythonSource(source);
  let out = '';
  let i = 0;
  const n = normalized.length;

  while (i < n) {
    const ch = normalized[i];
    // Line comment
    if (ch === '#') {
      while (i < n && normalized[i] !== '\n') i++;
      continue;
    }
    // Triple or single quoted strings (ignoring optional f/r/b/u prefix)
    if (ch === '"' || ch === "'") {
      const triple = normalized.slice(i, i + 3);
      if (triple === '"""' || triple === "'''") {
        i += 3;
        while (i < n) {
          if (normalized[i] === '\\') {
            i += 2;
            continue;
          }
          if (normalized.slice(i, i + 3) === triple) {
            i += 3;
            break;
          }
          if (normalized[i] === '\n') out += '\n';
          i++;
        }
        out += ' ';
        continue;
      }
      const quote = ch;
      i++;
      while (i < n) {
        if (normalized[i] === '\\') {
          i += 2;
          continue;
        }
        if (normalized[i] === quote || normalized[i] === '\n') {
          if (normalized[i] === '\n') out += '\n';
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
  const normalized = normalizePythonSource(source);
  const trimmed = normalized.trim();
  if (!trimmed) {
    throw new Error('Python tool code cannot be empty.');
  }
  if (trimmed.length > MAX_PYTHON_SOURCE_LENGTH) {
    throw new Error('Python tool source exceeds 200KB limit.');
  }

  const codeOnly = stripPythonCommentsAndStrings(normalized);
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
  const normalized = normalizePythonSource(source);
  const lines = normalized.split('\n');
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

  const lineStarts: number[] = [];
  let pos = 0;
  for (const l of lines) {
    lineStarts.push(pos);
    pos += l.length + 1;
  }

  let methodIndent: number | null = null;
  let activeTripleQuote: '"""' | "'''" | null = null;
  const methods: ExtractedMethod[] = [];

  for (let i = toolsClassLineIdx + 1; i < lines.length; i++) {
    const line = lines[i];

    // Skip lines inside multiline triple-quoted strings (e.g. embedded Plotly HTML at column 0)
    if (activeTripleQuote !== null) {
      let scan = 0;
      while (scan < line.length) {
        if (line[scan] === '\\') {
          scan += 2;
          continue;
        }
        if (line.slice(scan, scan + 3) === activeTripleQuote) {
          activeTripleQuote = null;
          scan += 3;
          break;
        }
        scan++;
      }
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // Check if this line opens an unclosed triple-quoted string before inspecting indentation breaks
    const updateTripleQuoteState = (srcLine: string) => {
      let idx = 0;
      let inSingle: '"' | "'" | null = null;
      while (idx < srcLine.length) {
        const c = srcLine[idx];
        if (c === '\\') {
          idx += 2;
          continue;
        }
        if (inSingle) {
          if (c === inSingle) inSingle = null;
          idx++;
          continue;
        }
        if (activeTripleQuote) {
          if (srcLine.slice(idx, idx + 3) === activeTripleQuote) {
            activeTripleQuote = null;
            idx += 3;
            continue;
          }
          idx++;
          continue;
        }
        if (c === '#') break;
        const tri = srcLine.slice(idx, idx + 3);
        if (tri === '"""' || tri === "'''") {
          activeTripleQuote = tri;
          idx += 3;
          continue;
        }
        if (c === '"' || c === "'") {
          inSingle = c;
        }
        idx++;
      }
    };

    const indent = (line.match(/^([ \t]*)/)?.[1] || '').replace(/\t/g, '    ').length;
    if (indent <= toolsClassIndent) {
      break;
    }

    if (methodIndent === null) {
      if (/^(?:async\s+)?def\s+/.test(trimmed) || /^class\s+/.test(trimmed) || trimmed.startsWith('@')) {
        methodIndent = indent;
      } else {
        updateTripleQuoteState(line);
        continue;
      }
    }

    if (indent !== methodIndent) {
      updateTripleQuoteState(line);
      continue;
    }

    const defMatch = trimmed.match(/^(?:async\s+)?def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/);
    if (!defMatch) {
      updateTripleQuoteState(line);
      continue;
    }

    const methodName = defMatch[1];
    const openParenOffset = lineStarts[i] + line.indexOf('(');

    let depth = 0;
    let quote: string | null = null;
    let closeParenOffset = -1;
    let p = openParenOffset;

    while (p < normalized.length) {
      const ch = normalized[p];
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
        while (p < normalized.length && normalized[p] !== '\n') p++;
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

    let headerEnd = closeParenOffset + 1;
    let bDepth = 0;
    let q: string | null = null;
    while (headerEnd < normalized.length) {
      const ch = normalized[headerEnd];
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

    while (i + 1 < lines.length && lineStarts[i + 1] < headerEnd) {
      i++;
    }

    if (methodName.startsWith('_')) continue;

    methods.push({
      name: methodName,
      rawParams: normalized.slice(openParenOffset + 1, closeParenOffset),
      bodyStart: headerEnd,
    });
  }

  return methods;
}

function parseDocstringParamDescriptions(docstring: string): Record<string, string> {
  const descMap: Record<string, string> = {};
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

function buildMethodMetadata(
  normalized: string,
  method: ExtractedMethod
): ParsedPythonToolMethod {
  const afterDef = normalized.slice(method.bodyStart, method.bodyStart + 1800);
  const docMatch = afterDef.match(/^\s*(?:"""([\s\S]*?)"""|'''([\s\S]*?)''')/);
  const rawDocstring = docMatch?.[1] || docMatch?.[2] || '';
  const docParamMap = rawDocstring ? parseDocstringParamDescriptions(rawDocstring) : {};

  const summaryDoc = rawDocstring
    .split(/\n\s*(?::param\b|:return\b|Args:|Returns:|Raises:)/)[0]
    .replace(/\s+/g, ' ')
    .trim();
  const description = (summaryDoc || `Execute Python tool ${method.name}`).slice(0, 320);

  const properties: Record<string, ToolParameterProperty> = {};
  const required: string[] = [];

  const rawList = splitTopLevelParams(method.rawParams);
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
    name: method.name,
    description,
    parameters: {
      type: 'object',
      properties,
      required,
    },
  };
}

/**
 * Extracts metadata and JSON schemas for ALL public methods defined on `class Tools:`
 * (matching OpenWebUI's multi-method toolpack behavior).
 */
export function parseAllOpenWebUIPythonToolMethods(source: string): ParsedPythonToolMethod[] {
  const normalized = normalizePythonSource(source);
  const methods = extractToolsClassMethods(normalized);
  return methods.map((m) => buildMethodMetadata(normalized, m));
}

/**
 * Expands multi-method OpenWebUI Python `class Tools:` records into one callable
 * ToolDefinitionRecord per public method (e.g. `analyze_market`, `render_smart_chart`)
 * so LLMs can invoke every method in a toolpack just like in OpenWebUI.
 */
export function expandToolsForModelExecution(
  tools: ToolDefinitionRecord[]
): ToolDefinitionRecord[] {
  const expanded: ToolDefinitionRecord[] = [];
  const usedNames = new Set<string>();

  const claimUniqueName = (preferred: string, fallbackPrefix: string): string => {
    const clean = preferred.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'tool';
    if (!usedNames.has(clean)) {
      usedNames.add(clean);
      return clean;
    }
    const prefixed = `${fallbackPrefix}_${clean}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    if (!usedNames.has(prefixed)) {
      usedNames.add(prefixed);
      return prefixed;
    }
    let idx = 2;
    while (idx < 99) {
      const candidate = `${prefixed.slice(0, 60)}_${idx}`;
      if (!usedNames.has(candidate)) {
        usedNames.add(candidate);
        return candidate;
      }
      idx++;
    }
    return prefixed;
  };

  for (const tool of tools) {
    if (tool.kind !== 'python' || !tool.pythonCode?.trim()) {
      usedNames.add(tool.name);
      expanded.push(tool);
      continue;
    }

    let methods: ParsedPythonToolMethod[] = [];
    try {
      methods = parseAllOpenWebUIPythonToolMethods(tool.pythonCode);
    } catch {
      methods = [];
    }

    if (methods.length <= 1) {
      usedNames.add(tool.name);
      expanded.push(tool);
      continue;
    }

    for (const method of methods) {
      const fnName = claimUniqueName(method.name, tool.name);
      const descPrefix = tool.name && tool.name !== method.name ? `[${tool.name}] ` : '';
      expanded.push({
        ...tool,
        name: fnName,
        pythonEntrypoint: method.name,
        description: `${descPrefix}${method.description}`.slice(0, 380),
        parameters: method.parameters,
      });
    }
  }

  return expanded;
}

/**
 * Parses an OpenWebUI-compatible Python `class Tools:` definition to extract
 * callable method names, docstring description, Valves metadata, and JSON Schema parameters.
 */
export function parseOpenWebUIPythonTool(
  source: string,
  preferredEntrypoint?: string
): ParsedPythonTool {
  const normalized = normalizePythonSource(source);
  validatePythonToolSource(normalized);

  const methods = extractToolsClassMethods(normalized);
  if (methods.length === 0) {
    throw new Error(
      'No public method found inside `class Tools:`. Define at least one `def my_tool(self, ...):` or `async def my_tool(self, ...):` method.'
    );
  }

  const allMeta = methods.map((m) => buildMethodMetadata(normalized, m));
  const chosenMeta =
    (preferredEntrypoint && allMeta.find((m) => m.name === preferredEntrypoint)) || allMeta[0];

  return {
    entrypoint: chosenMeta.name,
    availableEntrypoints: allMeta.map((m) => m.name),
    availableMethods: allMeta,
    description: chosenMeta.description,
    parameters: chosenMeta.parameters,
    hasValves: /\bclass\s+(?:User)?Valves\b/.test(normalized),
  };
}

const PYTHON_PREFLIGHT_VALIDATOR = `
${PYTHON_OPENWEBUI_SHIM}
import ast

def _is_type_checking_guard(test_node):
    if isinstance(test_node, ast.Name) and test_node.id == "TYPE_CHECKING":
        return True
    if isinstance(test_node, ast.Attribute) and test_node.attr == "TYPE_CHECKING":
        return True
    return False

def _collect_required_imports(tree):
    missing = []
    blocked = []
    def visit(node, in_try_import):
        if isinstance(node, ast.If) and _is_type_checking_guard(node.test):
            for child in node.orelse:
                visit(child, in_try_import)
            return
        if isinstance(node, ast.Try):
            handles_import_err = any(
                h.type is None
                or (isinstance(h.type, ast.Name) and h.type.id in ("ImportError", "ModuleNotFoundError", "Exception"))
                or (isinstance(h.type, ast.Tuple) and any(isinstance(e, ast.Name) and e.id in ("ImportError", "ModuleNotFoundError", "Exception") for e in h.type.elts))
                for h in node.handlers
            )
            for child in node.body:
                visit(child, in_try_import or handles_import_err)
            for h in node.handlers:
                for child in h.body:
                    visit(child, in_try_import)
            for child in node.orelse + node.finalbody:
                visit(child, in_try_import)
            return
        if isinstance(node, ast.Import) and not in_try_import:
            for alias in node.names:
                mod = alias.name
                if _is_blocked_module_name(mod):
                    blocked.append((mod, node.lineno))
                elif not _is_module_available(mod):
                    missing.append((mod, node.lineno))
        elif isinstance(node, ast.ImportFrom) and not in_try_import and node.module:
            mod = node.module
            if _is_blocked_module_name(mod):
                blocked.append((mod, node.lineno))
            elif not _is_module_available(mod):
                missing.append((mod, node.lineno))
        for child in ast.iter_child_nodes(node):
            visit(child, in_try_import)
    visit(tree, False)
    return blocked, missing

def _map_ast_annotation_type(ann_node):
    if ann_node is None:
        return "string", ""
    try:
        raw = ast.unparse(ann_node)
    except Exception:
        raw = ""
    low = raw.lower().strip()
    if low.startswith("optional[") and low.endswith("]"):
        low = low[9:-1].strip()
    low = low.replace("| none", "").replace("none |", "").strip()
    if low in ("int", "float", "number"):
        return "number", raw
    if low in ("bool", "boolean"):
        return "boolean", raw
    if low.startswith(("list", "sequence", "tuple", "set")) or low == "array":
        return "array", raw
    if low.startswith(("dict", "mapping")) or low == "object":
        return "object", raw
    return "string", raw

def _extract_tools_ast_meta(tree, preferred_entrypoint):
    tools_node = None
    for n in tree.body:
        if isinstance(n, ast.ClassDef) and n.name == "Tools":
            tools_node = n
    if tools_node is None:
        for n in ast.walk(tree):
            if isinstance(n, ast.ClassDef) and n.name == "Tools":
                tools_node = n
                break
    if tools_node is None:
        return None
    methods = [
        item for item in tools_node.body
        if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)) and not item.name.startswith("_")
    ]
    if not methods:
        return {"entrypoints": [], "hasValves": any(isinstance(i, ast.ClassDef) and "Valves" in i.name for i in tools_node.body)}
    chosen = next((m for m in methods if preferred_entrypoint and m.name == preferred_entrypoint), methods[0])
    doc = ast.get_docstring(chosen) or ""
    summary = re.split(r"\\n\\s*(?::param\\b|:return\\b|Args:|Returns:|Raises:)", doc)[0]
    summary = re.sub(r"\\s+", " ", summary).strip() or f"Execute Python tool {chosen.name}"

    pos_args = list(chosen.args.posonlyargs) + list(chosen.args.args)
    defaults = [None] * (len(pos_args) - len(chosen.args.defaults)) + list(chosen.args.defaults)
    properties = {}
    required = []

    for arg_node, def_node in zip(pos_args, defaults):
        name = arg_node.arg
        if name == "self" or name.startswith("__"):
            continue
        json_type, raw_type = _map_ast_annotation_type(arg_node.annotation)
        desc = f"Parameter {name}" + (f" ({raw_type})" if raw_type else "")
        properties[name] = {"type": json_type, "description": desc[:240]}
        if def_node is None:
            required.append(name)

    for arg_node, def_node in zip(chosen.args.kwonlyargs, chosen.args.kw_defaults):
        name = arg_node.arg
        if name.startswith("__"):
            continue
        json_type, raw_type = _map_ast_annotation_type(arg_node.annotation)
        desc = f"Parameter {name}" + (f" ({raw_type})" if raw_type else "")
        properties[name] = {"type": json_type, "description": desc[:240]}
        if def_node is None:
            required.append(name)

    return {
        "entrypoint": chosen.name,
        "availableEntrypoints": [m.name for m in methods],
        "description": summary[:320],
        "parameters": {"type": "object", "properties": properties, "required": required},
        "hasValves": any(isinstance(i, ast.ClassDef) and "Valves" in i.name for i in tools_node.body),
    }

def main():
    payload = json.loads(_host_sys.stdin.read() or "{}")
    source = payload["source"]
    preferred = payload.get("preferredEntrypoint")
    try:
        compile(source, "<opendeck_python_tool>", "exec")
        tree = ast.parse(source)
    except SyntaxError as se:
        lines = source.splitlines()
        total_lines = len(lines)
        line_hint = (se.text or "").strip()
        msg = f"Python SyntaxError at line {se.lineno} of {total_lines}: {se.msg}"
        if line_hint:
            msg += f" (near '{line_hint[:80]}')"
        if lines and se.lineno:
            start_ln = max(1, se.lineno - 2)
            end_ln = min(total_lines, se.lineno + 1)
            snippet = " | ".join(f"L{ln}: {lines[ln - 1].rstrip()[:80]}" for ln in range(start_ln, end_ln + 1))
            if snippet:
                msg += f" [{snippet}]"
        if "expected 'except' or 'finally'" in str(se.msg):
            msg += ". Check if your pasted script was truncated or has an unclosed try block."
        _host_sys.stdout.write(json.dumps({"ok": False, "error": msg}))
        return

    blocked, missing = _collect_required_imports(tree)
    if blocked:
        mod_name, ln = blocked[0]
        _host_sys.stdout.write(json.dumps({"ok": False, "error": f"Blocked import at line {ln}: Module '{mod_name}' is not permitted in the isolated Python sandbox."}))
        return
    if missing:
        mod_name, ln = missing[0]
        _host_sys.stdout.write(json.dumps({"ok": False, "error": f"ImportError at line {ln}: Module '{mod_name}' is not available in the isolated Python sandbox."}))
        return

    ast_meta = _extract_tools_ast_meta(tree, preferred)
    if ast_meta is None:
        _host_sys.stdout.write(json.dumps({"ok": False, "error": "OpenWebUI Python tools must define a 'class Tools:' class."}))
        return
    if not ast_meta.get("availableEntrypoints"):
        _host_sys.stdout.write(json.dumps({"ok": False, "error": "No public method found inside class Tools. Define at least one def my_tool(self, ...) or async def my_tool(self, ...) method."}))
        return

    env = _prepare_sandbox_namespace("__opendeck_tool_check__")
    exec(compile(source, "<opendeck_python_tool>", "exec"), env, env)
    ToolsClass = env.get("Tools")
    default_valves = {}
    if ToolsClass is not None and hasattr(ToolsClass, "Valves"):
        try:
            v = ToolsClass.Valves()
            if hasattr(v, "model_dump"):
                default_valves = v.model_dump()
            elif hasattr(v, "__dict__"):
                default_valves = dict(v.__dict__)
        except Exception:
            pass
    _host_sys.stdout.write(json.dumps({"ok": True, "defaultValves": default_valves, "meta": ast_meta}, default=str))

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        _host_sys.stdout.write(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}"}))
`;

/**
 * Validates Python syntax, sandbox imports, and class instantiation using python3 -I
 * so broken/truncated pastes or unsupported imports fail loudly on Inspect / Save.
 */
export async function inspectAndValidatePythonTool(
  source: string,
  preferredEntrypoint?: string
): Promise<ParsedPythonTool> {
  const normalized = normalizePythonSource(source);
  validatePythonToolSource(normalized);

  let tsFallback: ParsedPythonTool | null = null;
  try {
    tsFallback = parseOpenWebUIPythonTool(normalized, preferredEntrypoint);
  } catch {
    // Allow AST preflight validator below to surface exact SyntaxError / ImportError or extract complex decorated methods
  }

  const checkResult = await new Promise<{
    ok: boolean;
    error?: string;
    defaultValves?: Record<string, unknown>;
    meta?: ParsedPythonTool;
  }>((resolve, reject) => {
    const child = spawn('python3', ['-I', '-c', PYTHON_PREFLIGHT_VALIDATOR], {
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
        reject(new Error('Python validation timed out.'));
      }
    }, 6000);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Failed to run python3 validator: ${err.message}`));
      }
    });
    child.on('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const trimmed = stdout.trim();
      if (!trimmed) {
        reject(new Error(stderr.trim() || 'Python validation produced no output.'));
        return;
      }
      try {
        resolve(JSON.parse(trimmed));
      } catch {
        reject(new Error(`Invalid validator output: ${trimmed.slice(0, 240)}`));
      }
    });

    child.stdin.write(JSON.stringify({ source: normalized, preferredEntrypoint }));
    child.stdin.end();
  });

  if (!checkResult.ok) {
    throw new Error(checkResult.error || 'Invalid OpenWebUI Python tool script.');
  }

  const baseMeta = checkResult.meta || tsFallback;
  if (!baseMeta) {
    throw new Error('Could not extract Tools entrypoint metadata.');
  }

  return {
    entrypoint: baseMeta.entrypoint,
    availableEntrypoints: baseMeta.availableEntrypoints,
    availableMethods: tsFallback?.availableMethods,
    description: tsFallback?.description && tsFallback.description !== `Execute Python tool ${baseMeta.entrypoint}`
      ? tsFallback.description
      : baseMeta.description,
    parameters:
      tsFallback && Object.keys(tsFallback.parameters.properties).length >= Object.keys(baseMeta.parameters.properties).length
        ? tsFallback.parameters
        : baseMeta.parameters,
    hasValves: baseMeta.hasValves,
    defaultValves: checkResult.defaultValves || {},
  };
}

const PYTHON_SANDBOX_RUNNER = `
${PYTHON_OPENWEBUI_SHIM}

def _resolve_tool_callable(ToolsClass, instance, entrypoint):
    fn = getattr(instance, entrypoint, None) if entrypoint else None
    if callable(fn) and not isinstance(fn, type):
        return fn
    public_methods = []
    for name in dir(instance):
        if name.startswith("_"):
            continue
        cls_attr = getattr(ToolsClass, name, None)
        if isinstance(cls_attr, type):
            continue
        val = getattr(instance, name, None)
        if callable(val):
            public_methods.append(name)
    if entrypoint:
        ep_low = entrypoint.lower()
        for m in public_methods:
            if m.lower() == ep_low:
                return getattr(instance, m)
    if len(public_methods) == 1:
        return getattr(instance, public_methods[0])
    if entrypoint:
        ep_low = entrypoint.lower()
        partial = [m for m in public_methods if ep_low in m.lower() or m.lower() in ep_low]
        if len(partial) == 1:
            return getattr(instance, partial[0])
    avail = ", ".join(public_methods) if public_methods else "none"
    raise ValueError(f"Method '{entrypoint}' not found on class Tools. Available methods: [{avail}]")

def main():
    payload = json.loads(_host_sys.stdin.read() or "{}")
    source = payload["source"]
    entrypoint = payload["entrypoint"]
    args = payload.get("args") or {}
    valves_override = payload.get("valves") or {}

    env = _prepare_sandbox_namespace("__opendeck_tool__")
    try:
        code_obj = compile(source, "<opendeck_python_tool>", "exec")
    except SyntaxError as se:
        lines = source.splitlines()
        total_lines = len(lines)
        hint = (se.text or "").strip()
        msg = f"{se.msg} (line {se.lineno} of {total_lines})"
        if hint:
            msg += f" near '{hint[:80]}'"
        if lines and se.lineno:
            start_ln = max(1, se.lineno - 2)
            end_ln = min(total_lines, se.lineno + 1)
            snippet = " | ".join(f"L{ln}: {lines[ln - 1].rstrip()[:80]}" for ln in range(start_ln, end_ln + 1))
            if snippet:
                msg += f" [{snippet}]"
        if "expected 'except' or 'finally'" in str(se.msg):
            msg += " — stored script appears truncated or has an unclosed try block; edit & re-upload the full .py/.json tool."
        raise SyntaxError(msg)
    exec(code_obj, env, env)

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

    fn = _resolve_tool_callable(ToolsClass, instance, entrypoint)
    result = _serialize_tool_result(_invoke_callable_openwebui(fn, args))
    _host_sys.stdout.write(json.dumps({"ok": True, "result": result, "logs": _TOOL_LOGS}, default=str))

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        _host_sys.stdout.write(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}", "logs": _TOOL_LOGS}))
`;

/**
 * Executes an admin-authored OpenWebUI Python tool inside an isolated Python 3 process.
 * - Uses spawn(..., { shell: false })
 * - Passes code & args exclusively via stdin JSON
 * - Strips all host environment secrets (GEMINI_API_KEY, AUTH_SECRET, S3 credentials)
 * - Provides OpenWebUI shims (__future__, warnings, logging, dataclasses, pydantic, typing, async/await, __user__, __event_emitter__, SSRF-safe requests/httpx/aiohttp)
 */
export async function executePythonToolIsolated(params: {
  source: string;
  entrypoint: string;
  args: Record<string, unknown>;
  valves?: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<unknown> {
  const normalized = normalizePythonSource(params.source);
  validatePythonToolSource(normalized);

  const timeoutMs = Math.min(45000, Math.max(1000, params.timeoutMs ?? 25000));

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
      if (stdout.length > 4_194_304) {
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
        source: normalized,
        entrypoint: params.entrypoint,
        args: params.args,
        valves: params.valves || {},
      })
    );
    child.stdin.end();
  });
}
