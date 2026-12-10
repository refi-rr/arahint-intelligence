import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRagPromptContext,
  chunkText,
  cosineSimilarity,
  rankChunks,
  type SearchableChunk,
} from './ragEngine';

test('chunkText splits long documents with overlap and preserves non-empty chunks', () => {
  const paragraphA = 'OpenDeck runs natively on a host server using Express and Node.js. '.repeat(8);
  const paragraphB = 'Documents are uploaded to S3-compatible buckets or local host storage. '.repeat(8);
  const chunks = chunkText(`${paragraphA}\n\n${paragraphB}`, 300, 60);

  assert.ok(chunks.length >= 3, `Expected >= 3 chunks, got ${chunks.length}`);
  assert.equal(chunks[0].index, 0);
  assert.ok(chunks[0].tokenEstimate > 10);
});

test('cosineSimilarity computes exact similarity values', () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([], []), 0);
});

test('rankChunks prioritizes relevant chunks via lexical and semantic hybrid scoring', () => {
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

  const lexicalOnly = rankChunks('MinIO S3 presigned URLs', chunks, null, 2);
  assert.equal(lexicalOnly.length, 1);
  assert.equal(lexicalOnly[0].id, 'c1');

  const hybrid = rankChunks('S3 uploads', chunks, [0.98, 0.02, 0.0], 2);
  assert.equal(hybrid[0].id, 'c1');
  assert.ok(hybrid[0].score > 0.7);

  const ctx = buildRagPromptContext(hybrid);
  assert.match(ctx, /\[Source 1: s3-storage\.md/);
});
