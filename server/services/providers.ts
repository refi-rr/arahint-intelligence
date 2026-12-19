import { GoogleGenAI, type Content } from '@google/genai';
import { extractBase64FromDataUrl, formatPromptWithAttachments } from '../lib/chatAttachments.ts';
import {
  buildDiscoveryCandidateUrls,
  extractDiscoveredModelIds,
} from '../lib/providerUtils.ts';
import { expandToolsForModelExecution } from '../lib/pythonToolEngine.ts';
import {
  parseAnthropicSseStream,
  parseOllamaNdjsonStream,
  parseOpenAISseStream,
} from '../lib/streamParsers.ts';
import { validateSafeExternalUrl } from '../lib/toolEngine.ts';
import type {
  ChatAttachment,
  ModelParameters,
  ProviderRecord,
  ToolCallTrace,
  ToolDefinitionRecord,
} from '../types.ts';
import {
  getGeminiClient,
  toGeminiContents,
  toGeminiFunctionDeclarations,
} from './gemini.ts';
import { executeToolDefinition } from './tools.ts';

export interface CompletionCallbacks {
  onDelta: (chunk: string) => void;
  onToolCall: (trace: ToolCallTrace) => void;
  onReasoning?: (reasoning: string) => void;
}

export interface CompletionHistoryItem {
  role: 'user' | 'assistant' | 'system';
  content: string;
  attachments?: ChatAttachment[];
}

export interface RunCompletionParams {
  provider: ProviderRecord;
  modelId: string;
  systemPrompt: string;
  history: CompletionHistoryItem[];
  tools: ToolDefinitionRecord[];
  userId: string;
  collectionIds: string[];
  modelParams?: ModelParameters;
  signal?: AbortSignal;
  callbacks: CompletionCallbacks;
}

export interface CompletionUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface RunCompletionResult {
  content: string;
  reasoning?: string;
  toolCalls: ToolCallTrace[];
  usage?: CompletionUsage;
}

export function extractThinkBlocks(raw: string): { content: string; reasoning: string } {
  const thinkMatches: string[] = [];
  const stripped = raw
    .replace(/<think>([\s\S]*?)<\/think>/gi, (_m, inner: string) => {
      if (inner.trim()) thinkMatches.push(inner.trim());
      return '';
    })
    .trim();
  return {
    content: stripped,
    reasoning: thinkMatches.join('\n\n'),
  };
}

function summarizeHtmlForModel(rawHtml: string): string {
  return rawHtml
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 4000);
}

function isVisualHtmlString(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const low = val.trim().toLowerCase();
  if (low.length < 16) return false;
  return (
    low.startsWith('<!doctype html') ||
    low.startsWith('<html') ||
    low.startsWith('<svg') ||
    low.includes('plotly-graph-div') ||
    low.includes('plotly.newplot') ||
    (low.includes('<canvas') && low.includes('<script'))
  );
}

function compactToolResultForModel(result: unknown): unknown {
  const renderedNote =
    'Interactive chart/visual HTML has been rendered directly inline in the chat UI for the user. Summarize key insights clearly without claiming charts cannot be rendered or drawing an ASCII replacement.';

  if (isVisualHtmlString(result)) {
    return {
      _type: 'html_response',
      rendered_in_ui: true,
      media_type: 'text/html',
      html_length: result.length,
      note: renderedNote,
      text_summary: summarizeHtmlForModel(result) || 'Rendered interactive HTML chart/output.',
    };
  }

  if (result && typeof result === 'object' && !Array.isArray(result)) {
    const rec = result as Record<string, unknown>;
    if ((rec._type === 'html_response' || rec._type === 'http_response') && typeof rec.html === 'string') {
      const strippedText = summarizeHtmlForModel(rec.html);
      return {
        _type: rec._type,
        rendered_in_ui: true,
        status_code: rec.status_code,
        media_type: rec.media_type,
        html_length: rec.html.length,
        note: renderedNote,
        message: typeof rec.message === 'string' ? rec.message.slice(0, 4000) : undefined,
        text_summary: strippedText || 'Rendered interactive HTML chart/output.',
      };
    }

    // Compact any dict carrying embedded HTML/chart strings or _embeds
    const htmlFieldKeys = ['html', 'chart_html', 'figure_html', 'embed_html', 'svg'];
    const hasEmbeddedVisual =
      (Array.isArray(rec._embeds) && rec._embeds.length > 0) ||
      htmlFieldKeys.some((k) => isVisualHtmlString(rec[k]));

    if (hasEmbeddedVisual) {
      const compacted: Record<string, unknown> = {
        rendered_in_ui: true,
        note: renderedNote,
      };
      for (const [k, v] of Object.entries(rec)) {
        if (k === '_embeds' && Array.isArray(v)) {
          compacted._embeds_count = v.length;
        } else if (htmlFieldKeys.includes(k) && typeof v === 'string') {
          compacted[`${k}_length`] = v.length;
          const summary = summarizeHtmlForModel(v);
          if (summary) compacted[`${k}_summary`] = summary;
        } else {
          compacted[k] = v;
        }
      }
      result = compacted;
    }
  }
  try {
    const serialized = JSON.stringify(result);
    if (serialized.length > 48000) {
      return {
        truncated: true,
        originalLength: serialized.length,
        preview: serialized.slice(0, 32000),
      };
    }
  } catch {
    // ignore
  }
  return result;
}

function resolveThinkingBudget(mp?: ModelParameters): number | undefined {
  if (!mp) return undefined;
  if (typeof mp.thinkingBudget === 'number' && mp.thinkingBudget >= 0) {
    return mp.thinkingBudget;
  }
  switch (mp.reasoningEffort) {
    case 'off':
      return 0;
    case 'low':
      return 1024;
    case 'medium':
      return 4096;
    case 'high':
      return 12288;
    default:
      return undefined;
  }
}

export async function runProviderCompletion(
  params: RunCompletionParams
): Promise<RunCompletionResult> {
  const expandedParams: RunCompletionParams = {
    ...params,
    tools: expandToolsForModelExecution(params.tools),
  };
  switch (expandedParams.provider.type) {
    case 'gemini-builtin':
    case 'gemini':
      return runGeminiCompletion(expandedParams);
    case 'openai-compatible':
      return runOpenAICompatibleCompletion(expandedParams);
    case 'ollama':
      return runOllamaCompletion(expandedParams);
    case 'anthropic':
      return runAnthropicCompletion(expandedParams);
    default:
      throw new Error(`Unsupported provider type: ${expandedParams.provider.type}`);
  }
}

function buildGeminiConfig(params: RunCompletionParams, declarations: unknown[]): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  if (params.systemPrompt.trim()) {
    config.systemInstruction = params.systemPrompt.trim();
  }
  if (declarations.length > 0) {
    config.tools = [{ functionDeclarations: declarations }];
  }

  const mp = params.modelParams;
  if (mp) {
    if (typeof mp.temperature === 'number') config.temperature = mp.temperature;
    if (typeof mp.topP === 'number') config.topP = mp.topP;
    if (typeof mp.topK === 'number') config.topK = mp.topK;
    if (typeof mp.maxTokens === 'number') config.maxOutputTokens = mp.maxTokens;
    if (typeof mp.presencePenalty === 'number') config.presencePenalty = mp.presencePenalty;
    if (typeof mp.frequencyPenalty === 'number') config.frequencyPenalty = mp.frequencyPenalty;
    if (typeof mp.seed === 'number') config.seed = mp.seed;
    if (Array.isArray(mp.stopSequences) && mp.stopSequences.length > 0) {
      config.stopSequences = mp.stopSequences;
    }
    const budget = resolveThinkingBudget(mp);
    if (typeof budget === 'number') {
      config.thinkingConfig = {
        thinkingBudget: budget,
        includeThoughts: budget > 0,
      };
    }
    if (mp.customParams && typeof mp.customParams === 'object') {
      for (const [k, v] of Object.entries(mp.customParams)) {
        if (!(k in config) && k !== 'tools' && k !== 'systemInstruction') {
          config[k] = v;
        }
      }
    }
  }

  return config;
}

function extractGeminiThoughts(response: {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
}): string {
  const parts = response.candidates?.[0]?.content?.parts || [];
  return parts
    .filter((p) => p.thought && typeof p.text === 'string')
    .map((p) => p.text!.trim())
    .filter(Boolean)
    .join('\n\n');
}

function extractGeminiUsage(meta?: {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  totalTokenCount?: number;
}): CompletionUsage | undefined {
  if (!meta) return undefined;
  const promptTokens = Number(meta.promptTokenCount || 0);
  const completionTokens = Number(meta.candidatesTokenCount || 0);
  const totalTokens = Number(meta.totalTokenCount || promptTokens + completionTokens);
  if (totalTokens <= 0) return undefined;
  return { promptTokens, completionTokens, totalTokens };
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('Completion stopped by user.');
    err.name = 'AbortError';
    throw err;
  }
}

async function runGeminiCompletion(params: RunCompletionParams): Promise<RunCompletionResult> {
  throwIfAborted(params.signal);
  const ai =
    params.provider.type === 'gemini' && params.provider.apiKey
      ? new GoogleGenAI({ apiKey: params.provider.apiKey })
      : getGeminiClient();
  const model = params.modelId.trim() || 'gemini-4-hydrogen';

  const declarations = toGeminiFunctionDeclarations(params.tools);
  const contents: Content[] = toGeminiContents(params.history);
  const toolTraces: ToolCallTrace[] = [];

  const config = buildGeminiConfig(params, declarations);
  if (params.signal) {
    config.abortSignal = params.signal;
  }
  let lastUsage: CompletionUsage | undefined;
  let reasoningAccum = '';

  // Up to 4 agentic tool-calling hops with real-time token & thought streaming on every hop
  for (let hop = 0; hop < 4; hop++) {
    throwIfAborted(params.signal);
    const stream = await ai.models.generateContentStream({
      model,
      contents,
      config,
    });

    let fullText = '';
    const hopFunctionCalls: Array<{
      id?: string;
      name?: string;
      args?: Record<string, unknown>;
    }> = [];
    const hopModelParts: Array<Record<string, unknown>> = [];

    for await (const chunk of stream) {
      throwIfAborted(params.signal);
      lastUsage = extractGeminiUsage(chunk.usageMetadata) || lastUsage;

      const rawParts = chunk.candidates?.[0]?.content?.parts;
      if (Array.isArray(rawParts)) {
        for (const p of rawParts) {
          hopModelParts.push(p as Record<string, unknown>);
        }
      }

      const thought = extractGeminiThoughts(chunk as never);
      if (thought) {
        reasoningAccum += (reasoningAccum ? '\n' : '') + thought;
        params.callbacks.onReasoning?.(reasoningAccum);
      }

      if (chunk.functionCalls && chunk.functionCalls.length > 0) {
        for (const fc of chunk.functionCalls) {
          hopFunctionCalls.push({
            id: fc.id,
            name: fc.name,
            args: (fc.args as Record<string, unknown>) || {},
          });
        }
      }

      const delta = chunk.text || '';
      if (delta) {
        fullText += delta;
        params.callbacks.onDelta(delta);
      }
    }

    if (hopFunctionCalls.length > 0) {
      if (hopModelParts.length > 0) {
        contents.push({ role: 'model', parts: hopModelParts as never });
      } else {
        contents.push({
          role: 'model',
          parts: hopFunctionCalls.map((call) => ({
            functionCall: {
              id: call.id,
              name: call.name || 'unknown',
              args: call.args || {},
            },
          })) as never,
        });
      }

      // Execute independent tool calls in parallel for much lower multi-tool latency
      const executed = await Promise.all(
        hopFunctionCalls.map(async (call) => {
          const tool = params.tools.find((t) => t.name === call.name);
          const args = call.args || {};
          const trace = tool
            ? await executeToolDefinition({
                tool,
                args,
                userId: params.userId,
                collectionIds: params.collectionIds,
              })
            : {
                id: call.id || 'unknown',
                name: call.name || 'unknown',
                args,
                result: { error: `Tool "${call.name}" is not enabled.` },
                durationMs: 0,
                status: 'error' as const,
              };
          params.callbacks.onToolCall(trace);
          return { call, trace };
        })
      );

      const responseParts = [];
      for (const { call, trace } of executed) {
        toolTraces.push(trace);
        responseParts.push({
          functionResponse: {
            id: call.id,
            name: call.name || 'unknown',
            response: { result: compactToolResultForModel(trace.result) },
          },
        });
      }

      contents.push({ role: 'user', parts: responseParts });
      continue;
    }

    if (reasoningAccum) params.callbacks.onReasoning?.(reasoningAccum);
    return {
      content: fullText,
      reasoning: reasoningAccum || undefined,
      toolCalls: toolTraces,
      usage: lastUsage,
    };
  }

  // Fallback final turn if tool hops exhausted (streamed)
  const finalConfig = buildGeminiConfig(params, []);
  if (params.signal) {
    finalConfig.abortSignal = params.signal;
  }
  const finalStream = await ai.models.generateContentStream({
    model,
    contents,
    config: finalConfig,
  });
  let finalText = '';
  for await (const chunk of finalStream) {
    throwIfAborted(params.signal);
    lastUsage = extractGeminiUsage(chunk.usageMetadata) || lastUsage;
    const thought = extractGeminiThoughts(chunk as never);
    if (thought) {
      reasoningAccum += (reasoningAccum ? '\n' : '') + thought;
      params.callbacks.onReasoning?.(reasoningAccum);
    }
    const delta = chunk.text || '';
    if (delta) {
      finalText += delta;
      params.callbacks.onDelta(delta);
    }
  }
  if (reasoningAccum) params.callbacks.onReasoning?.(reasoningAccum);
  return {
    content: finalText,
    reasoning: reasoningAccum || undefined,
    toolCalls: toolTraces,
    usage: lastUsage,
  };
}

async function runOpenAICompatibleCompletion(
  params: RunCompletionParams
): Promise<RunCompletionResult> {
  const safeBase = validateSafeExternalUrl(params.provider.baseUrl, {
    allowLocalhostForOllama: true,
  });
  const endpoint = `${safeBase.toString().replace(/\/+$/, '')}/chat/completions`;

  const messages: Array<Record<string, unknown>> = [];
  if (params.systemPrompt.trim()) {
    messages.push({ role: 'system', content: params.systemPrompt.trim() });
  }
  for (const m of params.history) {
    const text = formatPromptWithAttachments(m.content, m.attachments);
    const images = (m.attachments || []).filter(
      (att) => att.kind === 'image' && extractBase64FromDataUrl(att.dataUrl)
    );
    if (images.length > 0) {
      const contentParts: Array<Record<string, unknown>> = [];
      if (text.trim()) {
        contentParts.push({ type: 'text', text });
      }
      for (const img of images) {
        if (img.dataUrl) {
          contentParts.push({ type: 'image_url', image_url: { url: img.dataUrl } });
        }
      }
      messages.push({ role: m.role, content: contentParts });
    } else {
      messages.push({ role: m.role, content: text });
    }
  }

  const openAiTools = params.tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (params.provider.apiKey) {
    headers.Authorization = `Bearer ${params.provider.apiKey}`;
  }

  const mp = params.modelParams;
  const extraBody: Record<string, unknown> = {};
  if (mp) {
    if (typeof mp.temperature === 'number') extraBody.temperature = mp.temperature;
    if (typeof mp.topP === 'number') extraBody.top_p = mp.topP;
    if (typeof mp.maxTokens === 'number') extraBody.max_tokens = mp.maxTokens;
    if (typeof mp.presencePenalty === 'number') extraBody.presence_penalty = mp.presencePenalty;
    if (typeof mp.frequencyPenalty === 'number') extraBody.frequency_penalty = mp.frequencyPenalty;
    if (typeof mp.seed === 'number') extraBody.seed = mp.seed;
    if (Array.isArray(mp.stopSequences) && mp.stopSequences.length > 0) {
      extraBody.stop = mp.stopSequences;
    }
    if (mp.reasoningEffort && mp.reasoningEffort !== 'off') {
      extraBody.reasoning_effort = mp.reasoningEffort;
    }
    if (mp.customParams && typeof mp.customParams === 'object') {
      for (const [k, v] of Object.entries(mp.customParams)) {
        if (!['model', 'messages', 'tools', 'stream'].includes(k)) {
          extraBody[k] = v;
        }
      }
    }
  }

  const toolTraces: ToolCallTrace[] = [];
  let reasoningAccum = '';
  let lastUsage: CompletionUsage | undefined;
  let supportsStreamOptions = true;

  for (let hop = 0; hop < 4; hop++) {
    throwIfAborted(params.signal);

    const buildPayload = (includeStreamOpts: boolean) => ({
      ...extraBody,
      model: params.modelId,
      messages,
      tools: openAiTools.length > 0 ? openAiTools : undefined,
      stream: true,
      ...(includeStreamOpts ? { stream_options: { include_usage: true } } : {}),
    });

    let resp = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal: params.signal,
      body: JSON.stringify(buildPayload(supportsStreamOptions)),
    });

    if (!resp.ok && supportsStreamOptions && (resp.status === 400 || resp.status === 422)) {
      const errText = await resp.text();
      if (/stream_options/i.test(errText)) {
        supportsStreamOptions = false;
        resp = await fetch(endpoint, {
          method: 'POST',
          headers,
          signal: params.signal,
          body: JSON.stringify(buildPayload(false)),
        });
      } else {
        throw new Error(`OpenAI-compatible endpoint error (${resp.status}): ${errText.slice(0, 300)}`);
      }
    }

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`OpenAI-compatible endpoint error (${resp.status}): ${errText.slice(0, 300)}`);
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    let hopContent = '';
    let hopReasoning = '';
    let hopToolCalls: Array<{ id: string; function: { name: string; arguments: string } }> = [];

    if (resp.body && !contentType.includes('application/json')) {
      const prefixReasoning = reasoningAccum;
      const streamed = await parseOpenAISseStream(
        resp.body,
        {
          onDelta: (delta) => params.callbacks.onDelta(delta),
          onReasoning: (r) => {
            const combined = [prefixReasoning, r].filter(Boolean).join('\n\n');
            if (combined) params.callbacks.onReasoning?.(combined);
          },
        },
        params.signal
      );
      hopContent = streamed.content;
      hopReasoning = streamed.reasoning;
      if (streamed.usage) lastUsage = streamed.usage;
      hopToolCalls = streamed.toolCalls.map((tc) => ({
        id: tc.id,
        function: { name: tc.name, arguments: tc.argumentsText },
      }));
    } else {
      // Fallback if upstream server ignores stream:true and returns a standard JSON object
      const data = (await resp.json()) as {
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
        };
        choices?: Array<{
          message?: {
            content?: string | null;
            reasoning_content?: string | null;
            reasoning?: string | null;
            tool_calls?: Array<{
              id: string;
              function: { name: string; arguments: string };
            }>;
          };
        }>;
      };
      if (data.usage) {
        lastUsage = {
          promptTokens: Number(data.usage.prompt_tokens || 0),
          completionTokens: Number(data.usage.completion_tokens || 0),
          totalTokens: Number(
            data.usage.total_tokens ||
              Number(data.usage.prompt_tokens || 0) + Number(data.usage.completion_tokens || 0)
          ),
        };
      }
      const msg = data.choices?.[0]?.message;
      const parsedThink = extractThinkBlocks(msg?.content || '');
      hopContent = parsedThink.content;
      hopReasoning = [msg?.reasoning_content || msg?.reasoning || '', parsedThink.reasoning]
        .filter(Boolean)
        .join('\n\n');
      hopToolCalls = msg?.tool_calls || [];
      if (hopReasoning) {
        const combined = [reasoningAccum, hopReasoning].filter(Boolean).join('\n\n');
        params.callbacks.onReasoning?.(combined);
      }
      if (hopContent && hopToolCalls.length === 0) {
        params.callbacks.onDelta(hopContent);
      }
    }

    if (hopReasoning) {
      reasoningAccum = [reasoningAccum, hopReasoning].filter(Boolean).join('\n\n');
    }

    if (hopToolCalls.length > 0) {
      messages.push({
        role: 'assistant',
        content: hopContent || '',
        tool_calls: hopToolCalls,
      });

      const executed = await Promise.all(
        hopToolCalls.map(async (tc) => {
          const tool = params.tools.find((t) => t.name === tc.function.name);
          let parsedArgs: Record<string, unknown> = {};
          try {
            parsedArgs = JSON.parse(tc.function.arguments || '{}');
          } catch {
            parsedArgs = {};
          }

          const trace = tool
            ? await executeToolDefinition({
                tool,
                args: parsedArgs,
                userId: params.userId,
                collectionIds: params.collectionIds,
              })
            : {
                id: tc.id,
                name: tc.function.name,
                args: parsedArgs,
                result: { error: `Tool "${tc.function.name}" is not enabled.` },
                durationMs: 0,
                status: 'error' as const,
              };
          params.callbacks.onToolCall(trace);
          return { tc, trace };
        })
      );

      for (const { tc, trace } of executed) {
        toolTraces.push(trace);
        messages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: JSON.stringify(compactToolResultForModel(trace.result)),
        });
      }
      continue;
    }

    if (reasoningAccum) params.callbacks.onReasoning?.(reasoningAccum);
    return {
      content: hopContent,
      reasoning: reasoningAccum || undefined,
      toolCalls: toolTraces,
      usage: lastUsage,
    };
  }

  return {
    content: '',
    reasoning: reasoningAccum || undefined,
    toolCalls: toolTraces,
    usage: lastUsage,
  };
}

async function runOllamaCompletion(params: RunCompletionParams): Promise<RunCompletionResult> {
  const safeBase = validateSafeExternalUrl(params.provider.baseUrl, {
    allowLocalhostForOllama: true,
  });
  const ollamaRoot = safeBase.toString().replace(/\/+$/, '').replace(/\/(v1|api)$/i, '');
  const endpoint = `${ollamaRoot}/api/chat`;

  const messages: Array<Record<string, unknown>> = [];
  if (params.systemPrompt.trim()) {
    messages.push({ role: 'system', content: params.systemPrompt.trim() });
  }
  for (const m of params.history) {
    const text = formatPromptWithAttachments(m.content, m.attachments);
    const base64Images = (m.attachments || [])
      .filter((att) => att.kind === 'image')
      .map((att) => extractBase64FromDataUrl(att.dataUrl)?.data)
      .filter((v): v is string => Boolean(v));
    messages.push({
      role: m.role,
      content: text,
      ...(base64Images.length > 0 ? { images: base64Images } : {}),
    });
  }

  const ollamaTools = params.tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));

  const mp = params.modelParams;
  const options: Record<string, unknown> = {};
  if (mp) {
    if (typeof mp.temperature === 'number') options.temperature = mp.temperature;
    if (typeof mp.topP === 'number') options.top_p = mp.topP;
    if (typeof mp.topK === 'number') options.top_k = mp.topK;
    if (typeof mp.maxTokens === 'number') options.num_predict = mp.maxTokens;
    if (typeof mp.seed === 'number') options.seed = mp.seed;
    if (Array.isArray(mp.stopSequences) && mp.stopSequences.length > 0) {
      options.stop = mp.stopSequences;
    }
    if (mp.customParams && typeof mp.customParams === 'object') {
      Object.assign(options, mp.customParams);
    }
  }

  const toolTraces: ToolCallTrace[] = [];
  let reasoningAccum = '';
  let lastUsage: CompletionUsage | undefined;

  for (let hop = 0; hop < 4; hop++) {
    throwIfAborted(params.signal);
    const body: Record<string, unknown> = {
      model: params.modelId,
      messages,
      tools: ollamaTools.length > 0 ? ollamaTools : undefined,
      stream: true,
    };
    if (Object.keys(options).length > 0) body.options = options;
    if (mp?.reasoningEffort && mp.reasoningEffort !== 'off') {
      body.think = true;
    }

    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: params.signal,
      body: JSON.stringify(body),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`Ollama endpoint error (${resp.status}): ${errText.slice(0, 300)}`);
    }

    let hopContent = '';
    let hopReasoning = '';
    let hopToolCalls: Array<{ function: { name: string; arguments: Record<string, unknown> } }> = [];

    if (resp.body) {
      const prefixReasoning = reasoningAccum;
      const streamed = await parseOllamaNdjsonStream(
        resp.body,
        {
          onDelta: (delta) => params.callbacks.onDelta(delta),
          onReasoning: (r) => {
            const combined = [prefixReasoning, r].filter(Boolean).join('\n\n');
            if (combined) params.callbacks.onReasoning?.(combined);
          },
        },
        params.signal
      );
      hopContent = streamed.content;
      hopReasoning = streamed.reasoning;
      hopToolCalls = streamed.toolCalls;
      if (streamed.usage) lastUsage = streamed.usage;
    }

    if (hopReasoning) {
      reasoningAccum = [reasoningAccum, hopReasoning].filter(Boolean).join('\n\n');
    }

    if (hopToolCalls.length > 0) {
      messages.push({
        role: 'assistant',
        content: hopContent || '',
        tool_calls: hopToolCalls,
      });

      const executed = await Promise.all(
        hopToolCalls.map(async (tc) => {
          const tool = params.tools.find((t) => t.name === tc.function.name);
          const args =
            tc.function.arguments && typeof tc.function.arguments === 'object'
              ? tc.function.arguments
              : {};
          const trace = tool
            ? await executeToolDefinition({
                tool,
                args,
                userId: params.userId,
                collectionIds: params.collectionIds,
              })
            : {
                id: `ollama-${hop}-${tc.function.name}`,
                name: tc.function.name,
                args,
                result: { error: `Tool "${tc.function.name}" is not enabled.` },
                durationMs: 0,
                status: 'error' as const,
              };
          params.callbacks.onToolCall(trace);
          return { tc, trace };
        })
      );

      for (const { tc, trace } of executed) {
        toolTraces.push(trace);
        messages.push({
          role: 'tool',
          tool_name: tc.function.name,
          content: JSON.stringify(compactToolResultForModel(trace.result)),
        });
      }
      continue;
    }

    if (reasoningAccum) params.callbacks.onReasoning?.(reasoningAccum);
    return {
      content: hopContent,
      reasoning: reasoningAccum || undefined,
      toolCalls: toolTraces,
      usage: lastUsage,
    };
  }

  return {
    content: '',
    reasoning: reasoningAccum || undefined,
    toolCalls: toolTraces,
    usage: lastUsage,
  };
}

async function runAnthropicCompletion(params: RunCompletionParams): Promise<RunCompletionResult> {
  const safeBase = validateSafeExternalUrl(params.provider.baseUrl, { requireHttps: true });
  const anthropicRoot = safeBase.toString().replace(/\/+$/, '').replace(/\/v1$/i, '');
  const endpoint = `${anthropicRoot}/v1/messages`;

  const mp = params.modelParams;
  const maxTokens = typeof mp?.maxTokens === 'number' ? mp.maxTokens : 2048;
  const budget = resolveThinkingBudget(mp);

  const anthropicMessages: Array<Record<string, unknown>> = params.history
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => {
      const text = formatPromptWithAttachments(m.content, m.attachments);
      const images = (m.attachments || [])
        .filter((att) => att.kind === 'image')
        .map((att) => extractBase64FromDataUrl(att.dataUrl))
        .filter((v): v is { mimeType: string; data: string } => Boolean(v));
      if (images.length > 0) {
        const blocks: Array<Record<string, unknown>> = [];
        if (text.trim()) blocks.push({ type: 'text', text });
        for (const img of images) {
          blocks.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: img.mimeType,
              data: img.data,
            },
          });
        }
        return { role: m.role, content: blocks };
      }
      return { role: m.role, content: text };
    });

  const anthropicTools = params.tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));

  const extraAnthropic: Record<string, unknown> = {};
  if (mp) {
    if (typeof mp.temperature === 'number' && !budget) extraAnthropic.temperature = mp.temperature;
    if (typeof mp.topP === 'number') extraAnthropic.top_p = mp.topP;
    if (typeof mp.topK === 'number') extraAnthropic.top_k = mp.topK;
    if (Array.isArray(mp.stopSequences) && mp.stopSequences.length > 0) {
      extraAnthropic.stop_sequences = mp.stopSequences;
    }
    if (typeof budget === 'number' && budget >= 1024) {
      extraAnthropic.thinking = { type: 'enabled', budget_tokens: budget };
    }
    if (mp.customParams && typeof mp.customParams === 'object') {
      for (const [k, v] of Object.entries(mp.customParams)) {
        if (!['model', 'messages', 'system', 'tools'].includes(k)) {
          extraAnthropic[k] = v;
        }
      }
    }
  }

  const toolTraces: ToolCallTrace[] = [];
  let reasoningAccum = '';
  let lastUsage: CompletionUsage | undefined;

  for (let hop = 0; hop < 4; hop++) {
    throwIfAborted(params.signal);
    const body: Record<string, unknown> = {
      ...extraAnthropic,
      model: params.modelId,
      max_tokens: budget && budget >= maxTokens ? budget + 1024 : maxTokens,
      system: params.systemPrompt || undefined,
      messages: anthropicMessages,
      stream: true,
      ...(anthropicTools.length > 0 ? { tools: anthropicTools } : {}),
    };

    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': params.provider.apiKey,
        'anthropic-version': '2023-06-01',
      },
      signal: params.signal,
      body: JSON.stringify(body),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`Anthropic endpoint error (${resp.status}): ${errText.slice(0, 300)}`);
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    let blocks: Array<{
      type: string;
      text?: string;
      thinking?: string;
      id?: string;
      name?: string;
      input?: Record<string, unknown>;
    }> = [];
    let hopText = '';
    let hopThinking = '';

    if (resp.body && !contentType.includes('application/json')) {
      const prefixReasoning = reasoningAccum;
      const streamed = await parseAnthropicSseStream(
        resp.body,
        {
          onDelta: (delta) => params.callbacks.onDelta(delta),
          onReasoning: (r) => {
            const combined = [prefixReasoning, r].filter(Boolean).join('\n\n');
            if (combined) params.callbacks.onReasoning?.(combined);
          },
        },
        params.signal
      );
      blocks = streamed.blocks;
      hopText = streamed.content;
      hopThinking = streamed.reasoning;
      if (streamed.usage) lastUsage = streamed.usage;
    } else {
      const data = (await resp.json()) as {
        usage?: { input_tokens?: number; output_tokens?: number };
        content?: typeof blocks;
      };
      if (data.usage) {
        lastUsage = {
          promptTokens: Number(data.usage.input_tokens || 0),
          completionTokens: Number(data.usage.output_tokens || 0),
          totalTokens: Number(data.usage.input_tokens || 0) + Number(data.usage.output_tokens || 0),
        };
      }
      blocks = data.content || [];
      hopThinking = blocks
        .filter((b) => b.type === 'thinking' && b.thinking)
        .map((b) => b.thinking!)
        .join('\n\n');
      hopText = blocks
        .filter((b) => b.type === 'text' && b.text)
        .map((b) => b.text!)
        .join('\n');
      if (hopThinking) {
        params.callbacks.onReasoning?.([reasoningAccum, hopThinking].filter(Boolean).join('\n\n'));
      }
      if (hopText && !blocks.some((b) => b.type === 'tool_use')) {
        params.callbacks.onDelta(hopText);
      }
    }

    if (hopThinking) {
      reasoningAccum = [reasoningAccum, hopThinking].filter(Boolean).join('\n\n');
    }

    const toolUses = blocks.filter((b) => b.type === 'tool_use' && b.name && b.id);
    if (toolUses.length > 0) {
      anthropicMessages.push({ role: 'assistant', content: blocks });
      const executed = await Promise.all(
        toolUses.map(async (tu) => {
          const tool = params.tools.find((t) => t.name === tu.name);
          const args = tu.input && typeof tu.input === 'object' ? tu.input : {};
          const trace = tool
            ? await executeToolDefinition({
                tool,
                args,
                userId: params.userId,
                collectionIds: params.collectionIds,
              })
            : {
                id: tu.id!,
                name: tu.name!,
                args,
                result: { error: `Tool "${tu.name}" is not enabled.` },
                durationMs: 0,
                status: 'error' as const,
              };
          params.callbacks.onToolCall(trace);
          return { tu, trace };
        })
      );

      const toolResultBlocks: Array<Record<string, unknown>> = [];
      for (const { tu, trace } of executed) {
        toolTraces.push(trace);
        toolResultBlocks.push({
          type: 'tool_result',
          tool_use_id: tu.id!,
          content: JSON.stringify(compactToolResultForModel(trace.result)),
          is_error: trace.status === 'error',
        });
      }
      anthropicMessages.push({ role: 'user', content: toolResultBlocks });
      continue;
    }

    if (reasoningAccum) params.callbacks.onReasoning?.(reasoningAccum);
    return {
      content: hopText,
      reasoning: reasoningAccum || undefined,
      toolCalls: toolTraces,
      usage: lastUsage,
    };
  }

  return {
    content: '',
    reasoning: reasoningAccum || undefined,
    toolCalls: toolTraces,
    usage: lastUsage,
  };
}

export async function discoverProviderModels(
  provider: Pick<ProviderRecord, 'type' | 'baseUrl' | 'apiKey' | 'models'>
): Promise<{ ok: boolean; models: string[]; message: string }> {
  if (provider.type === 'gemini-builtin') {
    const models =
      provider.models.length > 0
        ? provider.models
        : ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
    return {
      ok: true,
      models,
      message: `Built-in Gemini server SDK is ready with ${models.length} active model(s).`,
    };
  }

  try {
    const safeBase = validateSafeExternalUrl(provider.baseUrl, {
      allowLocalhostForOllama:
        provider.type === 'ollama' ||
        provider.type === 'openai-compatible' ||
        provider.type === 'anthropic',
      requireHttps: provider.type === 'gemini',
    });

    if (provider.type === 'gemini' && !provider.apiKey) {
      return {
        ok: false,
        models: provider.models,
        message: 'Enter a Gemini API Key first to auto-detect available models.',
      };
    }

    const candidates = buildDiscoveryCandidateUrls(provider.type, safeBase.toString());
    let lastError = 'Endpoint did not return any models.';

    for (const rawCandidateUrl of candidates) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const headers: Record<string, string> = {};
        let fetchUrl = rawCandidateUrl;

        if (provider.type === 'openai-compatible' && provider.apiKey) {
          headers.Authorization = `Bearer ${provider.apiKey}`;
        } else if (provider.type === 'anthropic') {
          if (!provider.apiKey) {
            return {
              ok: true,
              models: provider.models,
              message: 'Anthropic endpoint reachable (add an API key to auto-detect models).',
            };
          }
          headers['x-api-key'] = provider.apiKey;
          headers['anthropic-version'] = '2023-06-01';
        } else if (provider.type === 'gemini' && provider.apiKey) {
          const urlObj = new URL(rawCandidateUrl);
          urlObj.searchParams.set('key', provider.apiKey);
          fetchUrl = urlObj.toString();
        }

        const resp = await fetch(fetchUrl, {
          headers,
          signal: controller.signal,
        });

        if (!resp.ok) {
          const errText = await resp.text().catch(() => '');
          lastError = `HTTP ${resp.status} from ${rawCandidateUrl}${errText ? `: ${errText.slice(0, 140)}` : ''}`;
          continue;
        }

        const data = (await resp.json()) as unknown;
        const models = extractDiscoveredModelIds(provider.type, data);
        if (models.length > 0) {
          return {
            ok: true,
            models,
            message: `Auto-detected ${models.length} model(s) from ${rawCandidateUrl}.`,
          };
        }

        lastError = `Connected to ${rawCandidateUrl}, but 0 models were returned.`;
      } catch (innerErr) {
        lastError = innerErr instanceof Error ? innerErr.message : String(innerErr);
      } finally {
        clearTimeout(timeout);
      }
    }

    const isLoopback = /127\.0\.0\.1|localhost/i.test(safeBase.hostname);
    const hint = isLoopback
      ? ' If backend runs inside Docker, try http://host.docker.internal:<port> instead of 127.0.0.1.'
      : '';
    return {
      ok: false,
      models: provider.models,
      message: `${lastError}${hint}`,
    };
  } catch (err) {
    return {
      ok: false,
      models: provider.models,
      message: err instanceof Error ? err.message : 'Unable to reach provider endpoint.',
    };
  }
}
