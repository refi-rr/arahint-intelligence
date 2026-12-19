import type { CompletionUsage } from '../services/providers.ts';

export interface StreamedToolCall {
  id: string;
  name: string;
  argumentsText: string;
}

export interface ParsedStreamResult {
  content: string;
  reasoning: string;
  toolCalls: StreamedToolCall[];
  usage?: CompletionUsage;
}

export interface StreamEmitCallbacks {
  onDelta?: (delta: string) => void;
  onReasoning?: (accumulatedReasoning: string) => void;
}

/**
 * Incrementally separates `<think>...</think>` blocks from visible text during streaming
 * so thinking tags never flash in the user's message bubble while streaming.
 */
export class StreamingThinkExtractor {
  private insideThink = false;
  private carry = '';
  private content = '';
  private reasoning = '';

  constructor(private readonly callbacks: StreamEmitCallbacks = {}) {}

  push(chunk: string): void {
    if (!chunk) return;
    let buf = this.carry + chunk;
    this.carry = '';

    while (buf.length > 0) {
      if (!this.insideThink) {
        const openIdx = buf.search(/<think>/i);
        if (openIdx !== -1) {
          const before = buf.slice(0, openIdx);
          this.emitContent(before);
          buf = buf.slice(openIdx + 7);
          this.insideThink = true;
          continue;
        }
        // Hold back potential partial `<think>` tag at end of buffer
        const partialIdx = this.findPartialTagSuffix(buf, '<think>');
        if (partialIdx !== -1) {
          this.emitContent(buf.slice(0, partialIdx));
          this.carry = buf.slice(partialIdx);
          return;
        }
        this.emitContent(buf);
        return;
      } else {
        const closeIdx = buf.search(/<\/think>/i);
        if (closeIdx !== -1) {
          const inside = buf.slice(0, closeIdx);
          this.emitReasoning(inside);
          buf = buf.slice(closeIdx + 8);
          this.insideThink = false;
          continue;
        }
        const partialIdx = this.findPartialTagSuffix(buf, '</think>');
        if (partialIdx !== -1) {
          this.emitReasoning(buf.slice(0, partialIdx));
          this.carry = buf.slice(partialIdx);
          return;
        }
        this.emitReasoning(buf);
        return;
      }
    }
  }

  pushExplicitReasoning(delta: string): void {
    if (!delta) return;
    this.emitReasoning(delta);
  }

  flush(): { content: string; reasoning: string } {
    if (this.carry) {
      if (this.insideThink) {
        this.emitReasoning(this.carry);
      } else {
        this.emitContent(this.carry);
      }
      this.carry = '';
    }
    return {
      content: this.content.trim(),
      reasoning: this.reasoning.trim(),
    };
  }

  private findPartialTagSuffix(buf: string, tag: string): number {
    const lower = buf.toLowerCase();
    const maxLen = Math.min(tag.length - 1, lower.length);
    for (let len = maxLen; len >= 1; len--) {
      if (lower.endsWith(tag.slice(0, len))) {
        return buf.length - len;
      }
    }
    return -1;
  }

  private emitContent(text: string): void {
    if (!text) return;
    // Strip leading newlines immediately after a closing </think> tag when no content emitted yet
    let clean = text;
    if (!this.content) {
      clean = clean.replace(/^\s+/, '');
      if (!clean) return;
    }
    this.content += clean;
    this.callbacks.onDelta?.(clean);
  }

  private emitReasoning(text: string): void {
    if (!text) return;
    this.reasoning += text;
    this.callbacks.onReasoning?.(this.reasoning.trim());
  }
}

/**
 * Parses an OpenAI-compatible SSE stream (`stream: true`) incrementally into
 * live text deltas, reasoning deltas, tool calls, and usage metadata.
 */
export async function parseOpenAISseStream(
  body: ReadableStream<Uint8Array>,
  callbacks: StreamEmitCallbacks = {},
  signal?: AbortSignal
): Promise<ParsedStreamResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const extractor = new StreamingThinkExtractor(callbacks);
  const toolMap = new Map<number, StreamedToolCall>();
  let usage: CompletionUsage | undefined;
  let buffer = '';

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line || !line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;

    let parsed: {
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
      choices?: Array<{
        delta?: {
          content?: string | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    };

    try {
      parsed = JSON.parse(payload);
    } catch {
      return;
    }

    if (parsed.usage) {
      const promptTokens = Number(parsed.usage.prompt_tokens || 0);
      const completionTokens = Number(parsed.usage.completion_tokens || 0);
      const totalTokens = Number(parsed.usage.total_tokens || promptTokens + completionTokens);
      if (totalTokens > 0) {
        usage = { promptTokens, completionTokens, totalTokens };
      }
    }

    const delta = parsed.choices?.[0]?.delta;
    if (!delta) return;

    const reasoningDelta = delta.reasoning_content || delta.reasoning;
    if (typeof reasoningDelta === 'string' && reasoningDelta) {
      extractor.pushExplicitReasoning(reasoningDelta);
    }

    if (typeof delta.content === 'string' && delta.content) {
      extractor.push(delta.content);
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = typeof tc.index === 'number' ? tc.index : toolMap.size;
        const existing = toolMap.get(idx) || {
          id: tc.id || `call_${idx}`,
          name: '',
          argumentsText: '',
        };
        if (tc.id) existing.id = tc.id;
        if (tc.function?.name) existing.name += tc.function.name;
        if (tc.function?.arguments) existing.argumentsText += tc.function.arguments;
        toolMap.set(idx, existing);
      }
    }
  };

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        break;
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let nlIdx = buffer.indexOf('\n');
      while (nlIdx !== -1) {
        const line = buffer.slice(0, nlIdx);
        buffer = buffer.slice(nlIdx + 1);
        processLine(line);
        nlIdx = buffer.indexOf('\n');
      }
    }
    if (buffer.trim()) {
      processLine(buffer);
    }
  } finally {
    reader.releaseLock();
  }

  const flushed = extractor.flush();
  const toolCalls = Array.from(toolMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v)
    .filter((tc) => Boolean(tc.name));

  return {
    content: flushed.content,
    reasoning: flushed.reasoning,
    toolCalls,
    usage,
  };
}

/**
 * Parses an Ollama `/api/chat` NDJSON stream (`stream: true`) incrementally.
 */
export async function parseOllamaNdjsonStream(
  body: ReadableStream<Uint8Array>,
  callbacks: StreamEmitCallbacks = {},
  signal?: AbortSignal
): Promise<{
  content: string;
  reasoning: string;
  toolCalls: Array<{ function: { name: string; arguments: Record<string, unknown> } }>;
  usage?: CompletionUsage;
}> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const extractor = new StreamingThinkExtractor(callbacks);
  const toolCalls: Array<{ function: { name: string; arguments: Record<string, unknown> } }> = [];
  let usage: CompletionUsage | undefined;
  let buffer = '';

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line) return;
    let parsed: {
      prompt_eval_count?: number;
      eval_count?: number;
      message?: {
        content?: string;
        thinking?: string;
        tool_calls?: Array<{ function: { name: string; arguments: Record<string, unknown> } }>;
      };
    };
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }

    if (typeof parsed.prompt_eval_count === 'number' || typeof parsed.eval_count === 'number') {
      usage = {
        promptTokens: Number(parsed.prompt_eval_count || 0),
        completionTokens: Number(parsed.eval_count || 0),
        totalTokens: Number(parsed.prompt_eval_count || 0) + Number(parsed.eval_count || 0),
      };
    }

    if (parsed.message?.thinking) {
      extractor.pushExplicitReasoning(parsed.message.thinking);
    }
    if (parsed.message?.content) {
      extractor.push(parsed.message.content);
    }
    if (Array.isArray(parsed.message?.tool_calls) && parsed.message.tool_calls.length > 0) {
      toolCalls.push(...parsed.message.tool_calls);
    }
  };

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        break;
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nlIdx = buffer.indexOf('\n');
      while (nlIdx !== -1) {
        processLine(buffer.slice(0, nlIdx));
        buffer = buffer.slice(nlIdx + 1);
        nlIdx = buffer.indexOf('\n');
      }
    }
    if (buffer.trim()) processLine(buffer);
  } finally {
    reader.releaseLock();
  }

  const flushed = extractor.flush();
  return {
    content: flushed.content,
    reasoning: flushed.reasoning,
    toolCalls,
    usage,
  };
}

/**
 * Parses an Anthropic `/v1/messages` SSE stream (`stream: true`) incrementally.
 */
export async function parseAnthropicSseStream(
  body: ReadableStream<Uint8Array>,
  callbacks: StreamEmitCallbacks = {},
  signal?: AbortSignal
): Promise<{
  content: string;
  reasoning: string;
  blocks: Array<{
    type: string;
    text?: string;
    thinking?: string;
    id?: string;
    name?: string;
    input?: Record<string, unknown>;
  }>;
  usage?: CompletionUsage;
}> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let content = '';
  let reasoning = '';
  let inputTokens = 0;
  let outputTokens = 0;
  let buffer = '';

  const activeBlocks = new Map<
    number,
    {
      type: string;
      text: string;
      thinking: string;
      id?: string;
      name?: string;
      inputJson: string;
    }
  >();

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload) return;

    let ev: {
      type?: string;
      index?: number;
      message?: { usage?: { input_tokens?: number; output_tokens?: number } };
      usage?: { output_tokens?: number };
      content_block?: { type: string; id?: string; name?: string; text?: string; thinking?: string };
      delta?: {
        type?: string;
        text?: string;
        thinking?: string;
        partial_json?: string;
      };
    };

    try {
      ev = JSON.parse(payload);
    } catch {
      return;
    }

    if (ev.type === 'message_start' && ev.message?.usage) {
      inputTokens = Number(ev.message.usage.input_tokens || 0);
      outputTokens = Number(ev.message.usage.output_tokens || 0);
    } else if (ev.type === 'message_delta' && ev.usage) {
      outputTokens = Number(ev.usage.output_tokens || outputTokens);
    } else if (ev.type === 'content_block_start' && typeof ev.index === 'number' && ev.content_block) {
      activeBlocks.set(ev.index, {
        type: ev.content_block.type,
        text: ev.content_block.text || '',
        thinking: ev.content_block.thinking || '',
        id: ev.content_block.id,
        name: ev.content_block.name,
        inputJson: '',
      });
    } else if (ev.type === 'content_block_delta' && typeof ev.index === 'number' && ev.delta) {
      const blk = activeBlocks.get(ev.index);
      if (!blk) return;
      if (ev.delta.type === 'text_delta' && ev.delta.text) {
        blk.text += ev.delta.text;
        content += ev.delta.text;
        callbacks.onDelta?.(ev.delta.text);
      } else if (ev.delta.type === 'thinking_delta' && ev.delta.thinking) {
        blk.thinking += ev.delta.thinking;
        reasoning += ev.delta.thinking;
        callbacks.onReasoning?.(reasoning.trim());
      } else if (ev.delta.type === 'input_json_delta' && ev.delta.partial_json) {
        blk.inputJson += ev.delta.partial_json;
      }
    }
  };

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        break;
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nlIdx = buffer.indexOf('\n');
      while (nlIdx !== -1) {
        processLine(buffer.slice(0, nlIdx));
        buffer = buffer.slice(nlIdx + 1);
        nlIdx = buffer.indexOf('\n');
      }
    }
    if (buffer.trim()) processLine(buffer);
  } finally {
    reader.releaseLock();
  }

  const blocks = Array.from(activeBlocks.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, b]) => {
      if (b.type === 'tool_use') {
        let parsedInput: Record<string, unknown> = {};
        try {
          parsedInput = b.inputJson ? (JSON.parse(b.inputJson) as Record<string, unknown>) : {};
        } catch {
          parsedInput = {};
        }
        return {
          type: 'tool_use',
          id: b.id,
          name: b.name,
          input: parsedInput,
        };
      }
      if (b.type === 'thinking') {
        return { type: 'thinking', thinking: b.thinking };
      }
      return { type: 'text', text: b.text };
    });

  const totalTokens = inputTokens + outputTokens;
  return {
    content: content.trim(),
    reasoning: reasoning.trim(),
    blocks,
    usage: totalTokens > 0 ? { promptTokens: inputTokens, completionTokens: outputTokens, totalTokens } : undefined,
  };
}

const DATA_SOURCE_INTENT_PATTERN =
  /\b(revenue|omzet|omset|penjualan|sales|order|orders|pesanan|invoice|tagihan|faktur|customer|customers|pelanggan|klien|client|ticket|tickets|tiket|sla|mrr|arr|kpi|erp|crm|database|basis\s*data|query|sql|tabel|table|prometheus|promql|metrik|metrics|uptime|cpu|memory|latency|data\s*source|connected\s*data|laporan\s*(keuangan|penjualan|mingguan|bulanan)|report\s*(sales|revenue|finance)|transaksi|transaction)\b/i;

/**
 * Decides whether a chat prompt likely requires connected enterprise read-only Data Sources.
 * Skipping irrelevant DB/API schemas & native tool declarations on general/coding/trading prompts
 * saves ~600-1500 prompt tokens per turn and avoids unnecessary LLM tool-planning latency.
 */
export function shouldAttachNativeDataSources(
  userPrompt: string,
  recentHistoryText: string[] = [],
  sourceHints: string[] = []
): boolean {
  const combined = [userPrompt, ...recentHistoryText.slice(-2)].join(' ').trim();
  if (!combined) return false;
  if (DATA_SOURCE_INTENT_PATTERN.test(combined)) return true;

  const lower = combined.toLowerCase();
  for (const hint of sourceHints) {
    const clean = hint.trim().toLowerCase();
    if (clean.length >= 4 && lower.includes(clean)) {
      return true;
    }
  }
  return false;
}
