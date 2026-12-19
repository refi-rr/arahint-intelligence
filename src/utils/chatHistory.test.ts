import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatConversation } from '../types';
import {
  filterChatHistory,
  formatRelativeChatTime,
  groupChatsByRecency,
} from './chatHistory';

function makeChat(partial: Partial<ChatConversation> & { id: string; title: string }): ChatConversation {
  return {
    id: partial.id,
    title: partial.title,
    providerId: 'p1',
    modelId: partial.modelId || 'gemini-4-hydrogen',
    systemPrompt: '',
    collectionIds: [],
    toolIds: [],
    skillIds: [],
    modelParams: {},
    pinned: Boolean(partial.pinned),
    createdAt: partial.createdAt || '2026-12-18T08:00:00.000Z',
    updatedAt: partial.updatedAt || '2026-12-18T08:00:00.000Z',
  };
}

test('groupChatsByRecency separates pinned chats and buckets regular chats chronologically', () => {
  const now = new Date('2026-12-18T15:00:00');
  const chats: ChatConversation[] = [
    makeChat({ id: 'older', title: 'Old archive', updatedAt: '2026-10-01T10:00:00' }),
    makeChat({ id: 'pinned', title: 'Important trading SOP', pinned: true, updatedAt: '2026-10-02T10:00:00' }),
    makeChat({ id: 'today', title: 'Postgres 14 tuning', updatedAt: '2026-12-18T11:30:00' }),
    makeChat({ id: 'yesterday', title: 'BTC analysis', updatedAt: '2026-12-17T18:00:00' }),
    makeChat({ id: 'week', title: 'BNB chart', updatedAt: '2026-12-14T12:00:00' }),
    makeChat({ id: 'month', title: 'Monthly summary', updatedAt: '2026-12-01T12:00:00' }),
  ];

  const groups = groupChatsByRecency(chats, now);
  assert.deepEqual(
    groups.map((g) => g.id),
    ['pinned', 'today', 'yesterday', 'last7Days', 'last30Days', 'older']
  );
  assert.equal(groups[0].chats[0].id, 'pinned');
  assert.equal(groups[1].chats[0].id, 'today');
  assert.equal(groups[2].chats[0].id, 'yesterday');
  assert.equal(groups[3].chats[0].id, 'week');
  assert.equal(groups[4].chats[0].id, 'month');
  assert.equal(groups[5].chats[0].id, 'older');
});

test('filterChatHistory filters by title, modelId, and pinned mode', () => {
  const chats: ChatConversation[] = [
    makeChat({ id: '1', title: 'Analisa BNBUSDT', modelId: 'ai-trading', pinned: true }),
    makeChat({ id: '2', title: 'Postgres 14 migration', modelId: 'gpt-4o', pinned: false }),
  ];

  assert.equal(filterChatHistory(chats, 'trading', 'all').length, 1);
  assert.equal(filterChatHistory(chats, 'postgres', 'all')[0].id, '2');
  assert.equal(filterChatHistory(chats, '', 'pinned').length, 1);
  assert.equal(filterChatHistory(chats, 'postgres', 'pinned').length, 0);
});

test('formatRelativeChatTime formats today, yesterday, and older dates cleanly', () => {
  const now = new Date('2026-12-18T15:00:00');
  const todayLabel = formatRelativeChatTime('2026-12-18T09:05:00', now);
  assert.match(todayLabel, /09[.:]05/);
  assert.equal(formatRelativeChatTime('2026-12-17T20:00:00', now), 'Kemarin');
  assert.equal(formatRelativeChatTime('', now), '');
});
