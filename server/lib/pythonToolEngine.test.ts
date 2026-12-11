import test from 'node:test';
import assert from 'node:assert/strict';
import {
  executePythonToolIsolated,
  expandToolsForModelExecution,
  inspectAndValidatePythonTool,
  parseAllOpenWebUIPythonToolMethods,
  parseOpenWebUIPythonTool,
  validatePythonToolSource,
} from './pythonToolEngine.ts';
import type { ToolDefinitionRecord } from '../types.ts';

const REALISTIC_OPENWEBUI_TOOL = `"""
title: Enterprise Currency & Tax Calculator
author: OpenWebUI Community
description: Calculates converted amounts and tax; note comments mentioning import os or eval() should not trigger blocks.
requirements: pydantic, requests
"""

import os
import json
import requests
from typing import Optional, List, Dict, Literal
from pydantic import BaseModel, Field


class Tools:
    class Valves(BaseModel):
        DEFAULT_TAX_RATE: float = Field(
            default=0.11,
            description="Default VAT tax rate"
        )
        API_KEY: str = Field(
            default="",
            description="Optional API key"
        )

    def __init__(self):
        self.valves = self.Valves()

    async def calculate_invoice(
        self,
        items: List[Dict[str, float]],
        currency: Literal["IDR", "USD", "EUR"] = "IDR",
        tax_rate: Optional[float] = None,
        __user__: dict = {},
        __event_emitter__=None,
    ) -> Dict[str, object]:
        """
        Calculate invoice subtotal, tax, and grand total asynchronously.

        :param items: Line items containing price and qty
        :param currency: Target currency code
        :param tax_rate: Optional tax override
        """
        if __event_emitter__:
            await __event_emitter__({"type": "status", "data": {"description": "Computing..."}})
        print("Calculating invoice for user:", __user__.get("name", "unknown"))
        rate = tax_rate if tax_rate is not None else self.valves.DEFAULT_TAX_RATE
        subtotal = sum(float(i.get("price", 0)) * float(i.get("qty", 1)) for i in items)
        tax = round(subtotal * rate, 2)
        env_fallback = os.getenv("NON_EXISTENT_SECRET", "safe-default")
        return {
            "currency": currency,
            "subtotal": round(subtotal, 2),
            "tax": tax,
            "total": round(subtotal + tax, 2),
            "env": env_fallback,
        }

    def check_private_ssrf(self, target_url: str) -> str:
        """Attempt outbound fetch to validate SSRF guardrails."""
        resp = requests.get(target_url, timeout=(2, 3))
        return resp.text
`;

const CRYPTO_TRADING_STYLE_TOOL = `from __future__ import annotations

import warnings
import logging
from dataclasses import dataclass
from enum import Enum
import aiohttp
from pydantic import BaseModel, Field

warnings.filterwarnings("ignore")
logger = logging.getLogger(__name__)


class Bias(str, Enum):
    BULLISH = "bullish"
    BEARISH = "bearish"


@dataclass
class SwingSignal:
    symbol: str
    bias: Bias
    confidence: float


class FakeExchangeClient:
    def open(self) -> str:
        return "client-open-ok"


class Tools:
    class Valves(BaseModel):
        EXCHANGE: str = Field(default="binance")
        API_KEY: str = Field(default="default-key")

    def __init__(self):
        self.valves = self.Valves()

    async def trading_analyst(self, symbol: str = "BTCUSDT", target_url: str = "http://127.0.0.1:8080") -> dict:
        """Analyze crypto market structure asynchronously with __future__, warnings, dataclass, and aiohttp."""
        logger.info("Analyzing %s on %s", symbol, self.valves.EXCHANGE)
        sig = SwingSignal(symbol=symbol, bias=Bias.BULLISH, confidence=0.87)
        client_status = FakeExchangeClient().open()
        ssrf_blocked = False
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=5)) as session:
            try:
                await session.get(target_url)
            except Exception as err:
                ssrf_blocked = "Blocked" in str(err)
        return {
            "symbol": sig.symbol,
            "bias": sig.bias.value,
            "exchange": self.valves.EXCHANGE,
            "api_key": self.valves.API_KEY,
            "client_status": client_status,
            "ssrf_blocked": ssrf_blocked,
        }
`;

test('parseOpenWebUIPythonTool parses real OpenWebUI script with Valves, typing, async def, and multiline params', () => {
  const parsed = parseOpenWebUIPythonTool(REALISTIC_OPENWEBUI_TOOL);

  assert.equal(parsed.entrypoint, 'calculate_invoice');
  assert.deepEqual(parsed.availableEntrypoints, ['calculate_invoice', 'check_private_ssrf']);
  assert.equal(parsed.hasValves, true);
  assert.match(parsed.description, /Calculate invoice subtotal, tax, and grand total asynchronously/);

  assert.deepEqual(parsed.parameters.required, ['items']);
  assert.equal(parsed.parameters.properties.items.type, 'array');
  assert.equal(parsed.parameters.properties.currency.type, 'string');
  assert.equal(parsed.parameters.properties.tax_rate.type, 'number');
  assert.equal(parsed.parameters.properties.__user__, undefined);
  assert.equal(parsed.parameters.properties.__event_emitter__, undefined);

  // Can select secondary method as entrypoint
  const second = parseOpenWebUIPythonTool(REALISTIC_OPENWEBUI_TOOL, 'check_private_ssrf');
  assert.equal(second.entrypoint, 'check_private_ssrf');
  assert.deepEqual(second.parameters.required, ['target_url']);
});

test('executePythonToolIsolated runs async OpenWebUI tool with pydantic Valves, print, os shim, and __event_emitter__', async () => {
  const result = (await executePythonToolIsolated({
    source: REALISTIC_OPENWEBUI_TOOL,
    entrypoint: 'calculate_invoice',
    args: {
      items: [
        { price: 100, qty: 2 },
        { price: 50, qty: 1 },
      ],
      currency: 'USD',
    },
  })) as Record<string, unknown>;

  assert.equal(result.currency, 'USD');
  assert.equal(result.subtotal, 250);
  assert.equal(result.tax, 27.5);
  assert.equal(result.total, 277.5);
  assert.equal(result.env, 'safe-default');
});

test('executePythonToolIsolated supports __future__, warnings, logging, dataclass, aiohttp, method .open(), CRLF, and Valves overrides', async () => {
  const crlfScript = CRYPTO_TRADING_STYLE_TOOL.replace(/\n/g, '\r\n');
  const inspected = await inspectAndValidatePythonTool(crlfScript);
  assert.equal(inspected.entrypoint, 'trading_analyst');
  assert.equal(inspected.hasValves, true);
  assert.deepEqual(inspected.defaultValves, { EXCHANGE: 'binance', API_KEY: 'default-key' });

  const result = (await executePythonToolIsolated({
    source: crlfScript,
    entrypoint: 'trading_analyst',
    args: { symbol: 'ETHUSDT' },
    valves: { EXCHANGE: 'bybit', API_KEY: 'custom-override' },
  })) as Record<string, unknown>;

  assert.equal(result.symbol, 'ETHUSDT');
  assert.equal(result.bias, 'bullish');
  assert.equal(result.exchange, 'bybit');
  assert.equal(result.api_key, 'custom-override');
  assert.equal(result.client_status, 'client-open-ok');
  assert.equal(result.ssrf_blocked, true);
});

test('inspectAndValidatePythonTool and executePythonToolIsolated report exact line count, context snippet, and single SyntaxError prefix on truncated try blocks', async () => {
  const truncatedTry = `class Tools:
    def fetch(self, symbol: str) -> dict:
        try:
            raw = r.json()
`;
  await assert.rejects(
    inspectAndValidatePythonTool(truncatedTry),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      assert.match(msg, /Python SyntaxError at line 4 of 4: expected 'except' or 'finally' block/i);
      assert.match(msg, /L4:\s+raw = r\.json\(\)/);
      return true;
    }
  );

  await assert.rejects(
    executePythonToolIsolated({
      source: truncatedTry,
      entrypoint: 'fetch',
      args: { symbol: 'BTCUSDT' },
    }),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      assert.doesNotMatch(msg, /SyntaxError:\s*SyntaxError:/);
      assert.match(msg, /^SyntaxError: expected 'except' or 'finally' block \(line 4 of 4\) near 'raw = r\.json\(\)'/);
      assert.match(msg, /L4:\s+raw = r\.json\(\)/);
      return true;
    }
  );

  const missingMod = `import non_existent_magic_pkg
class Tools:
    def run(self) -> str:
        return "hi"
`;
  await assert.rejects(
    inspectAndValidatePythonTool(missingMod),
    /ImportError at line 1: Module 'non_existent_magic_pkg' is not available/i
  );
});

test('executePythonToolIsolated blocks SSRF loopback and cloud metadata URLs inside requests shim', async () => {
  await assert.rejects(
    executePythonToolIsolated({
      source: REALISTIC_OPENWEBUI_TOOL,
      entrypoint: 'check_private_ssrf',
      args: { target_url: 'http://169.254.169.254/latest/meta-data' },
    }),
    /Blocked/i
  );

  await assert.rejects(
    executePythonToolIsolated({
      source: REALISTIC_OPENWEBUI_TOOL,
      entrypoint: 'check_private_ssrf',
      args: { target_url: 'http://127.0.0.1:3000/api/health' },
    }),
    /Blocked/i
  );
});

test('validatePythonToolSource blocks dangerous system escapes while allowing safe strings', () => {
  assert.throws(
    () =>
      validatePythonToolSource(`
import subprocess
class Tools:
    def run(self):
        return subprocess.check_output(["id"])
`),
    /Restricted/
  );

  assert.throws(
    () =>
      validatePythonToolSource(`
class Tools:
    def run(self, code: str):
        return eval(code)
`),
    /Restricted/
  );

  assert.throws(
    () =>
      validatePythonToolSource(`
class Tools:
    def run(self):
        return ().__class__.__subclasses__()
`),
    /Dunder/
  );
});

const PLOTLY_TRADING_TOOL = `"""
title: Market Data & TA Toolkit (v5.1 - Ultimate + Fixed Chart)
author: Trading AI Assistant
requirements: dnspython
"""

import asyncio
import json
import socket
from pathlib import Path
from collections.abc import Sequence
from typing import TYPE_CHECKING
from typing_extensions import TypedDict, Literal
import urllib3
import certifi
import orjson
import dns.resolver
import dns.exception
from fastapi.responses import HTMLResponse
import plotly.graph_objects as go
from plotly.subplots import make_subplots
from curl_cffi import requests as cf_requests
import cloudscraper
from tenacity import retry, stop_after_attempt
from cachetools import TTLCache
from tabulate import tabulate
from pydantic import BaseModel, Field

if TYPE_CHECKING:
    from nonexistent_type_only_pkg import DummyType

urllib3.disable_warnings()
_cache = TTLCache(maxsize=16, ttl=60)


class Tools:
    class Valves(BaseModel):
        DEFAULT_EXCHANGE: str = Field(default="binance")
        USE_DOH: bool = Field(default=True)

    def __init__(self):
        self.valves = self.Valves()

    def _build_wrapper(self, chart_html: str) -> str:
        template = """<!DOCTYPE html>
<html>
<body>
{{CHART}}
</body>
</html>"""
        return template.replace("{{CHART}}", chart_html)

    @retry(stop=stop_after_attempt(2))
    async def analyze_market(self, symbol: str = "BTCUSDT", prices: Sequence[float] = (100, 105, 110)) -> dict:
        """Compute summary table and check DNS/SSRF/HTTP shims."""
        table = tabulate([[symbol, min(prices), max(prices)]], headers=["Symbol", "Low", "High"])
        exc_name = ValueError("demo").__class__.__name__
        suffix = Path("report.html").suffix
        dns_blocked = False
        try:
            dns.resolver.Resolver().resolve("localhost", "A")
        except Exception as err:
            dns_blocked = "Blocked" in str(err) or isinstance(err, dns.exception.DNSException)
        cf_session = cf_requests.Session()
        scraper = cloudscraper.create_scraper()
        return {
            "symbol": symbol,
            "table": table,
            "exc_name": exc_name,
            "suffix": suffix,
            "dns_blocked": dns_blocked,
            "certifi": certifi.where(),
            "orjson_ok": json.loads(orjson.dumps({"ok": True}))["ok"],
            "has_sessions": hasattr(cf_session, "get") and hasattr(scraper, "get"),
            "socket_timeout_type": socket.timeout.__name__,
        }

    def render_chart(self, symbol: str = "BTCUSDT") -> HTMLResponse:
        """Render interactive Plotly chart via FastAPI HTMLResponse."""
        fig = make_subplots(rows=2, cols=1, shared_xaxes=True)
        fig.add_trace(
            go.Candlestick(
                x=["2026-01-01", "2026-01-02"],
                open=[100, 104],
                high=[106, 112],
                low=[98, 103],
                close=[104, 110],
                name=symbol,
            ),
            row=1,
            col=1,
        )
        fig.add_hline(y=105, line_dash="dash", annotation_text="Resistance", row=1, col=1)
        fig.update_layout(title=f"{symbol} Chart")
        html_out = self._build_wrapper(fig.to_html(full_html=False))
        return HTMLResponse(content=html_out, headers={"Content-Disposition": "inline"})
`;

test('inspectAndValidatePythonTool and executePythonToolIsolated support FastAPI HTMLResponse, Plotly, dnspython, curl_cffi, typing_extensions, TYPE_CHECKING, and column-0 multiline strings', async () => {
  const inspected = await inspectAndValidatePythonTool(PLOTLY_TRADING_TOOL);
  assert.deepEqual(inspected.availableEntrypoints, ['analyze_market', 'render_chart']);
  assert.equal(inspected.entrypoint, 'analyze_market');
  assert.equal(inspected.hasValves, true);
  assert.deepEqual(inspected.defaultValves, { DEFAULT_EXCHANGE: 'binance', USE_DOH: true });

  const marketRes = (await executePythonToolIsolated({
    source: PLOTLY_TRADING_TOOL,
    entrypoint: 'analyze_market',
    args: { symbol: 'BTCUSDT', prices: [95000, 97500, 99000] },
  })) as Record<string, unknown>;

  assert.equal(marketRes.symbol, 'BTCUSDT');
  assert.equal(marketRes.exc_name, 'ValueError');
  assert.equal(marketRes.suffix, '.html');
  assert.equal(marketRes.dns_blocked, true);
  assert.equal(marketRes.orjson_ok, true);
  assert.equal(marketRes.has_sessions, true);
  assert.match(String(marketRes.table), /BTCUSDT/);

  const chartRes = (await executePythonToolIsolated({
    source: PLOTLY_TRADING_TOOL,
    entrypoint: 'render_chart',
    args: { symbol: 'BTCUSDT' },
  })) as Record<string, unknown>;

  assert.equal(chartRes._type, 'html_response');
  assert.equal(chartRes.status_code, 200);
  assert.match(String(chartRes.html), /Plotly\.newPlot/);
  assert.match(String(chartRes.html), /BTCUSDT Chart/);
});

test('executePythonToolIsolated supports httpx.AsyncHTTPTransport, custom transport subclasses, dynamic safe modules, and smart method fallback', async () => {
  const httpxAndDynamicScript = `
import io
import zipfile
import locale
import xml.etree.ElementTree
from xml.etree.ElementTree import Element
import httpx

class CustomDnsTransport(httpx.AsyncHTTPTransport):
    async def handle_async_request(self, request):
        rewritten = request.url.copy_with(host="api.example.com")
        return httpx.Response(200, {"X-Test": "ok"}, f"transport-ok:{rewritten}".encode("utf-8"), str(rewritten))

class Tools:
    async def scan_smc_levels(self, symbol: str = "BTCUSDT") -> dict:
        """Scan market structure using httpx.AsyncHTTPTransport and safe stdlib modules."""
        t1 = httpx.AsyncHTTPTransport(retries=2, verify=False, local_address="0.0.0.0")
        t2 = httpx.HTTPTransport(retries=1)
        async with httpx.AsyncClient(
            base_url="https://example.org",
            transport=CustomDnsTransport(),
            timeout=httpx.Timeout(10.0, connect=4.0),
            limits=httpx.Limits(max_connections=10),
            verify=False,
        ) as client:
            resp = await client.get("/api/v3/klines")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr("meta.txt", symbol)
        el = Element("signal", attrib={"symbol": symbol})
        return {
            "transport_retries": t1.retries,
            "sync_transport_retries": t2.retries,
            "custom_transport_body": resp.text,
            "zip_bytes": len(buf.getvalue()),
            "xml_tag": el.tag,
            "codes_ok": httpx.codes.OK,
            "has_timeout_exc": issubclass(httpx.ConnectTimeout, httpx.TimeoutException),
            "locale_type": type(locale.getlocale()).__name__,
        }
`;

  const inspected = await inspectAndValidatePythonTool(httpxAndDynamicScript);
  assert.deepEqual(inspected.availableEntrypoints, ['scan_smc_levels']);

  // Simulate stale DB pythonEntrypoint='scan' while class Tools defines 'scan_smc_levels'
  const res = (await executePythonToolIsolated({
    source: httpxAndDynamicScript,
    entrypoint: 'scan',
    args: { symbol: 'BTCUSDT' },
  })) as Record<string, unknown>;

  assert.equal(res.transport_retries, 2);
  assert.equal(res.sync_transport_retries, 1);
  assert.match(String(res.custom_transport_body), /transport-ok:https:\/\/api\.example\.com\/api\/v3\/klines/);
  assert.ok(Number(res.zip_bytes) > 0);
  assert.equal(res.xml_tag, 'signal');
  assert.equal(res.codes_ok, 200);
  assert.equal(res.has_timeout_exc, true);
  assert.equal(res.locale_type, 'tuple');

  // Ensure dangerous submodules & frame inspection stay strictly blocked
  await assert.rejects(
    inspectAndValidatePythonTool(`
import asyncio.subprocess
class Tools:
    def run(self):
        return "no"
`),
    /Blocked import at line/i
  );
});

test('expandToolsForModelExecution exposes all public methods of multi-method Python tools while preserving single-method tool names and handling collisions', () => {
  const methods = parseAllOpenWebUIPythonToolMethods(PLOTLY_TRADING_TOOL);
  assert.deepEqual(
    methods.map((m) => m.name),
    ['analyze_market', 'render_chart']
  );

  const toolkitTool: ToolDefinitionRecord = {
    id: 'tool-toolkit',
    userId: '',
    name: 'arahint_trading_toolkit',
    description: 'Market Data & TA Toolkit',
    kind: 'python',
    enabled: true,
    webhookUrl: '',
    webhookMethod: 'POST',
    parameters: methods[0].parameters,
    pythonCode: PLOTLY_TRADING_TOOL,
    pythonEntrypoint: 'analyze_market',
    createdAt: '2026-12-11T00:00:00.000Z',
  };

  const singleMethodTool: ToolDefinitionRecord = {
    id: 'tool-single',
    userId: '',
    name: 'custom_alias_scanner',
    description: 'Single method tool',
    kind: 'python',
    enabled: true,
    webhookUrl: '',
    webhookMethod: 'POST',
    parameters: {
      type: 'object',
      properties: { symbol: { type: 'string', description: 'Trading pair symbol' } },
      required: [],
    },
    pythonCode: `class Tools:\n    def scan_only(self, symbol: str = "BTCUSDT") -> dict:\n        """Scan."""\n        return {"symbol": symbol}\n`,
    pythonEntrypoint: 'scan_only',
    createdAt: '2026-12-11T00:00:00.000Z',
  };

  const duplicateToolkit: ToolDefinitionRecord = {
    ...toolkitTool,
    id: 'tool-toolkit-v2',
    name: 'alt_toolkit',
  };

  const expanded = expandToolsForModelExecution([toolkitTool, singleMethodTool, duplicateToolkit]);
  const names = expanded.map((t) => t.name);

  assert.equal(names.includes('analyze_market'), true);
  assert.equal(names.includes('render_chart'), true);
  assert.equal(names.includes('custom_alias_scanner'), true);
  assert.equal(names.includes('alt_toolkit_analyze_market'), true);
  assert.equal(names.includes('alt_toolkit_render_chart'), true);

  const renderChartTool = expanded.find((t) => t.name === 'render_chart');
  assert.equal(renderChartTool?.pythonEntrypoint, 'render_chart');
  assert.equal(renderChartTool?.parameters.properties.symbol?.type, 'string');
});

test('executePythonToolIsolated captures __event_emitter__ embeds and serializes direct Plotly Figure returns', async () => {
  const embedAndFigureTool = `
import plotly.graph_objects as go

class Tools:
    async def render_via_emitter(self, symbol: str = "SOLUSDT", __event_emitter__=None) -> str:
        """Emit an HTML chart via OpenWebUI __event_emitter__."""
        html = f"<!DOCTYPE html><html><head><title>{symbol} Live</title></head><body><svg width='200' height='60'><rect width='200' height='60' fill='#18181b'/></svg></body></html>"
        if __event_emitter__:
            await __event_emitter__({"type": "embeds", "data": {"embeds": [html]}})
        return f"Chart generated for {symbol}"

    def render_direct_figure(self, symbol: str = "SOLUSDT"):
        """Return a Plotly Figure object directly."""
        fig = go.Figure(data=[go.Scatter(x=[1, 2, 3], y=[50, 56.82, 61.15], name=symbol)])
        fig.update_layout(title=f"{symbol} Direct Figure")
        return fig
`;

  const emitterRes = (await executePythonToolIsolated({
    source: embedAndFigureTool,
    entrypoint: 'render_via_emitter',
    args: { symbol: 'SOLUSDT' },
  })) as Record<string, unknown>;

  assert.equal(emitterRes._type, 'html_response');
  assert.equal(emitterRes.message, 'Chart generated for SOLUSDT');
  assert.equal(Array.isArray(emitterRes._embeds), true);
  assert.equal((emitterRes._embeds as string[]).length, 1);
  assert.match((emitterRes._embeds as string[])[0], /SOLUSDT Live/);
  assert.match(String(emitterRes.html), /SOLUSDT Live/);

  const figureRes = (await executePythonToolIsolated({
    source: embedAndFigureTool,
    entrypoint: 'render_direct_figure',
    args: { symbol: 'SOLUSDT' },
  })) as Record<string, unknown>;

  assert.equal(figureRes._type, 'html_response');
  assert.match(String(figureRes.html), /SOLUSDT Direct Figure/);
  assert.match(String(figureRes.html), /Plotly\.newPlot/);
});

