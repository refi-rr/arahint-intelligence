import test from 'node:test';
import assert from 'node:assert/strict';
import {
  executePythonToolIsolated,
  inspectAndValidatePythonTool,
  parseOpenWebUIPythonTool,
  validatePythonToolSource,
} from './pythonToolEngine.ts';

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

test('inspectAndValidatePythonTool fails loudly with line number on truncated try block SyntaxError and missing modules', async () => {
  const truncatedTry = `class Tools:
    def fetch(self, symbol: str) -> dict:
        try:
            x = symbol.upper()
`;
  await assert.rejects(
    inspectAndValidatePythonTool(truncatedTry),
    /SyntaxError at line/i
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
});

