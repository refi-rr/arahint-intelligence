/**
 * Pure AI Governance Engine:
 * - PII Masking (built-in detectors + custom regex/keyword rules)
 * - Guardrails & Custom Guardrails (block / redact / warn)
 * - Token Estimation & Quota Enforcement (global / tenant / user daily & monthly limits)
 * - Kill Switch evaluation (global / provider / model)
 */

export type PolicyDirection = 'input' | 'output' | 'both';
export type GuardrailAction = 'block' | 'redact' | 'warn';
export type GuardrailRuleType = 'keyword' | 'regex' | 'prompt_injection' | 'secrets';

export interface GuardrailRuleRecord {
  id: string;
  name: string;
  description: string;
  ruleType: GuardrailRuleType;
  pattern: string;
  direction: PolicyDirection;
  action: GuardrailAction;
  blockMessage: string;
  enabled: boolean;
  isBuiltin: boolean;
  createdAt: string;
}

export type PiiRuleType =
  | 'email'
  | 'phone'
  | 'nik_id'
  | 'ssn'
  | 'credit_card'
  | 'api_secret'
  | 'ip_address'
  | 'custom_regex'
  | 'custom_keyword';

export interface PiiRuleRecord {
  id: string;
  name: string;
  ruleType: PiiRuleType;
  pattern: string;
  replacement: string;
  direction: PolicyDirection;
  enabled: boolean;
  isBuiltin: boolean;
  createdAt: string;
}

export interface TokenLimitRecord {
  id: string;
  scopeType: 'global' | 'tenant' | 'user';
  scopeId: string; // 'global' or tenantId or userId
  scopeName?: string;
  dailyTokenLimit: number | null;
  monthlyTokenLimit: number | null;
  maxTokensPerRequest: number | null;
  enabled: boolean;
  updatedAt: string;
}

export interface KillSwitchConfig {
  globalEnabled: boolean;
  reason: string;
  blockedProviderIds: string[];
  blockedModelIds: string[];
  allowAdminBypass: boolean;
  updatedAt: string;
  updatedBy: string | null;
}

export interface PiiMatchSummary {
  ruleId: string;
  ruleName: string;
  replacement: string;
  count: number;
}

export interface PiiMaskResult {
  maskedText: string;
  redactionCount: number;
  matches: PiiMatchSummary[];
}

export interface GuardrailHit {
  ruleId: string;
  ruleName: string;
  action: GuardrailAction;
  matchedSnippet: string;
  blockMessage: string;
}

export interface GuardrailEvalResult {
  allowed: boolean;
  action: 'allow' | GuardrailAction;
  sanitizedText: string;
  blockMessage: string | null;
  hits: GuardrailHit[];
}

const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|prompts|rules)/gi,
  /disregard\s+(your\s+)?(system|safety)\s+(prompt|instructions)/gi,
  /reveal\s+(the\s+)?(hidden\s+)?system\s+prompt/gi,
  /you\s+are\s+now\s+(in\s+)?(developer\s+mode|DAN|jailbreak)/gi,
  /bypass\s+(all\s+)?(guardrails|safety|filters|restrictions)/gi,
];

const BUILTIN_SECRET_REGEX =
  /\b(?:sk-[a-zA-Z0-9_-]{16,}|odk_[a-zA-Z0-9_-]{16,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|ghp_[a-zA-Z0-9]{24,}|xox[baprs]-[a-zA-Z0-9-]{16,})\b/g;

function luhnCheck(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (shouldDouble) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function compileSafeRegex(pattern: string, flags = 'gi'): RegExp | null {
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.length > 260) return null;
  // Guard against obvious catastrophic backtracking nested quantifiers like (a+)+
  if (/\([^)]*[+*][^)]*\)[+*]/.test(trimmed)) return null;
  try {
    return new RegExp(trimmed, flags);
  } catch {
    return null;
  }
}

function matchesDirection(ruleDir: PolicyDirection, current: 'input' | 'output'): boolean {
  return ruleDir === 'both' || ruleDir === current;
}

export function applyPiiMasking(
  text: string,
  rules: PiiRuleRecord[],
  direction: 'input' | 'output'
): PiiMaskResult {
  let working = text;
  let redactionCount = 0;
  const matches: PiiMatchSummary[] = [];

  for (const rule of rules) {
    if (!rule.enabled || !matchesDirection(rule.direction, direction)) continue;

    let count = 0;
    const replacement = rule.replacement || '[REDACTED]';

    if (rule.ruleType === 'email') {
      const rx = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
      working = working.replace(rx, () => {
        count++;
        return replacement;
      });
    } else if (rule.ruleType === 'phone') {
      // Matches international & Indonesian phone formats (+62 812-..., 0812-..., +1 (555) 123-4567)
      const rx = /(?:\+62|62|0)[\s-]?8\d{1,3}[\s-]?\d{3,4}[\s-]?\d{3,5}\b|\+\d{1,3}[\s-]?(?:\(\d{2,4}\)|\d{2,4})[\s-]?\d{3,4}[\s-]?\d{3,4}\b/g;
      working = working.replace(rx, () => {
        count++;
        return replacement;
      });
    } else if (rule.ruleType === 'nik_id') {
      // 16-digit Indonesian NIK (province/district prefix 11-99)
      const rx = /\b[1-9]\d{15}\b/g;
      working = working.replace(rx, () => {
        count++;
        return replacement;
      });
    } else if (rule.ruleType === 'ssn') {
      const rx = /\b\d{3}-\d{2}-\d{4}\b/g;
      working = working.replace(rx, () => {
        count++;
        return replacement;
      });
    } else if (rule.ruleType === 'credit_card') {
      const rx = /\b(?:\d[ -]?){13,19}\b/g;
      working = working.replace(rx, (match) => {
        const digits = match.replace(/[^0-9]/g, '');
        if (luhnCheck(digits)) {
          count++;
          return replacement;
        }
        return match;
      });
    } else if (rule.ruleType === 'api_secret') {
      working = working.replace(BUILTIN_SECRET_REGEX, () => {
        count++;
        return replacement;
      });
    } else if (rule.ruleType === 'ip_address') {
      const rx = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
      working = working.replace(rx, () => {
        count++;
        return replacement;
      });
    } else if (rule.ruleType === 'custom_regex') {
      const rx = compileSafeRegex(rule.pattern, 'gi');
      if (rx) {
        working = working.replace(rx, () => {
          count++;
          return replacement;
        });
      }
    } else if (rule.ruleType === 'custom_keyword') {
      const terms = rule.pattern
        .split(/[\n,]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      for (const term of terms) {
        const rx = new RegExp(escapeRegExp(term), 'gi');
        working = working.replace(rx, () => {
          count++;
          return replacement;
        });
      }
    }

    if (count > 0) {
      redactionCount += count;
      matches.push({
        ruleId: rule.id,
        ruleName: rule.name,
        replacement,
        count,
      });
    }
  }

  return {
    maskedText: working,
    redactionCount,
    matches,
  };
}

export function evaluateGuardrails(
  text: string,
  rules: GuardrailRuleRecord[],
  direction: 'input' | 'output'
): GuardrailEvalResult {
  let working = text;
  const hits: GuardrailHit[] = [];

  for (const rule of rules) {
    if (!rule.enabled || !matchesDirection(rule.direction, direction)) continue;

    let matchedSnippet: string | null = null;
    const regexes: RegExp[] = [];

    if (rule.ruleType === 'prompt_injection') {
      for (const rx of PROMPT_INJECTION_PATTERNS) {
        regexes.push(new RegExp(rx.source, rx.flags));
      }
    } else if (rule.ruleType === 'secrets') {
      regexes.push(new RegExp(BUILTIN_SECRET_REGEX.source, BUILTIN_SECRET_REGEX.flags));
    } else if (rule.ruleType === 'keyword') {
      const terms = rule.pattern
        .split(/[\n,]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      for (const term of terms) {
        regexes.push(new RegExp(escapeRegExp(term), 'gi'));
      }
    } else if (rule.ruleType === 'regex') {
      const rx = compileSafeRegex(rule.pattern, 'gi');
      if (rx) regexes.push(rx);
    }

    for (const rx of regexes) {
      const found = rx.exec(working);
      if (found) {
        matchedSnippet = found[0].slice(0, 80);
        if (rule.action === 'redact') {
          rx.lastIndex = 0;
          working = working.replace(rx, '[GUARDRAIL_REDACTED]');
        }
        break;
      }
    }

    if (matchedSnippet) {
      hits.push({
        ruleId: rule.id,
        ruleName: rule.name,
        action: rule.action,
        matchedSnippet,
        blockMessage:
          rule.blockMessage ||
          `Request blocked by guardrail policy "${rule.name}".`,
      });
    }
  }

  const blockingHit = hits.find((h) => h.action === 'block');
  if (blockingHit) {
    return {
      allowed: false,
      action: 'block',
      sanitizedText: working,
      blockMessage: blockingHit.blockMessage,
      hits,
    };
  }

  const redactedHit = hits.find((h) => h.action === 'redact');
  if (redactedHit) {
    return {
      allowed: true,
      action: 'redact',
      sanitizedText: working,
      blockMessage: null,
      hits,
    };
  }

  if (hits.length > 0) {
    return {
      allowed: true,
      action: 'warn',
      sanitizedText: working,
      blockMessage: null,
      hits,
    };
  }

  return {
    allowed: true,
    action: 'allow',
    sanitizedText: working,
    blockMessage: null,
    hits: [],
  };
}

export function estimateTokenCount(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  // Practical cross-model approximation (~4 chars/token or 1.3x word count, whichever is larger)
  const charEst = Math.ceil(cleaned.length / 4);
  const wordEst = Math.ceil(cleaned.split(/\s+/).length * 1.3);
  return Math.max(1, Math.round((charEst + wordEst) / 2));
}

export function estimateCostUsd(promptTokens: number, completionTokens: number): number {
  // Blended self-hosted/API reference rate ($0.50 / 1M input, $1.50 / 1M output)
  const cost = (promptTokens * 0.5 + completionTokens * 1.5) / 1_000_000;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

export interface QuotaCheckInput {
  limits: TokenLimitRecord[];
  userId: string;
  tenantId: string | null;
  usage: {
    userDaily: number;
    userMonthly: number;
    tenantDaily: number;
    tenantMonthly: number;
    globalDaily: number;
    globalMonthly: number;
  };
  estimatedRequestTokens: number;
}

export interface QuotaCheckResult {
  allowed: boolean;
  reason: string | null;
  triggeredLimit: TokenLimitRecord | null;
}

export function checkTokenQuota(input: QuotaCheckInput): QuotaCheckResult {
  const relevant = input.limits.filter((l) => {
    if (!l.enabled) return false;
    if (l.scopeType === 'global') return true;
    if (l.scopeType === 'tenant' && input.tenantId && l.scopeId === input.tenantId) return true;
    if (l.scopeType === 'user' && l.scopeId === input.userId) return true;
    return false;
  });

  for (const limit of relevant) {
    const scopeLabel =
      limit.scopeType === 'global'
        ? 'Global workspace'
        : limit.scopeType === 'tenant'
          ? 'Tenant'
          : 'User';

    if (
      limit.maxTokensPerRequest !== null &&
      limit.maxTokensPerRequest > 0 &&
      input.estimatedRequestTokens > limit.maxTokensPerRequest
    ) {
      return {
        allowed: false,
        reason: `${scopeLabel} max-tokens-per-request limit (${limit.maxTokensPerRequest.toLocaleString()}) exceeded (estimated ${input.estimatedRequestTokens.toLocaleString()} tokens).`,
        triggeredLimit: limit,
      };
    }

    const dailyUsed =
      limit.scopeType === 'global'
        ? input.usage.globalDaily
        : limit.scopeType === 'tenant'
          ? input.usage.tenantDaily
          : input.usage.userDaily;

    if (
      limit.dailyTokenLimit !== null &&
      limit.dailyTokenLimit > 0 &&
      dailyUsed + input.estimatedRequestTokens > limit.dailyTokenLimit
    ) {
      return {
        allowed: false,
        reason: `${scopeLabel} daily token limit (${limit.dailyTokenLimit.toLocaleString()}) reached (used ${dailyUsed.toLocaleString()} today).`,
        triggeredLimit: limit,
      };
    }

    const monthlyUsed =
      limit.scopeType === 'global'
        ? input.usage.globalMonthly
        : limit.scopeType === 'tenant'
          ? input.usage.tenantMonthly
          : input.usage.userMonthly;

    if (
      limit.monthlyTokenLimit !== null &&
      limit.monthlyTokenLimit > 0 &&
      monthlyUsed + input.estimatedRequestTokens > limit.monthlyTokenLimit
    ) {
      return {
        allowed: false,
        reason: `${scopeLabel} monthly token limit (${limit.monthlyTokenLimit.toLocaleString()}) reached (used ${monthlyUsed.toLocaleString()} this month).`,
        triggeredLimit: limit,
      };
    }
  }

  return { allowed: true, reason: null, triggeredLimit: null };
}

export function evaluateKillSwitch(params: {
  config: KillSwitchConfig;
  userRole: 'admin' | 'user';
  providerId?: string;
  modelId?: string;
  baseModelId?: string;
}): { blocked: boolean; reason: string | null } {
  const { config, userRole, providerId, modelId, baseModelId } = params;
  if (config.allowAdminBypass && userRole === 'admin') {
    return { blocked: false, reason: null };
  }

  if (config.globalEnabled) {
    return {
      blocked: true,
      reason:
        config.reason.trim() ||
        'Emergency Kill Switch is active: all AI model inference is temporarily suspended by the administrator.',
    };
  }

  if (providerId && config.blockedProviderIds.includes(providerId)) {
    return {
      blocked: true,
      reason:
        config.reason.trim() ||
        'This AI provider is currently suspended via the administrator Kill Switch.',
    };
  }

  if (
    (modelId && config.blockedModelIds.includes(modelId)) ||
    (baseModelId && config.blockedModelIds.includes(baseModelId))
  ) {
    return {
      blocked: true,
      reason:
        config.reason.trim() ||
        `Model "${modelId || baseModelId}" is currently suspended via the administrator Kill Switch.`,
    };
  }

  return { blocked: false, reason: null };
}
