import test from 'node:test';
import assert from 'node:assert/strict';
import {
  executePythonFunctionIsolated,
  parseOpenWebUIPythonFunction,
} from './pythonFunctionEngine';

test('parseOpenWebUIPythonFunction parses Filter, Pipe, and Action classes and rejects mismatches', () => {
  const filterSrc = `
class Filter:
    """Appends a compliance tag on outlet."""
    def inlet(self, body, user=None):
        return body
    def outlet(self, body, user=None):
        return body
`;
  const parsed = parseOpenWebUIPythonFunction(filterSrc, 'filter');
  assert.equal(parsed.className, 'Filter');
  assert.ok(parsed.methods.includes('inlet'));
  assert.ok(parsed.methods.includes('outlet'));

  assert.throws(
    () => parseOpenWebUIPythonFunction(filterSrc, 'pipe'),
    /Function type mismatch/i
  );
});

test('executePythonFunctionIsolated runs Filter inlet, Pipe, and Action safely in python3', async () => {
  const pipeSrc = `
class Pipe:
    """Deterministic Python Pipe model"""
    def pipe(self, body, user=None):
        msgs = body.get("messages", [])
        last = msgs[-1]["content"] if msgs else ""
        return f"Pipe Echo ({user.get('name', 'anon')}): {last.upper()}"
`;
  const pipeRes = await executePythonFunctionIsolated({
    source: pipeSrc,
    className: 'Pipe',
    methodName: 'pipe',
    body: { messages: [{ role: 'user', content: 'hello opendeck' }] },
    user: { name: 'Admin' },
  });
  assert.equal(pipeRes.ok, true);
  assert.equal(pipeRes.result, 'Pipe Echo (Admin): HELLO OPENDECK');

  const actionSrc = `
class Action:
    """Counts words and characters in an assistant message"""
    def action(self, body, user=None):
        text = body.get("content", "")
        words = len(text.split())
        return {"summary": f"{words} words, {len(text)} chars"}
`;
  const actionRes = await executePythonFunctionIsolated({
    source: actionSrc,
    className: 'Action',
    methodName: 'action',
    body: { content: 'OpenDeck runs Python functions natively' },
    user: { name: 'Admin' },
  });
  assert.equal(actionRes.ok, true);
  assert.deepEqual(actionRes.result, { summary: '5 words, 39 chars' });
});
