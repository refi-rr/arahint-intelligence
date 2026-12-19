import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Loader2,
  MessageSquare,
  Pencil,
  Pin,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { ChatConversation } from '../types';
import {
  filterChatHistory,
  formatRelativeChatTime,
  groupChatsByRecency,
  type ChatHistoryFilterMode,
} from '../utils/chatHistory';

interface ChatHistoryModalProps {
  open: boolean;
  onClose: () => void;
  chats: ChatConversation[];
  activeChatId: string | null;
  runningChatIds?: string[];
  onSelectChat: (chatId: string) => void;
  onNewChat: () => void;
  onRenameChat: (chatId: string, title: string) => Promise<void>;
  onTogglePinChat: (chatId: string, pinned: boolean) => Promise<void>;
  onDeleteChat: (chatId: string) => Promise<void>;
}

export const ChatHistoryModal: React.FC<ChatHistoryModalProps> = ({
  open,
  onClose,
  chats,
  activeChatId,
  runningChatIds = [],
  onSelectChat,
  onNewChat,
  onRenameChat,
  onTogglePinChat,
  onDeleteChat,
}) => {
  const [query, setQuery] = useState('');
  const [filterMode, setFilterMode] = useState<ChatHistoryFilterMode>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editingId) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, editingId, onClose]);

  const pinnedCount = useMemo(() => chats.filter((c) => c.pinned).length, [chats]);

  const filtered = useMemo(
    () => filterChatHistory(chats, query, filterMode),
    [chats, query, filterMode]
  );

  const grouped = useMemo(() => groupChatsByRecency(filtered), [filtered]);

  if (!open) return null;

  const commitRename = async (chatId: string) => {
    const trimmed = editingTitle.trim();
    if (trimmed) {
      await onRenameChat(chatId, trimmed);
    }
    setEditingId(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="chat-history-modal-title"
        className="w-full max-w-2xl max-h-[84vh] flex flex-col rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-zinc-800 shrink-0">
          <div className="min-w-0">
            <h2
              id="chat-history-modal-title"
              className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100"
            >
              Semua Riwayat Chat
            </h2>
            <p className="text-xs text-slate-500 dark:text-zinc-400 tabular-nums mt-0.5">
              {chats.length} percakapan tersimpan
              {pinnedCount > 0 ? ` · ${pinnedCount} disematkan` : ''}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                onNewChat();
                onClose();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Chat Baru</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup semua riwayat chat"
              className="p-1.5 rounded-lg text-slate-500 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-zinc-800 hover:text-slate-900 dark:hover:text-zinc-100 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Search & Filter Toolbar */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 px-5 py-3 border-b border-slate-200/80 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/40 shrink-0">
          <div className="relative flex-1">
            <Search
              className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cari judul percakapan atau model..."
              aria-label="Cari semua riwayat chat"
              autoFocus
              className="w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
            />
          </div>

          <div
            className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-zinc-800 shrink-0 self-start sm:self-auto"
            role="tablist"
            aria-label="Filter riwayat chat"
          >
            <button
              type="button"
              role="tab"
              aria-selected={filterMode === 'all'}
              onClick={() => setFilterMode('all')}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
                filterMode === 'all'
                  ? 'bg-white dark:bg-zinc-900 text-slate-900 dark:text-zinc-100 shadow-2xs'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
              }`}
            >
              Semua ({chats.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filterMode === 'pinned'}
              onClick={() => setFilterMode('pinned')}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
                filterMode === 'pinned'
                  ? 'bg-white dark:bg-zinc-900 text-slate-900 dark:text-zinc-100 shadow-2xs'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
              }`}
            >
              Disematkan ({pinnedCount})
            </button>
          </div>
        </div>

        {/* Full Scrollable History List */}
        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-5">
          {grouped.length === 0 ? (
            <div className="py-12 text-center">
              <MessageSquare
                className="w-8 h-8 text-slate-300 dark:text-zinc-700 mx-auto mb-2.5"
                aria-hidden="true"
              />
              <p className="text-sm font-medium text-slate-700 dark:text-zinc-300">
                {query
                  ? 'Tidak ada percakapan yang cocok'
                  : filterMode === 'pinned'
                    ? 'Belum ada percakapan yang disematkan'
                    : 'Belum ada riwayat percakapan'}
              </p>
              <p className="text-xs text-slate-500 dark:text-zinc-500 mt-1">
                {query
                  ? 'Coba kata kunci lain atau hapus filter pencarian.'
                  : 'Mulai percakapan baru untuk menyimpan riwayat di sini.'}
              </p>
            </div>
          ) : (
            grouped.map((group) => (
              <section key={group.id} aria-label={group.label}>
                <div className="flex items-center justify-between mb-2 px-1">
                  <h3 className="text-xs font-semibold text-slate-500 dark:text-zinc-400">
                    {group.label}
                  </h3>
                  <span className="text-[11px] text-slate-400 dark:text-zinc-500 tabular-nums">
                    {group.chats.length}
                  </span>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-zinc-800/80 border border-slate-200/80 dark:border-zinc-800 rounded-lg overflow-hidden">
                  {group.chats.map((chat) => {
                    const isActive = activeChatId === chat.id;
                    const isEditing = editingId === chat.id;
                    const isRunning = runningChatIds.includes(chat.id);
                    const timeLabel = formatRelativeChatTime(chat.updatedAt || chat.createdAt);

                    return (
                      <div
                        key={chat.id}
                        className={`group flex items-center gap-3 px-3.5 py-2.5 transition-colors ${
                          isActive
                            ? 'bg-blue-50/70 dark:bg-blue-950/30'
                            : 'bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800/50'
                        }`}
                      >
                        {isEditing ? (
                          <div className="flex items-center gap-1.5 flex-1">
                            <input
                              type="text"
                              value={editingTitle}
                              onChange={(e) => setEditingTitle(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void commitRename(chat.id);
                                if (e.key === 'Escape') setEditingId(null);
                              }}
                              aria-label="Ubah judul percakapan"
                              autoFocus
                              className="flex-1 min-w-0 rounded-md border border-blue-500 bg-white dark:bg-zinc-950 px-2.5 py-1 text-xs text-slate-900 dark:text-zinc-100 focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => void commitRename(chat.id)}
                              aria-label="Simpan judul"
                              className="p-1.5 text-blue-600 dark:text-blue-400 hover:bg-slate-200/70 dark:hover:bg-zinc-700 rounded cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              aria-label="Batal ubah judul"
                              className="p-1.5 text-slate-500 hover:bg-slate-200/70 dark:hover:bg-zinc-700 rounded cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                onSelectChat(chat.id);
                                onClose();
                              }}
                              className="flex-1 min-w-0 text-left cursor-pointer"
                            >
                              <div className="flex items-start gap-2">
                                {isRunning ? (
                                  <Loader2
                                    className="w-3.5 h-3.5 shrink-0 animate-spin text-blue-600 dark:text-blue-400 mt-0.5"
                                    aria-label="Sedang memproses"
                                  />
                                ) : chat.pinned ? (
                                  <Pin
                                    className="w-3.5 h-3.5 shrink-0 text-blue-600 dark:text-blue-400 mt-0.5"
                                    aria-hidden="true"
                                  />
                                ) : null}
                                <span
                                  className={`text-sm leading-snug break-words line-clamp-2 ${
                                    isActive
                                      ? 'font-semibold text-blue-700 dark:text-blue-300'
                                      : 'font-medium text-slate-800 dark:text-zinc-100'
                                  }`}
                                >
                                  {chat.title}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400 mt-1 tabular-nums">
                                <span className="truncate max-w-[220px]">
                                  {chat.modelId || 'Default model'}
                                </span>
                                {timeLabel && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="shrink-0">{timeLabel}</span>
                                  </>
                                )}
                                {isActive && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="text-blue-600 dark:text-blue-400 font-medium shrink-0">
                                      Aktif
                                    </span>
                                  </>
                                )}
                              </div>
                            </button>

                            <div className="flex items-center gap-0.5 shrink-0 opacity-80 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 transition-opacity">
                              <button
                                type="button"
                                onClick={() => void onTogglePinChat(chat.id, !chat.pinned)}
                                aria-label={`${chat.pinned ? 'Lepas sematan' : 'Sematkan'} "${chat.title}"`}
                                title={chat.pinned ? 'Lepas sematan' : 'Sematkan'}
                                className={`p-1.5 rounded-md hover:bg-slate-200/70 dark:hover:bg-zinc-700 cursor-pointer ${
                                  chat.pinned
                                    ? 'text-blue-600 dark:text-blue-400'
                                    : 'text-slate-500 dark:text-zinc-400'
                                }`}
                              >
                                <Pin className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingId(chat.id);
                                  setEditingTitle(chat.title);
                                }}
                                aria-label={`Ubah judul "${chat.title}"`}
                                title="Ubah judul"
                                className="p-1.5 rounded-md text-slate-500 dark:text-zinc-400 hover:bg-slate-200/70 dark:hover:bg-zinc-700 cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void onDeleteChat(chat.id)}
                                aria-label={`Hapus "${chat.title}"`}
                                title="Hapus"
                                className="p-1.5 rounded-md text-slate-500 dark:text-zinc-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-200/70 dark:hover:bg-zinc-700 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
