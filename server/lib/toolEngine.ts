import net from 'node:net';

/**
 * Safe recursive-descent math expression evaluator.
 * Supports +, -, *, /, %, ^, parentheses, constants (pi, e), and math functions
 * without ever calling eval() or Function().
 */
export function evaluateMathExpression(input: string): number {
  const expr = input.trim();
  if (!expr || expr.length > 250) {
    throw new Error('Expression must be between 1 and 250 characters.');
  }

  let pos = 0;

  const skipWs = () => {
    while (pos < expr.length && /\s/.test(expr[pos])) pos++;
  };

  const peek = () => {
    skipWs();
    return expr[pos];
  };

  const parseExpression = (): number => {
    let value = parseTerm();
    while (true) {
      const ch = peek();
      if (ch === '+') {
        pos++;
        value += parseTerm();
      } else if (ch === '-') {
        pos++;
        value -= parseTerm();
      } else {
        break;
      }
    }
    return value;
  };

  const parseTerm = (): number => {
    let value = parsePower();
    while (true) {
      const ch = peek();
      if (ch === '*') {
        pos++;
        value *= parsePower();
      } else if (ch === '/') {
        pos++;
        const divisor = parsePower();
        if (divisor === 0) throw new Error('Division by zero');
        value /= divisor;
      } else if (ch === '%') {
        pos++;
        const divisor = parsePower();
        if (divisor === 0) throw new Error('Modulo by zero');
        value %= divisor;
      } else {
        break;
      }
    }
    return value;
  };

  const parsePower = (): number => {
    const base = parseUnary();
    if (peek() === '^') {
      pos++;
      const exponent = parsePower();
      return Math.pow(base, exponent);
    }
    return base;
  };

  const parseUnary = (): number => {
    const ch = peek();
    if (ch === '+') {
      pos++;
      return parseUnary();
    }
    if (ch === '-') {
      pos++;
      return -parseUnary();
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    skipWs();
    const ch = expr[pos];
    if (ch === '(') {
      pos++;
      const val = parseExpression();
      if (peek() !== ')') throw new Error('Missing closing parenthesis');
      pos++;
      return val;
    }

    // Number literal
    if (/[0-9.]/.test(ch || '')) {
      const start = pos;
      let dotCount = 0;
      while (pos < expr.length && /[0-9.]/.test(expr[pos])) {
        if (expr[pos] === '.') dotCount++;
        pos++;
      }
      if (dotCount > 1) throw new Error('Invalid number format');
      const num = Number(expr.slice(start, pos));
      if (!Number.isFinite(num)) throw new Error('Invalid number');
      return num;
    }

    // Identifier (function or constant)
    if (/[a-zA-Z]/.test(ch || '')) {
      const start = pos;
      while (pos < expr.length && /[a-zA-Z0-9_]/.test(expr[pos])) pos++;
      const ident = expr.slice(start, pos).toLowerCase();
      if (ident === 'pi') return Math.PI;
      if (ident === 'e') return Math.E;

      if (peek() !== '(') {
        throw new Error(`Unknown identifier: ${ident}`);
      }
      pos++; // consume '('
      const args: number[] = [];
      if (peek() !== ')') {
        args.push(parseExpression());
        while (peek() === ',') {
          pos++;
          args.push(parseExpression());
        }
      }
      if (peek() !== ')') throw new Error(`Missing ')' for function ${ident}`);
      pos++;

      switch (ident) {
        case 'sqrt':
          if (args.length !== 1 || args[0] < 0) throw new Error('Invalid sqrt argument');
          return Math.sqrt(args[0]);
        case 'abs':
          if (args.length !== 1) throw new Error('Invalid abs argument');
          return Math.abs(args[0]);
        case 'round':
          if (args.length !== 1) throw new Error('Invalid round argument');
          return Math.round(args[0]);
        case 'floor':
          if (args.length !== 1) throw new Error('Invalid floor argument');
          return Math.floor(args[0]);
        case 'ceil':
          if (args.length !== 1) throw new Error('Invalid ceil argument');
          return Math.ceil(args[0]);
        case 'sin':
          if (args.length !== 1) throw new Error('Invalid sin argument');
          return Math.sin(args[0]);
        case 'cos':
          if (args.length !== 1) throw new Error('Invalid cos argument');
          return Math.cos(args[0]);
        case 'log':
          if (args.length !== 1 || args[0] <= 0) throw new Error('Invalid log argument');
          return Math.log(args[0]);
        case 'log10':
          if (args.length !== 1 || args[0] <= 0) throw new Error('Invalid log10 argument');
          return Math.log10(args[0]);
        case 'min':
          if (args.length === 0) throw new Error('min requires arguments');
          return Math.min(...args);
        case 'max':
          if (args.length === 0) throw new Error('max requires arguments');
          return Math.max(...args);
        default:
          throw new Error(`Unsupported function: ${ident}`);
      }
    }

    throw new Error(`Unexpected token at position ${pos}`);
  };

  const result = parseExpression();
  skipWs();
  if (pos < expr.length) {
    throw new Error(`Unexpected trailing input at position ${pos}`);
  }
  if (!Number.isFinite(result)) {
    throw new Error('Calculation produced non-finite value');
  }
  return Number(result.toPrecision(12));
}

export function isPrivateOrBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower === '::' ||
    lower === 'metadata.google.internal' ||
    lower === '169.254.169.254'
  ) {
    return true;
  }

  const ipType = net.isIP(lower);
  if (ipType === 4) {
    const parts = lower.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  } else if (ipType === 6) {
    if (
      lower === '::1' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80') ||
      lower.startsWith('::ffff:127.') ||
      lower.startsWith('::ffff:10.') ||
      lower.startsWith('::ffff:169.254.') ||
      lower.startsWith('::ffff:192.168.')
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Validates external URLs against SSRF.
 * By default requires public https:// or http:// and blocks loopback, private, and cloud metadata addresses.
 */
export function validateSafeExternalUrl(
  rawUrl: string,
  options: { allowLocalhostForOllama?: boolean; requireHttps?: boolean } = {}
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid URL format');
  }

  const allowedProtocols = options.requireHttps ? ['https:'] : ['https:', 'http:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new Error(`Disallowed URL protocol: ${parsed.protocol}`);
  }

  const hostname = parsed.hostname.toLowerCase();
  if (hostname === '169.254.169.254' || hostname === 'metadata.google.internal') {
    throw new Error('Cloud metadata endpoints are blocked');
  }

  if (options.allowLocalhostForOllama) {
    // Allow explicit local Ollama/vLLM daemon on host server (127.0.0.1 / localhost) while blocking cloud metadata
    return parsed;
  }

  if (isPrivateOrBlockedHost(hostname)) {
    throw new Error('Private, loopback, and link-local hosts are not allowed');
  }

  return parsed;
}

export function formatAndValidateJson(rawJson: string): {
  valid: boolean;
  formatted?: string;
  topLevelKeys?: string[];
  error?: string;
} {
  try {
    const parsed = JSON.parse(rawJson);
    const formatted = JSON.stringify(parsed, null, 2);
    const topLevelKeys =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? Object.keys(parsed)
        : undefined;
    return { valid: true, formatted, topLevelKeys };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : 'Invalid JSON syntax',
    };
  }
}
