export interface ToolVisualOutput {
  id: string;
  kind: 'html' | 'image';
  title: string;
  html?: string;
  imageSrc?: string;
  subtitle?: string;
}

const SAFE_RASTER_DATA_URL_RE =
  /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;

const RAW_BASE64_RE = /^[A-Za-z0-9+/=\s]{64,}$/;

const MARKDOWN_IMAGE_DATA_URL_RE =
  /!\[([^\]]*)\]\((data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+)\)/gi;

export function isSafeRasterDataUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length < 32) return false;
  return SAFE_RASTER_DATA_URL_RE.test(trimmed);
}

export function isLikelyHtmlOrChartMarkup(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length < 16) return false;
  if (/^<!doctype\s+html\b/i.test(trimmed)) return true;
  if (/^<html[\s>]/i.test(trimmed)) return true;
  if (/^<svg[\s>]/i.test(trimmed) && /<\/svg>\s*$/i.test(trimmed)) return true;
  if (/plotly-graph-div|plotly\.newplot|cdn\.plot\.ly/i.test(trimmed)) return true;
  if (/<canvas[\s>][\s\S]*<script[\s>]/i.test(trimmed)) return true;
  if (/<div[\s>][\s\S]*<script[\s>]/i.test(trimmed)) return true;
  return false;
}

function humanizeToolName(toolName?: string): string {
  if (!toolName || !toolName.trim()) return 'Interactive Chart';
  return toolName
    .trim()
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function extractTitleFromHtml(html: string, fallback: string): string {
  const titleMatch = html.match(/<title[^>]*>([^<]{2,120})<\/title>/i);
  if (titleMatch?.[1]) {
    const cleaned = titleMatch[1].replace(/\s+/g, ' ').trim();
    if (cleaned && !/^plotly\s*chart$/i.test(cleaned)) {
      return cleaned.slice(0, 80);
    }
  }
  const plotlyTitleMatch = html.match(
    /"title"\s*:\s*(?:\{\s*"text"\s*:\s*)?"([^"\\]{2,100})"/i
  );
  if (plotlyTitleMatch?.[1]) {
    const cleaned = plotlyTitleMatch[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (cleaned) {
      return cleaned.slice(0, 80);
    }
  }
  return fallback;
}

function extractVisualsFromValue(
  value: unknown,
  fallbackTitle: string,
  seen: Set<string>,
  out: ToolVisualOutput[],
  depth = 0
): void {
  if (value === null || value === undefined || depth > 3) return;

  const pushHtml = (raw: string, customTitle?: string, subtitle?: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const dedupeKey = `html:${trimmed.length}:${trimmed.slice(0, 200)}:${trimmed.slice(-120)}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    out.push({
      id: `visual-${out.length + 1}`,
      kind: 'html',
      title: customTitle || extractTitleFromHtml(trimmed, fallbackTitle),
      html: trimmed,
      subtitle,
    });
  };

  const pushImage = (src: string, customTitle?: string) => {
    const normalized = src.replace(/\s+/g, '');
    if (!isSafeRasterDataUrl(normalized)) return;
    const dedupeKey = `img:${normalized.length}:${normalized.slice(0, 120)}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    out.push({
      id: `visual-${out.length + 1}`,
      kind: 'image',
      title: customTitle || fallbackTitle,
      imageSrc: normalized,
    });
  };

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (isSafeRasterDataUrl(trimmed)) {
      pushImage(trimmed);
      return;
    }
    if (isLikelyHtmlOrChartMarkup(trimmed)) {
      pushHtml(trimmed);
      return;
    }
    MARKDOWN_IMAGE_DATA_URL_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = MARKDOWN_IMAGE_DATA_URL_RE.exec(trimmed)) !== null) {
      const alt = match[1]?.trim() || fallbackTitle;
      pushImage(match[2], alt);
    }
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      extractVisualsFromValue(item, fallbackTitle, seen, out, depth + 1);
    }
    return;
  }

  if (typeof value !== 'object') return;
  const obj = value as Record<string, unknown>;
  const explicitTitle =
    typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 80) : undefined;

  // FastAPI / OpenWebUI HTMLResponse serialized by pythonSandboxShim
  if (
    (obj._type === 'html_response' || obj._type === 'http_response') &&
    typeof obj.html === 'string' &&
    obj.html.trim().length > 0
  ) {
    pushHtml(obj.html, explicitTitle, typeof obj.media_type === 'string' ? obj.media_type : undefined);
  }

  // Direct HTML / chart / SVG string keys
  const htmlKeys = ['html', 'chart_html', 'figure_html', 'embed_html', 'svg'] as const;
  for (const key of htmlKeys) {
    const candidate = obj[key];
    if (typeof candidate === 'string' && candidate.trim().length >= 16) {
      if (key === 'svg' || isLikelyHtmlOrChartMarkup(candidate) || candidate.includes('<')) {
        pushHtml(candidate, explicitTitle);
      }
    }
  }

  // OpenWebUI __event_emitter__ embeds array (or tool-returned embeds)
  for (const embedKey of ['_embeds', 'embeds'] as const) {
    const embeds = obj[embedKey];
    if (Array.isArray(embeds)) {
      for (const embed of embeds) {
        if (typeof embed === 'string') {
          if (isSafeRasterDataUrl(embed)) {
            pushImage(embed, explicitTitle);
          } else if (isLikelyHtmlOrChartMarkup(embed) || /<[a-z][\s\S]*>/i.test(embed)) {
            pushHtml(embed, explicitTitle);
          }
        }
      }
    }
  }

  // Raster image data URL or raw PNG base64 keys
  const imageUrlKeys = ['image', 'image_data_url', 'chart_image'] as const;
  for (const key of imageUrlKeys) {
    const candidate = obj[key];
    if (typeof candidate === 'string' && isSafeRasterDataUrl(candidate)) {
      pushImage(candidate, explicitTitle);
    }
  }

  const rawBase64Keys = ['image_base64', 'png_base64'] as const;
  for (const key of rawBase64Keys) {
    const candidate = obj[key];
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (isSafeRasterDataUrl(trimmed)) {
        pushImage(trimmed, explicitTitle);
      } else if (RAW_BASE64_RE.test(trimmed)) {
        pushImage(`data:image/png;base64,${trimmed.replace(/\s+/g, '')}`, explicitTitle);
      }
    }
  }

  // Check common wrapper fields (one level deeper)
  for (const nestedKey of ['result', 'data', 'output'] as const) {
    if (obj[nestedKey] !== undefined) {
      extractVisualsFromValue(obj[nestedKey], explicitTitle || fallbackTitle, seen, out, depth + 1);
    }
  }
}

export function extractToolVisualOutputs(result: unknown, toolName?: string): ToolVisualOutput[] {
  try {
    const fallbackTitle = humanizeToolName(toolName);
    const seen = new Set<string>();
    const out: ToolVisualOutput[] = [];
    extractVisualsFromValue(result, fallbackTitle, seen, out, 0);
    return out;
  } catch {
    return [];
  }
}

const BASE_FULL_DOC_STYLE_TAG = `<style data-arahint-chart-frame>
  html, body { margin: 0; width: 100%; min-height: 100%; overflow-x: auto; box-sizing: border-box; }
  .plotly-graph-div, .js-plotly-plot { width: 100% !important; max-width: 100% !important; }
  svg { max-width: 100%; height: auto; }
</style>`;

const FRAGMENT_STYLE_TAG = `<style data-arahint-chart-frame>
  html, body { margin: 0; padding: 12px; width: 100%; min-height: 100%; background: #09090b; color: #f4f4f5; overflow-x: auto; box-sizing: border-box; }
  .plotly-graph-div, .js-plotly-plot { width: 100% !important; max-width: 100% !important; }
  svg { max-width: 100%; height: auto; display: block; margin: 0 auto; }
</style>`;

const FRAME_RESIZE_SCRIPT = `<script data-arahint-chart-resize>
  (function () {
    function resizeCharts() {
      if (!window.Plotly || !window.Plotly.Plots) return;
      var nodes = document.querySelectorAll('.js-plotly-plot, .plotly-graph-div');
      for (var i = 0; i < nodes.length; i++) {
        try { window.Plotly.Plots.resize(nodes[i]); } catch (_) {}
      }
    }
    window.addEventListener('resize', resizeCharts);
    window.addEventListener('load', function () {
      resizeCharts();
      setTimeout(resizeCharts, 120);
    });
  })();
</script>`;

export function buildSandboxedChartDocument(rawHtml: string, title = 'Interactive Chart'): string {
  const trimmed = rawHtml.trim();
  const safeTitle = escapeHtmlText(title);
  const isFullDocument = /^<!doctype\s+html\b/i.test(trimmed) || /^<html[\s>]/i.test(trimmed);

  if (isFullDocument) {
    let doc = trimmed;
    if (/<head(\s[^>]*)?>/i.test(doc)) {
      doc = doc.replace(/<head(\s[^>]*)?>/i, (match) => `${match}\n${BASE_FULL_DOC_STYLE_TAG}`);
    } else if (/<body[\s>]/i.test(doc)) {
      doc = doc.replace(/<body([\s>])/i, `<head>${BASE_FULL_DOC_STYLE_TAG}</head><body$1`);
    } else {
      doc = `${BASE_FULL_DOC_STYLE_TAG}\n${doc}`;
    }

    if (/<\/body>/i.test(doc)) {
      doc = doc.replace(/<\/body>/i, `${FRAME_RESIZE_SCRIPT}\n</body>`);
    } else {
      doc = `${doc}\n${FRAME_RESIZE_SCRIPT}`;
    }
    return doc;
  }

  const needsPlotlyCdn =
    /plotly-graph-div|plotly\.newplot/i.test(trimmed) && !/cdn\.plot\.ly|plotly[-\d.]*\.min\.js/i.test(trimmed);
  const plotlyHead = needsPlotlyCdn
    ? '<script src="https://cdn.plot.ly/plotly-2.35.2.min.js" charset="utf-8"></script>'
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  ${plotlyHead}
  ${FRAGMENT_STYLE_TAG}
</head>
<body>
  ${trimmed}
  ${FRAME_RESIZE_SCRIPT}
</body>
</html>`;
}

function summarizeStringIfVisual(value: string): string {
  const trimmed = value.trim();
  if (isSafeRasterDataUrl(trimmed)) {
    return `[Image rendered inline — ${trimmed.length.toLocaleString()} chars]`;
  }
  if (isLikelyHtmlOrChartMarkup(trimmed) && trimmed.length > 300) {
    return `[Interactive HTML chart rendered inline — ${trimmed.length.toLocaleString()} chars]`;
  }
  return value;
}

export function summarizeToolResultForJson(result: unknown, depth = 0): unknown {
  try {
    if (result === null || result === undefined || depth > 3) return result;
    if (typeof result === 'string') {
      return summarizeStringIfVisual(result);
    }
    if (Array.isArray(result)) {
      return result.map((item) => summarizeToolResultForJson(item, depth + 1));
    }
    if (typeof result !== 'object') return result;

    const obj = result as Record<string, unknown>;
    const copy: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(obj)) {
      if (
        (key === 'html' || key === 'chart_html' || key === 'figure_html' || key === 'embed_html' || key === 'svg') &&
        typeof val === 'string' &&
        val.length > 240
      ) {
        copy[key] = `[Interactive HTML chart rendered inline — ${val.length.toLocaleString()} chars]`;
      } else if ((key === '_embeds' || key === 'embeds') && Array.isArray(val)) {
        copy[key] = val.map((item, idx) =>
          typeof item === 'string' && item.length > 240
            ? `[Embedded visual #${idx + 1} rendered inline — ${item.length.toLocaleString()} chars]`
            : item
        );
      } else if (
        (key === 'image' || key === 'image_data_url' || key === 'chart_image' || key === 'image_base64' || key === 'png_base64') &&
        typeof val === 'string' &&
        val.length > 240
      ) {
        copy[key] = `[Image rendered inline — ${val.length.toLocaleString()} chars]`;
      } else {
        copy[key] = summarizeToolResultForJson(val, depth + 1);
      }
    }
    return copy;
  } catch {
    return '[Tool output unavailable for preview]';
  }
}
