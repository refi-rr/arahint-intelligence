import React, { useMemo, useState } from 'react';
import {
  Activity,
  BookOpen,
  Check,
  Database,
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
import { getEffectiveUserMenus } from '../utils/menuConfig';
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

  const filteredChats = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return chats;
    return chats.filter((c) => c.title.toLowerCase().includes(q));
  }, [chats, searchQuery]);

  const pinnedChats = filteredChats.filter((c) => c.pinned);
  const regularChats = filteredChats.filter((c) => !c.pinned);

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

    return (
      <div
        key={chat.id}
        className={`group flex items-center gap-1 rounded-lg px-2.5 py-2 text-sm transition-colors ${
          isActive
            ? 'bg-slate-200/80 dark:bg-zinc-800 text-slate-950 dark:text-zinc-50 font-medium'
            : 'text-slate-700 dark:text-zinc-300 hover:bg-slate-200/50 dark:hover:bg-zinc-800/60'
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
              onClick={() => {
                onSelectChat(chat.id);
                onSelectSection('chat');
                onCloseMobile();
              }}
              className="flex-1 min-w-0 flex items-center gap-1.5 text-left py-0.5 cursor-pointer"
            >
              {runningChatIds.includes(chat.id) && (
                <Loader2
                  className="w-3.5 h-3.5 shrink-0 animate-spin text-blue-600 dark:text-blue-400"
                  aria-label="Generating response in background"
                />
              )}
              <span className="truncate">{chat.title}</span>
            </button>
            <div className="hidden group-hover:flex group-focus-within:flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() => void onTogglePinChat(chat.id, !chat.pinned)}
                aria-label={`${chat.pinned ? 'Unpin' : 'Pin'} "${chat.title}"`}
                className={`p-1 rounded hover:bg-slate-300/60 dark:hover:bg-zinc-700 cursor-pointer ${
                  chat.pinned ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-zinc-400'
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
                aria-label={`Rename "${chat.title}"`}
                className="p-1 rounded text-slate-500 dark:text-zinc-400 hover:bg-slate-300/60 dark:hover:bg-zinc-700 cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void onDeleteChat(chat.id)}
                aria-label={`Delete "${chat.title}"`}
                className="p-1 rounded text-slate-500 dark:text-zinc-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-300/60 dark:hover:bg-zinc-700 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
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
        className={`fixed inset-y-0 left-0 z-40 w-[264px] flex flex-col border-r border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 transition-transform duration-200 ease-out lg:static lg:translate-x-0 ${
          open ? 'translate-x-0' : '-translate-x-full lg:hidden'
        }`}
      >
        <div className="flex items-center justify-between gap-2 px-4 py-3.5 border-b border-slate-200/80 dark:border-zinc-800">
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

        {canUseChat && (
          <div className="p-3 space-y-2.5">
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

            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search chats..."
                aria-label="Search chats"
                className="w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 pl-8 pr-3 py-1.5 text-xs text-slate-800 dark:text-zinc-200 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
              />
            </div>
          </div>
        )}

        <nav className="px-3 pb-3 border-b border-slate-200/80 dark:border-zinc-800 space-y-0.5">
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
                className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-white dark:bg-zinc-800 text-blue-600 dark:text-blue-400 shadow-2xs border border-slate-200/80 dark:border-zinc-700'
                    : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100 hover:bg-slate-200/50 dark:hover:bg-zinc-800/50 border border-transparent'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="flex-1 overflow-y-auto px-3 py-3 space-y-4">
          {canUseChat && (
            <>
              {pinnedChats.length > 0 && (
                <div>
                  <p className="px-2.5 mb-1.5 text-[11px] font-medium text-slate-500 dark:text-zinc-500">
                    Pinned
                  </p>
                  <div className="space-y-0.5">{pinnedChats.map(renderChatItem)}</div>
                </div>
              )}

              <div>
                <p className="px-2.5 mb-1.5 text-[11px] font-medium text-slate-500 dark:text-zinc-500">
                  Recent Conversations
                </p>
                {regularChats.length === 0 && pinnedChats.length === 0 ? (
                  <p className="px-2.5 py-4 text-xs text-slate-400 dark:text-zinc-500">
                    {searchQuery ? 'No matching chats.' : 'No conversations yet.'}
                  </p>
                ) : (
                  <div className="space-y-0.5">{regularChats.map(renderChatItem)}</div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="p-3 border-t border-slate-200/80 dark:border-zinc-800 space-y-2.5">
          <PWAInstallButton />
          <div className="flex items-center justify-between gap-2 pt-1">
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
    </>
  );
};
