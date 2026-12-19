import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAnthropicSseStream,
  parseOllamaNdjsonStream,
  parseOpenAISseStream,
  shouldAttachNativeDataSources,
  StreamingThinkExtractor,
} from './streamParsers.ts';

function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(enc.encode(c));
      }
      controller.close();
    },
  });
}

test('StreamingThinkExtractor splits split-boundary <think> blocks cleanly without leaking tags', () => {
  const deltas: string[] = [];
  let lastReasoning = '';
  const ext = new StreamingThinkExtractor({
    onDelta: (d) => deltas.push(d),
    onReasoning: (r) => {
      lastReasoning = r;
    },
  });

  ext.push('<thi');
  ext.push('nk>Step 1: analyze');
  ext.push(' data</th');
  ext.push('ink>\n\nFinal answer here.');
  const res = ext.flush();

  assert.equal(res.reasoning, 'Step 1: analyze data');
  assert.equal(res.content, 'Final answer here.');
  assert.equal(deltas.join(''), 'Final answer here.');
  assert.equal(lastReasoning, 'Step 1: analyze data');
});

test('parseOpenAISseStream streams content, reasoning_content, tool_calls, and usage', async () => {
  const deltas: string[] = [];
  const reasonings: string[] = [];
  const body = streamFromChunks([
    'data: {"choices":[{"delta":{"reasoning_content":"Checking..."}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"world!"}}]}\n\n',
    'data: {"usage":{"prompt_tokens":12,"completion_tokens":5,"total_tokens":17},"choices":[]}\n\n',
    'data: [DONE]\n\n',
  ]);

  const parsed = await parseOpenAISseStream(body, {
    onDelta: (d) => deltas.push(d),
    onReasoning: (r) => reasonings.push(r),
  });

  assert.equal(parsed.content, 'Hello world!');
  assert.equal(parsed.reasoning, 'Checking...');
  assert.deepEqual(deltas, ['Hello ', 'world!']);
  assert.deepEqual(parsed.usage, { promptTokens: 12, completionTokens: 5, totalTokens: 17 });
});

test('parseOpenAISseStream reconstructs fragmented tool_calls deltas', async () => {
  const body = streamFromChunks([
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"get_pr","arguments":"{\\"sym"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"ice","arguments":"bol\\":\\"BTC\\"}"}}]}}]}\n\n',
    'data: [DONE]\n\n',
  ]);

  const parsed = await parseOpenAISseStream(body);
  assert.equal(parsed.toolCalls.length, 1);
  assert.equal(parsed.toolCalls[0].id, 'call_1');
  assert.equal(parsed.toolCalls[0].name, 'get_price');
  assert.equal(parsed.toolCalls[0].argumentsText, '{"symbol":"BTC"}');
});

test('parseOllamaNdjsonStream streams NDJSON chunks and usage', async () => {
  const deltas: string[] = [];
  const body = streamFromChunks([
    '{"message":{"thinking":"hmm"},"done":false}\n',
    '{"message":{"content":"Hi "},"done":false}\n',
    '{"message":{"content":"there"},"done":true,"prompt_eval_count":10,"eval_count":4}\n',
  ]);

  const parsed = await parseOllamaNdjsonStream(body, {
    onDelta: (d) => deltas.push(d),
  });

  assert.equal(parsed.content, 'Hi there');
  assert.equal(parsed.reasoning, 'hmm');
  assert.deepEqual(deltas, ['Hi ', 'there']);
  assert.deepEqual(parsed.usage, { promptTokens: 10, completionTokens: 4, totalTokens: 14 });
});

test('parseAnthropicSseStream streams text, thinking, and tool_use blocks', async () => {
  const deltas: string[] = [];
  const body = streamFromChunks([
    'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":20,"output_tokens":0}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Fast "}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"reply"}}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":8}}\n\n',
  ]);

  const parsed = await parseAnthropicSseStream(body, {
    onDelta: (d) => deltas.push(d),
  });

  assert.equal(parsed.content, 'Fast reply');
  assert.deepEqual(deltas, ['Fast ', 'reply']);
  assert.deepEqual(parsed.usage, { promptTokens: 20, completionTokens: 8, totalTokens: 28 });
});

test('shouldAttachNativeDataSources skips general/trading prompts and activates for business/DB prompts', () => {
  assert.equal(shouldAttachNativeDataSources('Btc akan naik ga?'), false);
  assert.equal(shouldAttachNativeDataSources('from collections import defaultdict, jelaskan kode ini'), false);
  assert.equal(shouldAttachNativeDataSources('Berapa total revenue dan invoice minggu ini?'), true);
  assert.equal(shouldAttachNativeDataSources('Cek metrik CPU prometheus hari ini'), true);
  assert.equal(
    shouldAttachNativeDataSources('Tampilkan data dari erp_billing', [], ['erp_billing']),
    true
  );
});
