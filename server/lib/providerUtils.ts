import type { ProviderType } from '../types.ts';

/**
 * Pure helpers for normalizing multi-provider URLs, candidate model-discovery URLs,
 * parsing upstream model catalog payloads, and formatting model profile slugs.
 */

export function parseModelIdsInput(input: string | string[]): string[] {
  const rawList = Array.isArray(input) ? input : input.split(/[\n,]+/);
  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of rawList) {
    const cleaned = item.trim();
    if (!cleaned || cleaned.length > 160) continue;
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      result.push(cleaned);
    }
  }

  return result;
}

export function normalizeProviderBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/\/+$/, '');
  }
  const isLocalHost =
    /^(localhost|127\.0\.0\.1|0\.0\.0\.0|host\.docker\.internal|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+)(:\d+)?(\/|$)/i.test(
      trimmed
    );
  const scheme = isLocalHost ? 'http://' : 'https://';
  return `${scheme}${trimmed}`.replace(/\/+$/, '');
}

export function slugifyModelProfileId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+/g, '-')
    .replace(/[-_.]+$/, '')
    .slice(0, 62);
  return slug;
}

export function buildDiscoveryCandidateUrls(type: ProviderType, baseUrl: string): string[] {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (!clean) return [];

  if (type === 'ollama') {
    const root = clean.replace(/\/(v1|api)$/i, '');
    const candidates = [`${root}/api/tags`, `${root}/v1/models`];
    if (clean !== root) {
      candidates.push(`${clean}/api/tags`);
    }
    return [...new Set(candidates)];
  }

  if (type === 'openai-compatible') {
    const candidates = [
      clean.endsWith('/models') ? clean : `${clean}/models`,
    ];
    if (!/\/v\d+(alpha|beta)?$/i.test(clean) && !clean.endsWith('/models')) {
      candidates.push(`${clean}/v1/models`);
    }
    return [...new Set(candidates)];
  }

  if (type === 'gemini') {
    const root = clean.replace(/\/(v1beta|v1)(\/models)?$/i, '');
    const candidates = [`${root}/v1beta/models`];
    if (/\/v1beta$/i.test(clean) || /\/v1$/i.test(clean)) {
      candidates.unshift(`${clean}/models`);
    }
    return [...new Set(candidates)];
  }

  if (type === 'anthropic') {
    const root = clean.replace(/\/v1(\/models)?$/i, '');
    return [`${root}/v1/models`];
  }

  return [];
}

export function extractDiscoveredModelIds(type: ProviderType, payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') {
    if (Array.isArray(payload)) {
      const ids = payload
        .map((item) =>
          typeof item === 'string'
            ? item
            : item && typeof item === 'object'
              ? String((item as Record<string, unknown>).id || (item as Record<string, unknown>).name || '')
              : ''
        )
        .filter(Boolean);
      return [...new Set(ids)].slice(0, 250);
    }
    return [];
  }

  const obj = payload as Record<string, unknown>;

  if (type === 'gemini') {
    const rawModels = Array.isArray(obj.models) ? obj.models : [];
    const filtered = rawModels
      .filter((m) => {
        if (!m || typeof m !== 'object') return false;
        const methods = (m as { supportedGenerationMethods?: unknown }).supportedGenerationMethods;
        if (Array.isArray(methods) && methods.length > 0) {
          return methods.includes('generateContent');
        }
        return true;
      })
      .map((m) => String((m as { name?: string; id?: string }).name || (m as { id?: string }).id || '').replace(/^models\//, ''))
      .filter(Boolean);
    return [...new Set(filtered)].slice(0, 250);
  }

  // Standard OpenAI/Anthropic `{ data: [...] }` OR Ollama/LiteLLM `{ models: [...] }`
  const entries = Array.isArray(obj.data)
    ? obj.data
    : Array.isArray(obj.models)
      ? obj.models
      : [];

  const ids: string[] = [];
  for (const item of entries) {
    if (typeof item === 'string') {
      if (item.trim()) ids.push(item.trim());
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const id = String(rec.id || rec.name || rec.model || '').trim();
      if (id) ids.push(id);
    }
  }

  return [...new Set(ids)].slice(0, 250);
}
