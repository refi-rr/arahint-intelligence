import React, { useMemo, useState } from 'react';
import {
  Activity,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Database,
  History,
  KeyRound,
  Layers,
  Loader2,
  LogOut,
  MessageSquare,
  Pencil,
  Pin,
  Plug,
  Plus,
  Search,
  Server,
  ShieldAlert,
  Sparkles,
  Trash2,
  Workflow,
  Wrench,
  X,
} from 'lucide-react';
import type { ChatConversation, PublicUser, WorkspaceSection } from '../types';
import {
  filterChatHistory,
  formatRelativeChatTime,
  groupChatsByRecency,
} from '../utils/chatHistory';
import { getEffectiveUserMenus } from '../utils/menuConfig';
import { ChatHistoryModal } from './ChatHistoryModal';
import { PWAInstallButton } from './PWAInstallButton';

interface SidebarProps {
  open: boolean;
  onCloseMobile: () => void;
  user: PublicUser;
  activeSection: WorkspaceSection;
  onSelectSection: (section: WorkspaceSection) => void;
  chats: ChatConversation[];
  activeChatId: string | null;
  runningChatIds?: string[];
  onSelectChat: (chatId: string) => void;
  onNewChat: () => void;
  onRenameChat: (chatId: string, title: string) => Promise<void>;
  onTogglePinChat: (chatId: string, pinned: boolean) => Promise<void>;
  onDeleteChat: (chatId: string) => Promise<void>;
  onSignOut: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  open,
  onCloseMobile,
  user,
  activeSection,
  onSelectSection,
  chats,
  activeChatId,
  runningChatIds = [],
  onSelectChat,
  onNewChat,
  onRenameChat,
  onTogglePinChat,
  onDeleteChat,
  onSignOut,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [workspaceExpanded, setWorkspaceExpanded] = useState(true);
  const [showAllHistory, setShowAllHistory] = useState(false);

  const isAdmin = user.role === 'admin';
  const allowedMenuSet = useMemo(() => new Set(getEffectiveUserMenus(user)), [user]);
  const canUseChat = isAdmin || allowedMenuSet.has('chat');

  const allWorkspaceItems: Array<{
    id: WorkspaceSection;
    label: string;
    icon: React.FC<{ className?: string }>;
  }> = [
    { id: 'chat', label: 'Chat', icon: MessageSquare },
    { id: 'workflows', label: 'Automation', icon: Workflow },
    { id: 'datasources', label: 'Connected Data', icon: Database },
    { id: 'models', label: isAdmin ? 'AI Models' : 'Available Models', icon: Layers },
    { id: 'knowledge', label: 'Documents & Files', icon: BookOpen },
    { id: 'tools', label: 'Custom Actions', icon: Wrench },
    { id: 'extensions', label: 'Guides & Extensions', icon: Sparkles },
    { id: 'governance', label: isAdmin ? 'Safety & Usage Limits' : 'My Usage', icon: ShieldAlert },
    ...(isAdmin ? [{ id: 'observability' as const, label: 'Activity & Health', icon: Activity }] : []),
    ...(isAdmin ? [{ id: 'connections' as const, label: 'AI Connections', icon: Plug }] : []),
    { id: 'tokens', label: isAdmin ? 'Team & Access Keys' : 'My Access', icon: KeyRound },
    ...(isAdmin ? [{ id: 'deployment' as const, label: 'Server Setup', icon: Server }] : []),
  ];

  const workspaceItems = isAdmin
    ? allWorkspaceItems
    : allWorkspaceItems.filter((item) => allowedMenuSet.has(item.id));

  const activeWorkspaceLabel =
    workspaceItems.find((item) => item.id === activeSection)?.label || 'Chat';

  const filteredChats = useMemo(
    () => filterChatHistory(chats, searchQuery, 'all'),
    [chats, searchQuery]
  );

  const groupedChats = useMemo(() => groupChatsByRecency(filteredChats), [filteredChats]);

  const commitRename = async (chatId: string) => {
    const trimmed = editingTitle.trim();
    if (trimmed) {
      await onRenameChat(chatId, trimmed);
    }
    setEditingId(null);
  };

  const renderChatItem = (chat: ChatConversation) => {
    const isActive = activeSection === 'chat' && activeChatId === chat.id;
    const isEditing = editingId === chat.id;
    const isRunning = runningChatIds.includes(chat.id);
    const timeLabel = formatRelativeChatTime(chat.updatedAt || chat.createdAt);

    return (
      <div
        key={chat.id}
        className={`group relative flex items-start gap-1.5 rounded-lg px-2.5 py-2 text-xs transition-colors ${
          isActive
            ? 'bg-slate-200/85 dark:bg-zinc-800 text-slate-950 dark:text-zinc-50 font-medium'
            : 'text-slate-700 dark:text-zinc-300 hover:bg-slate-200/55 dark:hover:bg-zinc-800/60'
        }`}
      >
        {isEditing ? (
          <div className="flex items-center gap-1 w-full">
            <input
              type="text"
              value={editingTitle}
              onChange={(e) => setEditingTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void commitRename(chat.id);
                if (e.key === 'Escape') setEditingId(null);
              }}
              aria-label="Rename conversation"
              autoFocus
              className="flex-1 min-w-0 rounded border border-blue-500 bg-white dark:bg-zinc-950 px-2 py-0.5 text-xs text-slate-900 dark:text-zinc-100 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => void commitRename(chat.id)}
              aria-label="Save conversation title"
              className="p-1 text-blue-600 dark:text-blue-400 hover:bg-slate-200 dark:hover:bg-zinc-700 rounded cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setEditingId(null)}
              aria-label="Cancel rename"
              className="p-1 text-slate-500 hover:bg-slate-200 dark:hover:bg-zinc-700 rounded cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <>
            <button
              type="button"
              title={chat.title}
              onClick={() => {
                onSelectChat(chat.id);
                onSelectSection('chat');
                onCloseMobile();
              }}
              className="flex-1 min-w-0 text-left cursor-pointer"
            >
              <div className="flex items-start gap-1.5">
                {isRunning ? (
                  <Loader2
                    className="w-3.5 h-3.5 shrink-0 animate-spin text-blue-600 dark:text-blue-400 mt-0.5"
                    aria-label="Generating response in background"
                  />
                ) : chat.pinned ? (
                  <Pin
                    className="w-3 h-3 shrink-0 text-blue-600 dark:text-blue-400 mt-0.5"
                    aria-hidden="true"
                  />
                ) : null}
                <span className="line-clamp-2 leading-snug break-words text-[13px]">
                  {chat.title}
                </span>
              </div>
              {timeLabel && (
                <p className="text-[11px] text-slate-400 dark:text-zinc-500 tabular-nums mt-0.5 truncate">
                  {timeLabel}
                </p>
              )}
            </button>

            <div
              className={`hidden group-hover:flex group-focus-within:flex items-center gap-0.5 shrink-0 absolute right-1.5 top-1.5 rounded-md px-1 py-0.5 shadow-2xs ${
                isActive
                  ? 'bg-slate-200 dark:bg-zinc-800'
                  : 'bg-slate-100/95 dark:bg-zinc-800/95'
              }`}
            >
              <button
                type="button"
                onClick={() => void onTogglePinChat(chat.id, !chat.pinned)}
                aria-label={`${chat.pinned ? 'Unpin' : 'Pin'} "${chat.title}"`}
                title={chat.pinned ? 'Unpin' : 'Pin'}
                className={`p-1 rounded hover:bg-slate-300/60 dark:hover:bg-zinc-700 cursor-pointer ${
                  chat.pinned ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-zinc-400'
                }`}
              >
                <Pin className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingId(chat.id);
                  setEditingTitle(chat.title);
                }}
                aria-label={`Rename "${chat.title}"`}
                title="Rename"
                className="p-1 rounded text-slate-500 dark:text-zinc-400 hover:bg-slate-300/60 dark:hover:bg-zinc-700 cursor-pointer"
              >
                <Pencil className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => void onDeleteChat(chat.id)}
                aria-label={`Delete "${chat.title}"`}
                title="Delete"
                className="p-1 rounded text-slate-500 dark:text-zinc-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-300/60 dark:hover:bg-zinc-700 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          </>
        )}
      </div>
    );
  };

  return (
    <>
      {open && (
        <div
          className="fixed inset-0 z-30 bg-slate-950/60 lg:hidden"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      <aside
        aria-label="Workspace navigation"
        className={`fixed inset-y-0 left-0 z-40 w-[272px] flex flex-col border-r border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 transition-transform duration-200 ease-out lg:static lg:translate-x-0 ${
          open ? 'translate-x-0' : '-translate-x-full lg:hidden'
        }`}
      >
        {/* Brand Header */}
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-200/80 dark:border-zinc-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/icon.svg"
              alt="Arahint Intelligence (AI)"
              className="w-7 h-7 rounded-md shrink-0"
            />
            <span className="font-display text-sm font-bold tracking-tight text-slate-900 dark:text-zinc-100 truncate">
              Arahint Intelligence
            </span>
          </div>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close sidebar"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-200/70 dark:hover:bg-zinc-800 lg:hidden cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Primary Action */}
        {canUseChat && (
          <div className="px-3 pt-3 pb-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                onNewChat();
                onSelectSection('chat');
                onCloseMobile();
              }}
              className="w-full flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-2 text-sm font-medium transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>New Chat</span>
            </button>
          </div>
        )}

        {/* Collapsible & Height-Bounded Workspace Menu so Chat History always has generous space */}
        <div className="border-b border-slate-200/80 dark:border-zinc-800 shrink-0">
          <button
            type="button"
            onClick={() => setWorkspaceExpanded((prev) => !prev)}
            aria-expanded={workspaceExpanded}
            className="w-full flex items-center justify-between gap-2 px-4 py-2 text-[11px] font-semibold text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100 transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-1.5 min-w-0">
              {workspaceExpanded ? (
                <ChevronDown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>Menu Workspace</span>
              {!workspaceExpanded && (
                <span className="text-slate-400 dark:text-zinc-500 font-normal truncate">
                  · {activeWorkspaceLabel}
                </span>
              )}
            </span>
            <span className="text-[11px] text-slate-400 dark:text-zinc-500 tabular-nums shrink-0">
              {workspaceItems.length}
            </span>
          </button>

          {workspaceExpanded && (
            <nav
              aria-label="Menu Workspace"
              className="px-3 pb-2.5 space-y-0.5 max-h-[30vh] overflow-y-auto"
            >
              {workspaceItems.map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onSelectSection(item.id);
                      onCloseMobile();
                    }}
                    className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-white dark:bg-zinc-800 text-blue-600 dark:text-blue-400 shadow-2xs border border-slate-200/80 dark:border-zinc-700'
                        : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100 hover:bg-slate-200/50 dark:hover:bg-zinc-800/50 border border-transparent'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </nav>
          )}
        </div>

        {/* Dedicated, Spacious Chat History Panel */}
        {canUseChat ? (
          <div className="flex-1 min-h-[200px] flex flex-col overflow-hidden">
            <div className="px-3 pt-2.5 pb-2 space-y-2 shrink-0">
              <div className="flex items-center justify-between gap-2 px-1">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-zinc-400 min-w-0">
                  <History className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Riwayat Chat</span>
                  <span className="text-slate-400 dark:text-zinc-500 font-normal tabular-nums">
                    · {chats.length}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAllHistory(true)}
                  className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Lihat semua
                </button>
              </div>

              <div className="relative">
                <Search
                  className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Cari riwayat chat..."
                  aria-label="Search chats"
                  className="w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 pl-8 pr-3 py-1.5 text-xs text-slate-800 dark:text-zinc-200 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
                />
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-3 space-y-3.5">
              {groupedChats.length === 0 ? (
                <p className="px-2 py-6 text-center text-xs text-slate-400 dark:text-zinc-500">
                  {searchQuery ? 'Tidak ada chat yang cocok.' : 'Belum ada percakapan.'}
                </p>
              ) : (
                groupedChats.map((group) => (
                  <div key={group.id}>
                    <div className="flex items-center justify-between px-2 mb-1">
                      <p className="text-[11px] font-medium text-slate-500 dark:text-zinc-500">
                        {group.label}
                      </p>
                      <span className="text-[10px] text-slate-400 dark:text-zinc-600 tabular-nums">
                        {group.chats.length}
                      </span>
                    </div>
                    <div className="space-y-0.5">{group.chats.map(renderChatItem)}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : (
          <div className="flex-1" />
        )}

        {/* Footer */}
        <div className="p-3 border-t border-slate-200/80 dark:border-zinc-800 space-y-2 shrink-0">
          <PWAInstallButton />
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100 truncate">
                {user.name}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                {user.role === 'admin' ? 'Admin' : user.tenantName || 'Member'} · {user.email}
              </p>
            </div>
            <button
              type="button"
              onClick={onSignOut}
              aria-label="Sign out"
              title="Sign out"
              className="p-2 rounded-lg text-slate-500 dark:text-zinc-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-200/60 dark:hover:bg-zinc-800 transition-colors shrink-0 cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {canUseChat && (
        <ChatHistoryModal
          open={showAllHistory}
          onClose={() => setShowAllHistory(false)}
          chats={chats}
          activeChatId={activeChatId}
          runningChatIds={runningChatIds}
          onSelectChat={(chatId) => {
            onSelectChat(chatId);
            onSelectSection('chat');
            onCloseMobile();
          }}
          onNewChat={() => {
            onNewChat();
            onSelectSection('chat');
            onCloseMobile();
          }}
          onRenameChat={onRenameChat}
          onTogglePinChat={onTogglePinChat}
          onDeleteChat={onDeleteChat}
        />
      )}
    </>
  );
};
