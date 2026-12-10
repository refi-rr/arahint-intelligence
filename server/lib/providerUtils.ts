/**
 * Pure helpers for normalizing multi-provider URLs, model ID lists, and model profile slugs.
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
    /^(localhost|127\.0\.0\.1|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+)(:\d+)?(\/|$)/i.test(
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
