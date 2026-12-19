import {
  GoogleGenAI,
  Type,
  type Content,
  type FunctionDeclaration,
  type Part,
  type Schema,
} from '@google/genai';
import { extractBase64FromDataUrl, formatPromptWithAttachments } from '../lib/chatAttachments.ts';
import type { ChatAttachment, ToolDefinitionRecord, ToolParametersSchema } from '../types.ts';

let clientInstance: GoogleGenAI | null = null;

export const EMBEDDING_DIMENSION = 768;

interface CachedEmbeddingEntry {
  vector: number[];
  expiresAt: number;
}

const MAX_EMBEDDING_CACHE = 500;
const EMBEDDING_CACHE_TTL_MS = 30 * 60 * 1000;
const embeddingCache = new Map<string, CachedEmbeddingEntry>();

function getCachedEmbedding(text: string): number[] | null {
  const key = text.trim().toLowerCase();
  const entry = embeddingCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    embeddingCache.delete(key);
    return null;
  }
  // Refresh LRU order
  embeddingCache.delete(key);
  embeddingCache.set(key, entry);
  return entry.vector;
}

function setCachedEmbedding(text: string, vector: number[]): void {
  const key = text.trim().toLowerCase();
  if (embeddingCache.size >= MAX_EMBEDDING_CACHE) {
    const oldestKey = embeddingCache.keys().next().value;
    if (oldestKey) embeddingCache.delete(oldestKey);
  }
  embeddingCache.set(key, {
    vector,
    expiresAt: Date.now() + EMBEDDING_CACHE_TTL_MS,
  });
}

/**
 * Fast, deterministic 768-dimensional L2-normalized feature-hashing embedding fallback
 * used when offline or when no external embedding API key is configured, ensuring every
 * knowledge chunk is always converted into a 768-d vector for pgvector / cosine search.
 */
export function computeDeterministicEmbedding768(text: string): number[] {
  const vec = new Float64Array(EMBEDDING_DIMENSION);
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u024f]+/g, ' ')
    .trim();

  if (!cleaned) {
    vec[0] = 1;
    return Array.from(vec);
  }

  const words = cleaned.split(/\s+/).filter(Boolean);
  for (let wIdx = 0; wIdx < words.length; wIdx++) {
    const word = words[wIdx];
    // Word unigram hash
    let h1 = 2166136261;
    for (let i = 0; i < word.length; i++) {
      h1 ^= word.charCodeAt(i);
      h1 = Math.imul(h1, 16777619);
    }
    const bucket1 = Math.abs(h1) % EMBEDDING_DIMENSION;
    const sign1 = (h1 & 1) === 0 ? 1 : -1;
    vec[bucket1] += sign1 * 1.4;

    // Character 3-grams for subword/typo resilience
    const padded = `^${word}$`;
    for (let i = 0; i <= padded.length - 3; i++) {
      let h2 = 5381;
      h2 = ((h2 << 5) + h2) ^ padded.charCodeAt(i);
      h2 = ((h2 << 5) + h2) ^ padded.charCodeAt(i + 1);
      h2 = ((h2 << 5) + h2) ^ padded.charCodeAt(i + 2);
      const bucket2 = Math.abs(h2) % EMBEDDING_DIMENSION;
      const sign2 = (h2 & 1) === 0 ? 1 : -1;
      vec[bucket2] += sign2 * 0.45;
    }
  }

  // L2 normalize to unit vector for fast cosine similarity
  let normSq = 0;
  for (let i = 0; i < EMBEDDING_DIMENSION; i++) {
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq) || 1;
  const out = new Array<number>(EMBEDDING_DIMENSION);
  for (let i = 0; i < EMBEDDING_DIMENSION; i++) {
    out[i] = Number((vec[i] / norm).toFixed(6));
  }
  return out;
}

function normalizeDimension768(values: number[]): number[] {
  if (values.length === EMBEDDING_DIMENSION) return values;
  if (values.length > EMBEDDING_DIMENSION) {
    const sliced = values.slice(0, EMBEDDING_DIMENSION);
    let normSq = 0;
    for (const v of sliced) normSq += v * v;
    const norm = Math.sqrt(normSq) || 1;
    return sliced.map((v) => Number((v / norm).toFixed(6)));
  }
  const padded = new Array<number>(EMBEDDING_DIMENSION).fill(0);
  for (let i = 0; i < values.length; i++) padded[i] = values[i];
  return padded;
}

export function hasGeminiServerKey(): boolean {
  const key = process.env.GEMINI_API_KEY?.trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

export function getGeminiClient(): GoogleGenAI {
  if (!hasGeminiServerKey()) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the host server. Please configure it in Settings > Secrets.'
    );
  }
  if (!clientInstance) {
    clientInstance = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return clientInstance;
}

export async function generateGeminiEmbeddings(texts: string[]): Promise<(number[] | null)[]> {
  if (texts.length === 0) return [];

  const results: (number[] | null)[] = new Array(texts.length).fill(null);
  const uncachedIndices: number[] = [];
  const uncachedTexts: string[] = [];

  for (let i = 0; i < texts.length; i++) {
    const cached = getCachedEmbedding(texts[i]);
    if (cached) {
      results[i] = cached;
    } else {
      uncachedIndices.push(i);
      uncachedTexts.push(texts[i]);
    }
  }

  if (uncachedTexts.length === 0) {
    return results;
  }

  if (hasGeminiServerKey()) {
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    try {
      const ai = getGeminiClient();
      const result = await Promise.race([
        ai.models.embedContent({
          model: 'gemini-embedding-001',
          contents: uncachedTexts,
          config: {
            outputDimensionality: EMBEDDING_DIMENSION,
          },
        }),
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => reject(new Error('Embedding request timed out')), 2500);
        }),
      ]);
      const embeddings = result.embeddings || [];
      for (let j = 0; j < uncachedIndices.length; j++) {
        const targetIdx = uncachedIndices[j];
        const rawVals = embeddings[j]?.values;
        const vec =
          rawVals && rawVals.length > 0
            ? normalizeDimension768(rawVals)
            : computeDeterministicEmbedding768(uncachedTexts[j]);
        results[targetIdx] = vec;
        setCachedEmbedding(uncachedTexts[j], vec);
      }
      return results;
    } catch {
      // Fall through to deterministic 768-d local vector projection
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
  }

  for (let j = 0; j < uncachedIndices.length; j++) {
    const targetIdx = uncachedIndices[j];
    const vec = computeDeterministicEmbedding768(uncachedTexts[j]);
    results[targetIdx] = vec;
    setCachedEmbedding(uncachedTexts[j], vec);
  }

  return results;
}

function mapParamTypeToGemini(typeName: string): Type {
  switch (typeName) {
    case 'number':
      return Type.NUMBER;
    case 'boolean':
      return Type.BOOLEAN;
    case 'array':
      return Type.ARRAY;
    case 'object':
      return Type.OBJECT;
    default:
      return Type.STRING;
  }
}

export function toGeminiFunctionDeclarations(
  tools: ToolDefinitionRecord[]
): FunctionDeclaration[] {
  return tools.map((tool) => {
    const schema: ToolParametersSchema = tool.parameters;
    const properties: Record<string, Schema> = {};
    for (const [key, prop] of Object.entries(schema.properties || {})) {
      const mappedType = mapParamTypeToGemini(prop.type);
      const entry: Schema = {
        type: mappedType,
        description: prop.description || key,
      };
      if (mappedType === Type.ARRAY) {
        const inferredItemType = prop.items?.type
          ? mapParamTypeToGemini(prop.items.type)
          : /(number|numeric|float|int|price|amount|score|vals|values)/i.test(
                `${key} ${prop.description || ''}`
              )
            ? Type.NUMBER
            : Type.STRING;
        entry.items = { type: inferredItemType };
      }
      if (Array.isArray(prop.enum) && prop.enum.length > 0) {
        entry.enum = prop.enum;
      }
      properties[key] = entry;
    }

    const hasProps = Object.keys(properties).length > 0;
    const decl: FunctionDeclaration = {
      name: tool.name,
      description: tool.description,
    };
    if (hasProps) {
      decl.parameters = {
        type: Type.OBJECT,
        properties,
        required: schema.required && schema.required.length > 0 ? schema.required : undefined,
      };
    }
    return decl;
  });
}

export function toGeminiContents(
  history: Array<{
    role: 'user' | 'assistant' | 'system';
    content: string;
    attachments?: ChatAttachment[];
  }>
): Content[] {
  return history
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => {
      const formattedText = formatPromptWithAttachments(m.content, m.attachments);
      const parts: Part[] = [];
      if (formattedText.trim()) {
        parts.push({ text: formattedText });
      }
      for (const att of m.attachments || []) {
        if (att.kind === 'image') {
          const parsed = extractBase64FromDataUrl(att.dataUrl);
          if (parsed) {
            parts.push({
              inlineData: {
                mimeType: parsed.mimeType,
                data: parsed.data,
              },
            });
          }
        }
      }
      if (parts.length === 0) {
        parts.push({ text: m.content || ' ' });
      }
      return {
        role: m.role === 'assistant' ? 'model' : 'user',
        parts,
      };
    });
}
