export interface TextChunk {
  index: number;
  content: string;
  tokenEstimate: number;
  headingContext?: string;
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
  headingContext?: string;
}

export interface ScoredChunk extends SearchableChunk {
  score: number;
  lexicalScore: number;
  semanticScore: number;
  rrfScore?: number;
}

export interface RankChunksOptions {
  topK?: number;
  minRelevanceScore?: number;
  maxContextTokens?: number;
  deduplicateOverlapThreshold?: number;
}

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.trim().length / 4));
}

const TRIVIAL_GREETING_RE =
  /^(hi|hello|halo|hai|hey|pagi|siang|sore|malam|ok|oke|okay|siap|thanks|thank you|terima kasih|makasih|tes|test|ping|ya|yes|no|tidak)$/i;

/**
 * Low-latency query gate: skips expensive embedding & vector search for
 * single-word greetings or acknowledgements that do not seek knowledge retrieval.
 */
export function shouldSkipRagForTrivialQuery(query: string): boolean {
  const cleaned = query.trim().replace(/[?!.,]+$/g, '').trim();
  if (!cleaned || cleaned.length < 2) return true;
  if (TRIVIAL_GREETING_RE.test(cleaned)) return true;
  return false;
}

/**
 * Recursive heading- and sentence-aware chunker with overlap.
 * Preserves active Markdown/section heading context on every chunk so
 * retrieved chunks never lose their parent topic (anti-orphan chunking).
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

  const rawChunks: Array<{ content: string; headingContext?: string }> = [];
  let buffer = '';
  let currentHeading = '';

  const extractHeading = (para: string): string | null => {
    const firstLine = para.split('\n')[0]?.trim() || '';
    const match = firstLine.match(/^#{1,4}\s+(.+)$/);
    if (match) return match[1].trim().slice(0, 100);
    return null;
  };

  const flushBuffer = () => {
    const trimmed = buffer.trim();
    if (trimmed) {
      rawChunks.push({
        content: trimmed,
        headingContext: currentHeading || undefined,
      });
    }
    if (safeOverlap > 0 && trimmed.length > safeOverlap) {
      buffer = trimmed.slice(trimmed.length - safeOverlap).trim();
    } else {
      buffer = '';
    }
  };

  for (const para of paragraphs) {
    const detectedHeading = extractHeading(para);
    if (detectedHeading) {
      if (buffer.trim()) {
        flushBuffer();
        buffer = '';
      }
      currentHeading = detectedHeading;
      // If this paragraph is only a standalone heading line, keep currentHeading active for the body paragraphs that follow
      if (para.split('\n').length === 1) {
        continue;
      }
    }

    if (para.length > safeSize) {
      if (buffer.trim()) {
        flushBuffer();
      }
      const sentences = para.split(/(?<=[.!?])\s+/);
      for (const sentence of sentences) {
        if (sentence.length > safeSize) {
          let cursor = 0;
          while (cursor < sentence.length) {
            const slice = sentence.slice(cursor, cursor + safeSize).trim();
            if (slice) {
              rawChunks.push({
                content: slice,
                headingContext: currentHeading || undefined,
              });
            }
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
    if (rawChunks.length === 0 || rawChunks[rawChunks.length - 1].content !== finalText) {
      rawChunks.push({
        content: finalText,
        headingContext: currentHeading || undefined,
      });
    }
  }

  return rawChunks.map((item, index) => {
    const hasHeadingInline =
      !item.headingContext ||
      item.content.toLowerCase().includes(item.headingContext.toLowerCase());
    const enrichedContent = hasHeadingInline
      ? item.content
      : `[Section: ${item.headingContext}]\n${item.content}`;

    return {
      index,
      content: enrichedContent,
      tokenEstimate: estimateTokens(enrichedContent),
      headingContext: item.headingContext,
    };
  });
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

function jaccardTokenSimilarity(tokensA: Set<string>, tokensB: Set<string>): number {
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let intersection = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) intersection++;
  }
  const union = tokensA.size + tokensB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * Deduplicates near-identical overlapping chunks (Maximal Marginal Relevance / Jaccard filter)
 * and enforces a strict token budget so LLM latency (TTFT) remains minimal.
 */
export function deduplicateAndBudgetChunks(
  ranked: ScoredChunk[],
  options: {
    topK?: number;
    maxContextTokens?: number;
    deduplicateOverlapThreshold?: number;
  } = {}
): ScoredChunk[] {
  const topK = Math.max(1, options.topK ?? 5);
  const maxContextTokens = Math.max(200, options.maxContextTokens ?? 1600);
  const overlapThreshold = options.deduplicateOverlapThreshold ?? 0.78;

  const selected: ScoredChunk[] = [];
  const selectedTokenSets: Array<Set<string>> = [];
  let usedTokens = 0;

  for (const candidate of ranked) {
    if (selected.length >= topK) break;
    const candidateTokens = new Set(tokenize(candidate.content));

    // Skip near-duplicate chunks that overlap >= 78% with an already-selected higher-ranked chunk
    const isNearDuplicate = selectedTokenSets.some(
      (existingSet) => jaccardTokenSimilarity(candidateTokens, existingSet) >= overlapThreshold
    );
    if (isNearDuplicate) continue;

    const chunkTokens = estimateTokens(candidate.content);
    if (selected.length > 0 && usedTokens + chunkTokens > maxContextTokens) {
      continue;
    }

    selected.push(candidate);
    selectedTokenSets.push(candidateTokens);
    usedTokens += chunkTokens;
  }

  return selected;
}

/**
 * Hybrid BM25 lexical + Vector Cosine Similarity + Reciprocal Rank Fusion (RRF),
 * with strict relevance thresholding, MMR deduplication, and token budgeting.
 */
export function rankChunks(
  query: string,
  chunks: SearchableChunk[],
  queryEmbedding: number[] | null = null,
  topKOrOptions: number | RankChunksOptions = 5
): ScoredChunk[] {
  if (chunks.length === 0) return [];

  const opts: RankChunksOptions =
    typeof topKOrOptions === 'number' ? { topK: topKOrOptions } : topKOrOptions;
  const topK = Math.max(1, opts.topK ?? 5);

  const queryTokens = tokenize(query);
  const uniqueQueryTerms = Array.from(new Set(queryTokens));

  const docTokenLists = chunks.map((c) => tokenize(`${c.documentName} ${c.content}`));
  const avgDocLen =
    docTokenLists.reduce((sum, list) => sum + list.length, 0) / Math.max(1, chunks.length);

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

  const rawSemanticScores = chunks.map((chunk) => {
    const hasSemantic = Boolean(
      queryEmbedding &&
        queryEmbedding.length > 0 &&
        chunk.embedding &&
        chunk.embedding.length === queryEmbedding.length
    );
    return hasSemantic ? Math.max(0, cosineSimilarity(queryEmbedding!, chunk.embedding!)) : 0;
  });

  // Compute Reciprocal Rank Fusion (RRF) ranks across lexical and semantic lists
  const rrfK = 60;
  const lexicalOrder = chunks
    .map((_, idx) => idx)
    .filter((idx) => rawLexicalScores[idx] > 0)
    .sort((a, b) => rawLexicalScores[b] - rawLexicalScores[a]);
  const semanticOrder = chunks
    .map((_, idx) => idx)
    .filter((idx) => rawSemanticScores[idx] > 0)
    .sort((a, b) => rawSemanticScores[b] - rawSemanticScores[a]);

  const lexicalRankMap = new Map<number, number>();
  lexicalOrder.forEach((chunkIdx, rank) => lexicalRankMap.set(chunkIdx, rank + 1));

  const semanticRankMap = new Map<number, number>();
  semanticOrder.forEach((chunkIdx, rank) => semanticRankMap.set(chunkIdx, rank + 1));

  const scored: ScoredChunk[] = chunks.map((chunk, idx) => {
    const lexicalScore = maxLexical > 0 ? rawLexicalScores[idx] / maxLexical : 0;
    const rawSemantic = rawSemanticScores[idx];
    const hasSemantic = Boolean(
      queryEmbedding &&
        queryEmbedding.length > 0 &&
        chunk.embedding &&
        chunk.embedding.length === queryEmbedding.length
    );

    const lexRank = lexicalRankMap.get(idx);
    const semRank = semanticRankMap.get(idx);
    const rrfScore =
      (lexRank ? 1 / (rrfK + lexRank) : 0) + (semRank ? 1 / (rrfK + semRank) : 0);

    // Calibrated hybrid score combining direct similarity + lexical match
    const score = hasSemantic
      ? 0.68 * rawSemantic + 0.32 * lexicalScore
      : lexicalScore;

    return {
      ...chunk,
      score: Number(score.toFixed(4)),
      lexicalScore: Number(lexicalScore.toFixed(4)),
      semanticScore: Number(rawSemantic.toFixed(4)),
      rrfScore: Number(rrfScore.toFixed(6)),
    };
  });

  // Strict anti-noise relevance threshold so unrelated documents are never sent to the LLM
  const hasAnyEmbedding = Boolean(queryEmbedding && queryEmbedding.length > 0);
  const defaultMinScore = hasAnyEmbedding ? 0.18 : 0.08;
  const minThreshold = opts.minRelevanceScore ?? defaultMinScore;

  const filtered = scored
    .filter((item) => {
      if (hasAnyEmbedding && item.embedding && item.embedding.length === queryEmbedding!.length) {
        // Require either strong semantic match OR clear lexical keyword overlap
        return item.score >= minThreshold && (item.semanticScore >= 0.22 || item.lexicalScore >= 0.15);
      }
      return item.score >= minThreshold;
    })
    .sort((a, b) => {
      if (Math.abs(b.score - a.score) > 0.015) return b.score - a.score;
      return (b.rrfScore || 0) - (a.rrfScore || 0);
    });

  return deduplicateAndBudgetChunks(filtered, {
    topK,
    maxContextTokens: opts.maxContextTokens ?? 1600,
    deduplicateOverlapThreshold: opts.deduplicateOverlapThreshold ?? 0.78,
  });
}

export function buildRagPromptContext(matches: ScoredChunk[]): string {
  if (matches.length === 0) return '';
  const blocks = matches.map((m, idx) => {
    const relevancePct = Math.round(Math.min(1, Math.max(0, m.score)) * 100);
    return [
      `<source id="${idx + 1}" document="${m.documentName}" collection="${m.collectionName}" chunk="${m.chunkIndex + 1}" relevance="${relevancePct}%">`,
      `[Source ${idx + 1}: ${m.documentName} (${m.collectionName}, chunk #${m.chunkIndex + 1})]`,
      m.content,
      `</source>`,
    ].join('\n');
  });

  return [
    '<knowledge_context>',
    'GROUNDING RULES (STRICT):',
    '1. Use ONLY the verified knowledge excerpts below when answering questions about uploaded documents or company policies.',
    '2. Cite every fact using [Source 1], [Source 2], etc.',
    '3. Do not mix facts from different documents unless they explicitly refer to the same subject.',
    '4. If the retrieved excerpts do not contain the answer, state clearly what is missing instead of guessing.',
    '',
    ...blocks,
    '</knowledge_context>',
  ].join('\n\n');
}
