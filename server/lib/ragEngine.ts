export interface TextChunk {
  index: number;
  content: string;
  tokenEstimate: number;
}

export interface SearchableChunk {
  id: string;
  documentId: string;
  documentName: string;
  collectionId: string;
  collectionName: string;
  chunkIndex: number;
  content: string;
  embedding: number[] | null;
}

export interface ScoredChunk extends SearchableChunk {
  score: number;
  lexicalScore: number;
  semanticScore: number;
}

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.trim().length / 4));
}

/**
 * Recursive paragraph/sentence aware chunker with overlap.
 */
export function chunkText(
  rawText: string,
  chunkSize = 700,
  chunkOverlap = 120
): TextChunk[] {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const safeSize = Math.max(120, Math.min(4000, chunkSize));
  const safeOverlap = Math.max(0, Math.min(Math.floor(safeSize / 2), chunkOverlap));

  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let buffer = '';

  const flushBuffer = () => {
    const trimmed = buffer.trim();
    if (trimmed) chunks.push(trimmed);
    if (safeOverlap > 0 && trimmed.length > safeOverlap) {
      buffer = trimmed.slice(trimmed.length - safeOverlap).trim();
    } else {
      buffer = '';
    }
  };

  for (const para of paragraphs) {
    if (para.length > safeSize) {
      if (buffer.trim()) {
        flushBuffer();
      }
      // Split long paragraph by sentence or fixed windows
      const sentences = para.split(/(?<=[.!?])\s+/);
      for (const sentence of sentences) {
        if (sentence.length > safeSize) {
          let cursor = 0;
          while (cursor < sentence.length) {
            const slice = sentence.slice(cursor, cursor + safeSize).trim();
            if (slice) chunks.push(slice);
            const step = Math.max(1, safeSize - safeOverlap);
            cursor += step;
          }
          buffer = '';
        } else if ((buffer + ' ' + sentence).trim().length > safeSize) {
          flushBuffer();
          buffer = buffer ? `${buffer} ${sentence}` : sentence;
        } else {
          buffer = buffer ? `${buffer} ${sentence}` : sentence;
        }
      }
    } else if ((buffer + '\n\n' + para).trim().length > safeSize) {
      flushBuffer();
      buffer = buffer ? `${buffer}\n\n${para}` : para;
    } else {
      buffer = buffer ? `${buffer}\n\n${para}` : para;
    }
  }

  if (buffer.trim()) {
    const finalText = buffer.trim();
    if (chunks.length === 0 || chunks[chunks.length - 1] !== finalText) {
      chunks.push(finalText);
    }
  }

  return chunks.map((content, index) => ({
    index,
    content,
    tokenEstimate: estimateTokens(content),
  }));
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u024f]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Hybrid BM25-inspired lexical + cosine semantic retrieval.
 */
export function rankChunks(
  query: string,
  chunks: SearchableChunk[],
  queryEmbedding: number[] | null = null,
  topK = 5
): ScoredChunk[] {
  if (chunks.length === 0) return [];
  const queryTokens = tokenize(query);
  const uniqueQueryTerms = Array.from(new Set(queryTokens));

  const docTokenLists = chunks.map((c) => tokenize(c.content));
  const avgDocLen =
    docTokenLists.reduce((sum, list) => sum + list.length, 0) / Math.max(1, chunks.length);

  // Document frequency per query term
  const df = new Map<string, number>();
  for (const term of uniqueQueryTerms) {
    let count = 0;
    for (const tokens of docTokenLists) {
      if (tokens.includes(term)) count++;
    }
    df.set(term, count);
  }

  const k1 = 1.5;
  const b = 0.75;
  const N = chunks.length;

  const rawLexicalScores = docTokenLists.map((tokens) => {
    if (uniqueQueryTerms.length === 0 || tokens.length === 0) return 0;
    const freq = new Map<string, number>();
    for (const t of tokens) {
      freq.set(t, (freq.get(t) || 0) + 1);
    }
    let score = 0;
    for (const term of uniqueQueryTerms) {
      const tf = freq.get(term) || 0;
      if (tf === 0) continue;
      const docFreq = df.get(term) || 0;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      const denom = tf + k1 * (1 - b + b * (tokens.length / Math.max(1, avgDocLen)));
      score += idf * ((tf * (k1 + 1)) / denom);
    }
    return score;
  });

  const maxLexical = Math.max(...rawLexicalScores, 0);

  const scored: ScoredChunk[] = chunks.map((chunk, idx) => {
    const lexicalScore = maxLexical > 0 ? rawLexicalScores[idx] / maxLexical : 0;
    const hasSemantic =
      Boolean(queryEmbedding && queryEmbedding.length > 0 && chunk.embedding && chunk.embedding.length === queryEmbedding.length);
    const rawSemantic = hasSemantic
      ? Math.max(0, cosineSimilarity(queryEmbedding!, chunk.embedding!))
      : 0;

    // Blend semantic + lexical when embeddings exist; otherwise use lexical
    const score = hasSemantic
      ? 0.68 * rawSemantic + 0.32 * lexicalScore
      : lexicalScore;

    return {
      ...chunk,
      score: Number(score.toFixed(4)),
      lexicalScore: Number(lexicalScore.toFixed(4)),
      semanticScore: Number(rawSemantic.toFixed(4)),
    };
  });

  return scored
    .filter((item) => item.score > 0.02)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, topK));
}

export function buildRagPromptContext(matches: ScoredChunk[]): string {
  if (matches.length === 0) return '';
  const blocks = matches.map((m, idx) => {
    return `[Source ${idx + 1}: ${m.documentName} (${m.collectionName}, chunk #${m.chunkIndex + 1})]\n${m.content}`;
  });
  return [
    'Use the following retrieved knowledge base excerpts to ground your answer. Cite sources inline as [Source 1], [Source 2], etc. when referencing facts from them.',
    '',
    ...blocks,
  ].join('\n\n');
}
