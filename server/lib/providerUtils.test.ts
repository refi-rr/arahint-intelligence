import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDiscoveryCandidateUrls,
  extractDiscoveredModelIds,
  normalizeProviderBaseUrl,
} from './providerUtils.ts';

test('buildDiscoveryCandidateUrls handles OpenAI-compatible with and without /v1', () => {
  assert.deepEqual(buildDiscoveryCandidateUrls('openai-compatible', 'https://api.openai.com/v1'), [
    'https://api.openai.com/v1/models',
  ]);
  assert.deepEqual(buildDiscoveryCandidateUrls('openai-compatible', 'http://127.0.0.1:1234'), [
    'http://127.0.0.1:1234/models',
    'http://127.0.0.1:1234/v1/models',
  ]);
});

test('buildDiscoveryCandidateUrls handles Ollama URLs with /v1 suffix and root URLs', () => {
  assert.deepEqual(buildDiscoveryCandidateUrls('ollama', 'http://127.0.0.1:11434/v1'), [
    'http://127.0.0.1:11434/api/tags',
    'http://127.0.0.1:11434/v1/models',
    'http://127.0.0.1:11434/v1/api/tags',
  ]);
});

test('buildDiscoveryCandidateUrls avoids duplicate /v1beta and /v1 on Gemini and Anthropic', () => {
  assert.deepEqual(
    buildDiscoveryCandidateUrls('gemini', 'https://generativelanguage.googleapis.com/v1beta'),
    ['https://generativelanguage.googleapis.com/v1beta/models']
  );
  assert.deepEqual(buildDiscoveryCandidateUrls('anthropic', 'https://api.anthropic.com/v1'), [
    'https://api.anthropic.com/v1/models',
  ]);
});

test('extractDiscoveredModelIds parses OpenAI, Ollama, and Gemini payloads', () => {
  assert.deepEqual(
    extractDiscoveredModelIds('openai-compatible', {
      data: [{ id: 'gpt-4o' }, { id: 'gpt-4o-mini' }, { id: 'gpt-4o' }],
    }),
    ['gpt-4o', 'gpt-4o-mini']
  );

  assert.deepEqual(
    extractDiscoveredModelIds('ollama', {
      models: [{ name: 'qwen2.5:14b' }, { name: 'llama3.2:latest' }],
    }),
    ['qwen2.5:14b', 'llama3.2:latest']
  );

  assert.deepEqual(
    extractDiscoveredModelIds('gemini', {
      models: [
        { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
      ],
    }),
    ['gemini-2.5-flash']
  );
});

test('normalizeProviderBaseUrl infers http for local/docker hosts and https for remote', () => {
  assert.equal(normalizeProviderBaseUrl('host.docker.internal:11434/'), 'http://host.docker.internal:11434');
  assert.equal(normalizeProviderBaseUrl('api.deepseek.com/v1/'), 'https://api.deepseek.com/v1');
});
