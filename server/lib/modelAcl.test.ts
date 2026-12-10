import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAccessibleModelsCatalog,
  canUserAccessModel,
  mergeMappedProfileConfig,
  resolveLockedChatConfig,
} from './modelAcl';
import type { ModelProfileRecord, ProviderRecord } from '../types';

const provider: ProviderRecord = {
  id: 'prov-1',
  userId: 'admin-1',
  name: 'Gemini Built-in',
  type: 'gemini-builtin',
  baseUrl: 'server://@google/genai',
  apiKey: '',
  models: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
  enabled: true,
  isSystem: true,
  createdAt: '2026-01-01T00:00:00Z',
};

const restrictedProfile: ModelProfileRecord = {
  id: 'ops-rag-bot',
  name: 'Ops RAG Bot',
  description: 'Mapped to Ops docs & Python tool',
  providerId: 'prov-1',
  baseModelId: 'gemini-4-hydrogen',
  systemPrompt: 'Follow ops runbooks.',
  knowledgeIds: ['col-ops'],
  toolIds: ['tool-py-1'],
  accessControl: 'restricted',
  allowedUserIds: ['user-a'],
  enabled: true,
  createdBy: 'admin-1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

test('canUserAccessModel enforces admin bypass and strict non-admin ACLs', () => {
  assert.equal(
    canUserAccessModel({
      user: { id: 'admin-1', role: 'admin', allowedModelIds: [] },
      modelId: 'ops-rag-bot',
      profile: restrictedProfile,
    }),
    true
  );

  assert.equal(
    canUserAccessModel({
      user: { id: 'user-a', role: 'user', allowedModelIds: [] },
      modelId: 'ops-rag-bot',
      profile: restrictedProfile,
    }),
    true
  );

  assert.equal(
    canUserAccessModel({
      user: { id: 'user-b', role: 'user', allowedModelIds: ['gemini-3.1-flash-lite'] },
      modelId: 'ops-rag-bot',
      profile: restrictedProfile,
    }),
    false
  );

  assert.equal(
    canUserAccessModel({
      user: { id: 'user-b', role: 'user', allowedModelIds: ['gemini-3.1-flash-lite'] },
      modelId: 'gemini-3.1-flash-lite',
    }),
    true
  );
});

test('buildAccessibleModelsCatalog filters catalog per user and mergeMappedProfileConfig binds RAG and Tools', () => {
  const userBCatalog = buildAccessibleModelsCatalog({
    user: { id: 'user-b', role: 'user', allowedModelIds: ['gemini-3.1-flash-lite'] },
    providers: [provider],
    profiles: [restrictedProfile],
  });
  assert.deepEqual(
    userBCatalog.map((m) => m.id),
    ['gemini-3.1-flash-lite']
  );

  const merged = mergeMappedProfileConfig({
    profile: restrictedProfile,
    chatCollectionIds: ['col-extra'],
    chatToolIds: ['tool-calc'],
    chatSystemPrompt: 'Be concise.',
  });
  assert.deepEqual(merged.collectionIds, ['col-ops', 'col-extra']);
  assert.deepEqual(merged.toolIds, ['tool-py-1', 'tool-calc']);
  assert.equal(merged.systemPrompt, 'Follow ops runbooks.\n\nBe concise.');
});

test('resolveLockedChatConfig strictly derives knowledge, tools, and skills from Model Profile only', () => {
  const lockedProfile = resolveLockedChatConfig({
    profile: restrictedProfile,
    chatSystemPrompt: 'Answer concisely.',
    chatModelParams: { temperature: 0.2 },
  });
  assert.deepEqual(lockedProfile.collectionIds, ['col-ops']);
  assert.deepEqual(lockedProfile.toolIds, ['tool-py-1']);
  assert.deepEqual(lockedProfile.skillIds, []);
  assert.equal(lockedProfile.systemPrompt, 'Follow ops runbooks.\n\nAnswer concisely.');
  assert.equal(lockedProfile.modelParams.temperature, 0.2);

  const lockedBase = resolveLockedChatConfig({
    profile: null,
    chatSystemPrompt: 'Hello',
  });
  assert.deepEqual(lockedBase.collectionIds, []);
  assert.deepEqual(lockedBase.toolIds, []);
  assert.deepEqual(lockedBase.skillIds, []);
  assert.equal(lockedBase.systemPrompt, 'Hello');
});

