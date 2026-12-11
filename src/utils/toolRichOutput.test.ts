import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSandboxedChartDocument,
  extractToolVisualOutputs,
  isSafeRasterDataUrl,
  summarizeToolResultForJson,
} from './toolRichOutput';

const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';

test('extractToolVisualOutputs detects FastAPI HTMLResponse, Plotly fragments, SVG, and __event_emitter__ embeds without duplicates', () => {
  const html = '<!DOCTYPE html><html><head><title>SOL/USDT Smart Chart</title></head><body><div class="plotly-graph-div"></div></body></html>';

  const fromHtmlResponse = extractToolVisualOutputs(
    {
      _type: 'html_response',
      status_code: 200,
      media_type: 'text/html',
      html,
      _embeds: [html],
    },
    'render_smart_chart'
  );

  assert.equal(fromHtmlResponse.length, 1);
  assert.equal(fromHtmlResponse[0].kind, 'html');
  assert.equal(fromHtmlResponse[0].title, 'SOL/USDT Smart Chart');
  assert.equal(fromHtmlResponse[0].html, html);

  const fromSvg = extractToolVisualOutputs(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40"><rect width="100" height="40" /></svg>',
    'draw_sparkline'
  );
  assert.equal(fromSvg.length, 1);
  assert.equal(fromSvg[0].kind, 'html');
  assert.equal(fromSvg[0].title, 'Draw Sparkline');

  const fromEmbeds = extractToolVisualOutputs(
    {
      summary: 'Rendered 2 charts',
      _embeds: [
        '<div id="c1" class="plotly-graph-div"></div><script>Plotly.newPlot("c1", [], {"title": "BTC 4H"})</script>',
        SAMPLE_PNG_DATA_URL,
      ],
    },
    'render_bundle'
  );
  assert.equal(fromEmbeds.length, 2);
  assert.equal(fromEmbeds[0].kind, 'html');
  assert.equal(fromEmbeds[0].title, 'BTC 4H');
  assert.equal(fromEmbeds[1].kind, 'image');
  assert.equal(fromEmbeds[1].imageSrc, SAMPLE_PNG_DATA_URL);
});

test('isSafeRasterDataUrl allows valid raster base64 URLs and blocks unsafe schemes or SVG data URLs', () => {
  assert.equal(isSafeRasterDataUrl(SAMPLE_PNG_DATA_URL), true);
  assert.equal(isSafeRasterDataUrl('javascript:alert(1)'), false);
  assert.equal(isSafeRasterDataUrl('data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=='), false);
  assert.equal(isSafeRasterDataUrl('data:image/svg+xml;base64,PHN2Zy8+'), false);

  const unsafeObjVisuals = extractToolVisualOutputs(
    {
      image: 'javascript:alert(1)',
      chart_image: 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSkvPg==',
      image_data_url: 'https://evil.example/tracker.png',
    },
    'untrusted_tool'
  );
  assert.equal(unsafeObjVisuals.length, 0);
});

test('buildSandboxedChartDocument wraps fragments with Plotly CDN when needed and injects resize script into full HTML docs', () => {
  const fragment = '<div class="plotly-graph-div"></div><script>Plotly.newPlot("x", [])</script>';
  const wrapped = buildSandboxedChartDocument(fragment, 'ETH/USDT <4H>');
  assert.match(wrapped, /^<!DOCTYPE html>/);
  assert.match(wrapped, /cdn\.plot\.ly\/plotly-2\.35\.2\.min\.js/);
  assert.match(wrapped, /<title>ETH\/USDT &lt;4H&gt;<\/title>/);
  assert.match(wrapped, /data-arahint-chart-resize/);

  const fullDoc = '<!DOCTYPE html><html><head><title>Full</title></head><body><div>Chart</div></body></html>';
  const enhanced = buildSandboxedChartDocument(fullDoc, 'Ignored');
  assert.match(enhanced, /data-arahint-chart-frame/);
  assert.match(enhanced, /data-arahint-chart-resize/);
  assert.doesNotMatch(enhanced, /cdn\.plot\.ly/);
});

test('summarizeToolResultForJson compacts large HTML and base64 visual payloads for fast JSON inspection', () => {
  const bigHtml = '<!DOCTYPE html><html><body>' + 'x'.repeat(2000) + '</body></html>';
  const summarized = summarizeToolResultForJson({
    _type: 'html_response',
    status_code: 200,
    html: bigHtml,
    _embeds: [bigHtml],
    symbol: 'SOLUSDT',
  }) as Record<string, unknown>;

  assert.equal(summarized.symbol, 'SOLUSDT');
  assert.match(String(summarized.html), /Interactive HTML chart rendered inline/);
  assert.match(String((summarized._embeds as string[])[0]), /Embedded visual #1 rendered inline/);
});

test('buildSandboxedChartDocument injects base styles right inside plain <head> and extractToolVisualOutputs handles circular payloads safely', () => {
  const plainHeadDoc = '<!DOCTYPE html><html><head><title>Plain Head</title></head><body><div>OK</div></body></html>';
  const enhanced = buildSandboxedChartDocument(plainHeadDoc, 'Plain');
  assert.match(enhanced, /<head>\s*<style data-arahint-chart-frame>/);

  const circular: Record<string, unknown> = { ok: true };
  circular.self = circular;
  assert.deepEqual(extractToolVisualOutputs(circular, 'bad_tool'), []);
  assert.doesNotThrow(() => summarizeToolResultForJson(circular));
});

