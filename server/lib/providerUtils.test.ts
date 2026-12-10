import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeProviderBaseUrl,
  parseModelIdsInput,
  slugifyModelProfileId,
} from './providerUtils';

test('parseModelIdsInput splits comma and newline lists and deduplicates', () => {
  const parsed = parseModelIdsInput(
    'gpt-4o-mini, gpt-4o\nanthropic/claude-3.7-sonnet, gpt-4o-mini,   '
  );
  assert.deepEqual(parsed, ['gpt-4o-mini', 'gpt-4o', 'anthropic/claude-3.7-sonnet']);
});

test('normalizeProviderBaseUrl adds http for local addresses and https for public hosts', () => {
  assert.equal(normalizeProviderBaseUrl('localhost:11434/'), 'http://localhost:11434');
  assert.equal(normalizeProviderBaseUrl('192.168.1.25:8000/v1/'), 'http://192.168.1.25:8000/v1');
  assert.equal(normalizeProviderBaseUrl('api.deepseek.com/v1/'), 'https://api.deepseek.com/v1');
  assert.equal(normalizeProviderBaseUrl('https://openrouter.ai/api/v1/'), 'https://openrouter.ai/api/v1');
});

test('slugifyModelProfileId creates valid lowercase API slugs', () => {
  assert.equal(slugifyModelProfileId('DeepSeek Research Analyst!'), 'deepseek-research-analyst');
  assert.equal(slugifyModelProfileId('  GPT-4.1 Code Helper  '), 'gpt-4.1-code-helper');
  assert.equal(slugifyModelProfileId('---Claude 3.7---'), 'claude-3.7');
});
