import type { ChatConversation } from '../types';

export interface ChatHistoryGroup {
  id: 'pinned' | 'today' | 'yesterday' | 'last7Days' | 'last30Days' | 'older';
  label: string;
  chats: ChatConversation[];
}

export type ChatHistoryFilterMode = 'all' | 'pinned';

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function filterChatHistory(
  chats: ChatConversation[],
  query: string,
  mode: ChatHistoryFilterMode = 'all'
): ChatConversation[] {
  const q = query.trim().toLowerCase();
  return chats.filter((chat) => {
    if (mode === 'pinned' && !chat.pinned) return false;
    if (!q) return true;
    const titleMatch = chat.title.toLowerCase().includes(q);
    const modelMatch = (chat.modelId || '').toLowerCase().includes(q);
    return titleMatch || modelMatch;
  });
}

export function groupChatsByRecency(
  chats: ChatConversation[],
  now: Date = new Date()
): ChatHistoryGroup[] {
  const pinned: ChatConversation[] = [];
  const today: ChatConversation[] = [];
  const yesterday: ChatConversation[] = [];
  const last7Days: ChatConversation[] = [];
  const last30Days: ChatConversation[] = [];
  const older: ChatConversation[] = [];

  const todayStart = startOfLocalDay(now);
  const msPerDay = 24 * 60 * 60 * 1000;
  const yesterdayStart = todayStart - msPerDay;
  const last7Start = todayStart - 7 * msPerDay;
  const last30Start = todayStart - 30 * msPerDay;

  const sorted = [...chats].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const ta = Date.parse(a.updatedAt || a.createdAt || '') || 0;
    const tb = Date.parse(b.updatedAt || b.createdAt || '') || 0;
    return tb - ta;
  });

  for (const chat of sorted) {
    if (chat.pinned) {
      pinned.push(chat);
      continue;
    }
    const ts = Date.parse(chat.updatedAt || chat.createdAt || '');
    if (!Number.isFinite(ts)) {
      older.push(chat);
      continue;
    }
    if (ts >= todayStart) {
      today.push(chat);
    } else if (ts >= yesterdayStart) {
      yesterday.push(chat);
    } else if (ts >= last7Start) {
      last7Days.push(chat);
    } else if (ts >= last30Start) {
      last30Days.push(chat);
    } else {
      older.push(chat);
    }
  }

  const groups: ChatHistoryGroup[] = [];
  if (pinned.length > 0) groups.push({ id: 'pinned', label: 'Disematkan', chats: pinned });
  if (today.length > 0) groups.push({ id: 'today', label: 'Hari Ini', chats: today });
  if (yesterday.length > 0) groups.push({ id: 'yesterday', label: 'Kemarin', chats: yesterday });
  if (last7Days.length > 0) {
    groups.push({ id: 'last7Days', label: '7 Hari Terakhir', chats: last7Days });
  }
  if (last30Days.length > 0) {
    groups.push({ id: 'last30Days', label: '30 Hari Terakhir', chats: last30Days });
  }
  if (older.length > 0) groups.push({ id: 'older', label: 'Lebih Lama', chats: older });

  return groups;
}

export function formatRelativeChatTime(isoString?: string, now: Date = new Date()): string {
  if (!isoString) return '';
  const ts = Date.parse(isoString);
  if (!Number.isFinite(ts)) return '';

  const date = new Date(ts);
  const todayStart = startOfLocalDay(now);
  const msPerDay = 24 * 60 * 60 * 1000;
  const yesterdayStart = todayStart - msPerDay;
  const last7Start = todayStart - 7 * msPerDay;

  if (ts >= todayStart) {
    return date.toLocaleTimeString('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }
  if (ts >= yesterdayStart) {
    return 'Kemarin';
  }
  if (ts >= last7Start) {
    return date.toLocaleDateString('id-ID', { weekday: 'short' });
  }
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });
  }
  return date.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: '2-digit' });
}
