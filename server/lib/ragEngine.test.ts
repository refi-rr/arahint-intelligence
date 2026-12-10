import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRagPromptContext,
  chunkText,
  cosineSimilarity,
  deduplicateAndBudgetChunks,
  rankChunks,
  shouldSkipRagForTrivialQuery,
  type SearchableChunk,
} from './ragEngine.ts';

test('chunkText splits long documents with overlap and preserves section heading context', () => {
  const doc = [
    '# Kebijakan Refund 2026',
    '',
    'Arahint Intelligence runs natively on a host server using Express and Node.js. '.repeat(8),
    '',
    'Documents are uploaded to S3-compatible buckets or local host storage. '.repeat(8),
  ].join('\n');
  const chunks = chunkText(doc, 300, 60);

  assert.ok(chunks.length >= 3, `Expected >= 3 chunks, got ${chunks.length}`);
  assert.equal(chunks[0].index, 0);
  assert.ok(chunks[0].tokenEstimate > 10);
  assert.equal(chunks[1].headingContext, 'Kebijakan Refund 2026');
  assert.match(chunks[1].content, /Kebijakan Refund 2026/);
});

test('shouldSkipRagForTrivialQuery skips greetings to keep latency minimal', () => {
  assert.equal(shouldSkipRagForTrivialQuery('Halo!'), true);
  assert.equal(shouldSkipRagForTrivialQuery('terima kasih'), true);
  assert.equal(shouldSkipRagForTrivialQuery('oke'), true);
  assert.equal(shouldSkipRagForTrivialQuery('Bagaimana alur vector pg dan S3?'), false);
});

test('cosineSimilarity computes exact similarity values', () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([], []), 0);
});

test('rankChunks prioritizes relevant chunks, filters out irrelevant noise, and deduplicates overlap', () => {
  const chunks: SearchableChunk[] = [
    {
      id: 'c1',
      documentId: 'd1',
      documentName: 's3-storage.md',
      collectionId: 'col1',
      collectionName: 'Infra',
      chunkIndex: 0,
      content: 'Configure S3 bucket credentials, MinIO endpoint, and presigned URLs for RAG uploads.',
      embedding: [0.95, 0.05, 0.0],
    },
    {
      id: 'c1-dup',
      documentId: 'd1',
      documentName: 's3-storage.md',
      collectionId: 'col1',
      collectionName: 'Infra',
      chunkIndex: 1,
      content: 'Configure S3 bucket credentials, MinIO endpoint, and presigned URLs for RAG uploads.',
      embedding: [0.94, 0.06, 0.0],
    },
    {
      id: 'c2',
      documentId: 'd2',
      documentName: 'coffee.md',
      collectionId: 'col1',
      collectionName: 'Infra',
      chunkIndex: 0,
      content: 'Brew arabica beans at 93 degrees Celsius using a pour-over cone.',
      embedding: [0.0, 0.1, 0.99],
    },
  ];

  const lexicalOnly = rankChunks('MinIO S3 presigned URLs', chunks, null, 3);
  assert.equal(lexicalOnly.length, 1, 'Near-duplicate chunk and unrelated coffee chunk should be filtered');
  assert.equal(lexicalOnly[0].id, 'c1');

  const hybrid = rankChunks('S3 uploads', chunks, [0.98, 0.02, 0.0], 3);
  assert.equal(hybrid.length, 1, 'Irrelevant coffee chunk and duplicate chunk must not pollute LLM context');
  assert.equal(hybrid[0].id, 'c1');
  assert.ok(hybrid[0].score > 0.7);

  const ctx = buildRagPromptContext(hybrid);
  assert.match(ctx, /\[Source 1: s3-storage\.md/);
  assert.match(ctx, /<knowledge_context>/);
});

test('deduplicateAndBudgetChunks enforces token budget cap', () => {
  const longTextA = 'Alpha protocol specification for PostgreSQL pgvector indexing. '.repeat(30);
  const longTextB = 'Beta deployment guide for MinIO S3 object storage buckets. '.repeat(30);
  const res = deduplicateAndBudgetChunks(
    [
      {
        id: '1',
        documentId: 'd1',
        documentName: 'a.md',
        collectionId: 'c1',
        collectionName: 'Col',
        chunkIndex: 0,
        content: longTextA,
        embedding: null,
        score: 0.9,
        lexicalScore: 0.9,
        semanticScore: 0.9,
      },
      {
        id: '2',
        documentId: 'd2',
        documentName: 'b.md',
        collectionId: 'c1',
        collectionName: 'Col',
        chunkIndex: 0,
        content: longTextB,
        embedding: null,
        score: 0.85,
        lexicalScore: 0.85,
        semanticScore: 0.85,
      },
    ],
    { topK: 5, maxContextTokens: 500 }
  );
  assert.equal(res.length, 1);
});
