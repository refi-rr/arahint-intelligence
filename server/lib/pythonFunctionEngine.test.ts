import test from 'node:test';
import assert from 'node:assert/strict';
import {
  executePythonFunctionIsolated,
  parseOpenWebUIPythonFunction,
} from './pythonFunctionEngine.ts';

const ASYNC_PIPE_SCRIPT = `
from pydantic import BaseModel, Field
from typing import Optional

class Pipe:
    """Async OpenWebUI Pipe with Valves and __event_emitter__."""
    class Valves(BaseModel):
        PREFIX: str = Field(default="[Arahint]")

    def __init__(self):
        self.valves = self.Valves()

    async def pipe(self, body: dict, __user__: Optional[dict] = None, __event_emitter__=None) -> str:
        if __event_emitter__:
            await __event_emitter__({"type": "status", "data": {"description": "running"}})
        msgs = body.get("messages", [])
        last = msgs[-1].get("content", "") if msgs else ""
        return f"{self.valves.PREFIX} {(__user__ or {}).get('role', 'guest')}: {last}"
`;

test('parseOpenWebUIPythonFunction parses async Pipe with Pydantic Valves', () => {
  const meta = parseOpenWebUIPythonFunction(ASYNC_PIPE_SCRIPT, 'pipe');
  assert.equal(meta.functionType, 'pipe');
  assert.equal(meta.className, 'Pipe');
  assert.ok(meta.methods.includes('pipe'));
});

test('executePythonFunctionIsolated awaits async pipe and applies Valves overrides', async () => {
  const out = await executePythonFunctionIsolated({
    source: ASYNC_PIPE_SCRIPT,
    className: 'Pipe',
    methodName: 'pipe',
    body: { messages: [{ role: 'user', content: 'halo dunia' }] },
    user: { id: 'u1', role: 'admin' },
    valves: { PREFIX: '[Prod]' },
  });

  assert.equal(out.ok, true);
  assert.equal(out.result, '[Prod] admin: halo dunia');
});
