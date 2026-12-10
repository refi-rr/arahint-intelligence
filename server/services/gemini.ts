import { GoogleGenAI, Type, type Content, type FunctionDeclaration } from '@google/genai';
import type { ToolDefinitionRecord, ToolParametersSchema } from '../types.ts';

let clientInstance: GoogleGenAI | null = null;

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
  if (!hasGeminiServerKey() || texts.length === 0) {
    return texts.map(() => null);
  }
  try {
    const ai = getGeminiClient();
    const result = await ai.models.embedContent({
      model: 'gemini-embedding-2',
      contents: texts,
    });
    const embeddings = result.embeddings || [];
    return texts.map((_, idx) => embeddings[idx]?.values ?? null);
  } catch {
    // Graceful fallback to lexical BM25 retrieval if embedding call fails or quota is limited
    return texts.map(() => null);
  }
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
    const properties: Record<string, { type: Type; description: string }> = {};
    for (const [key, prop] of Object.entries(schema.properties || {})) {
      properties[key] = {
        type: mapParamTypeToGemini(prop.type),
        description: prop.description || key,
      };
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
  history: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>
): Content[] {
  return history
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));
}
