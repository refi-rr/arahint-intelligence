import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertOctagon, Lock, Menu, Moon, PanelLeft, Sun } from 'lucide-react';
import { AuthScreen } from './components/AuthScreen';
import { ChatWorkspace } from './components/ChatWorkspace';
import { ConnectionsManager } from './components/ConnectionsManager';
import { DataConnectorsManager } from './components/DataConnectorsManager';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ExtensionsManager } from './components/ExtensionsManager';
import { GovernanceManager } from './components/GovernanceManager';
import { KnowledgeManager } from './components/KnowledgeManager';
import { ModelsManager } from './components/ModelsManager';
import { ObservabilityManager } from './components/ObservabilityManager';
import { OfflineIndicator } from './components/OfflineIndicator';
import { Sidebar } from './components/Sidebar';
import { TokensManager } from './components/TokensManager';
import { ToolsManager } from './components/ToolsManager';
import { WorkflowsManager } from './components/WorkflowsManager';
import { DeploymentManager } from './components/DeploymentManager';
import { useTheme } from './hooks/useTheme';
import { api, setAuthToken } from './services/api';
import { getEffectiveUserMenus } from './utils/menuConfig';
import type {
  AccessibleModelEntry,
  ChatConversation,
  ChatJobSnapshot,
  ChatMessage,
  FunctionRecord,
  KillSwitchState,
  KnowledgeCollection,
  ModelProfile,
  PublicProvider,
  PublicUser,
  SkillRecord,
  ToolDefinition,
  WorkspaceSection,
} from './types';

export default function App() {
  const { theme, toggleTheme } = useTheme();
  const [bootLoading, setBootLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [requiresBootstrapPasscode, setRequiresBootstrapPasscode] = useState(false);
  const [authStatusError, setAuthStatusError] = useState<string | null>(null);
  const [user, setUser] = useState<PublicUser | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [activeSection, setActiveSection] = useState<WorkspaceSection>('chat');

  const [providers, setProviders] = useState<PublicProvider[]>([]);
  const [accessibleModels, setAccessibleModels] = useState<AccessibleModelEntry[]>([]);
  const [modelProfiles, setModelProfiles] = useState<ModelProfile[]>([]);
  const [collections, setCollections] = useState<KnowledgeCollection[]>([]);
  const [tools, setTools] = useState<ToolDefinition[]>([]);
  const [skills, setSkills] = useState<SkillRecord[]>([]);
  const [functions, setFunctions] = useState<FunctionRecord[]>([]);
  const [killSwitch, setKillSwitch] = useState<KillSwitchState | null>(null);
  const [chats, setChats] = useState<ChatConversation[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [activeChatJob, setActiveChatJob] = useState<ChatJobSnapshot | null>(null);
  const [failedChatJob, setFailedChatJob] = useState<ChatJobSnapshot | null>(null);
  const [runningChatIds, setRunningChatIds] = useState<string[]>([]);

  const refreshModelsAndProfiles = useCallback(async () => {
    const [modelsRes, profilesRes] = await Promise.all([
      api.listAccessibleModels(),
      api.listModelProfiles(),
    ]);
    setAccessibleModels(modelsRes.models);
    setModelProfiles(profilesRes.profiles);
  }, []);

  const loadWorkspaceData = useCallback(async (targetUser?: PublicUser | null) => {
    const menus = new Set(getEffectiveUserMenus(targetUser));
    const userIsAdmin = targetUser?.role === 'admin';
    const allowChat = !targetUser || userIsAdmin || menus.has('chat');
    const allowKnowledge = !targetUser || userIsAdmin || menus.has('knowledge');
    const allowTools = !targetUser || userIsAdmin || menus.has('tools');

    const [
      provRes,
      modelsRes,
      profilesRes,
      colRes,
      toolRes,
      skillRes,
      fnRes,
      govStatusRes,
      chatRes,
    ] = await Promise.all([
      api.listProviders().catch(() => ({ providers: [] as PublicProvider[] })),
      api.listAccessibleModels().catch(() => ({ models: [] as AccessibleModelEntry[] })),
      api.listModelProfiles().catch(() => ({ profiles: [] as ModelProfile[] })),
      allowKnowledge
        ? api.listCollections().catch(() => ({ collections: [] as KnowledgeCollection[] }))
        : Promise.resolve({ collections: [] as KnowledgeCollection[] }),
      allowTools
        ? api.listTools().catch(() => ({ tools: [] as ToolDefinition[] }))
        : Promise.resolve({ tools: [] as ToolDefinition[] }),
      api.listSkills().catch(() => ({ skills: [] as SkillRecord[] })),
      api.listFunctions().catch(() => ({ functions: [] as FunctionRecord[] })),
      api.getGovernanceStatus().catch(() => ({ killSwitch: null as KillSwitchState | null })),
      allowChat
        ? api.listChats().catch(() => ({ chats: [] as ChatConversation[], activeJobs: [] as ChatJobSnapshot[] }))
        : Promise.resolve({ chats: [] as ChatConversation[], activeJobs: [] as ChatJobSnapshot[] }),
    ]);

    setProviders(provRes.providers);
    setAccessibleModels(modelsRes.models);
    setModelProfiles(profilesRes.profiles);
    setCollections(colRes.collections);
    setTools(toolRes.tools);
    setSkills(skillRes.skills);
    setFunctions(fnRes.functions);
    setKillSwitch(govStatusRes.killSwitch);
    setChats(chatRes.chats);
    setRunningChatIds((chatRes.activeJobs || []).map((j) => j.chatId));
    if (allowChat && chatRes.chats.length > 0) {
      const firstId = chatRes.chats[0].id;
      setActiveChatId(firstId);
      const { messages: initialMsgs, activeJob, failedJob } = await api.getChat(firstId);
      setMessages(initialMsgs);
      setActiveChatJob(activeJob || null);
      setFailedChatJob(failedJob || null);
    } else {
      setActiveChatId(null);
      setMessages([]);
      setActiveChatJob(null);
      setFailedChatJob(null);
    }
  }, []);

  const refreshAuthStatus = useCallback(async () => {
    setAuthStatusError(null);
    try {
      const status = await api.getAuthStatus();
      setNeedsSetup(status.needsSetup);
      setRequiresBootstrapPasscode(status.requiresBootstrapPasscode);
      if (!status.needsSetup) {
        try {
          const me = await api.getMe();
          if (me.user) {
            setUser(me.user);
            const allowed = getEffectiveUserMenus(me.user);
            if (allowed.length > 0) {
              setActiveSection((prev) => (allowed.includes(prev) ? prev : allowed[0]));
            }
            await loadWorkspaceData(me.user);
          }
        } catch {
          // No active session cookie yet — render login form
        }
      }
    } catch (err) {
      // Retry once briefly in case backend container is still warming up
      await new Promise((r) => setTimeout(r, 1000));
      try {
        const status = await api.getAuthStatus();
        setNeedsSetup(status.needsSetup);
        setRequiresBootstrapPasscode(status.requiresBootstrapPasscode);
        setAuthStatusError(null);
        if (!status.needsSetup) {
          try {
            const me = await api.getMe();
            if (me.user) {
              setUser(me.user);
              const allowed = getEffectiveUserMenus(me.user);
              if (allowed.length > 0) {
                setActiveSection((prev) => (allowed.includes(prev) ? prev : allowed[0]));
              }
              await loadWorkspaceData(me.user);
            }
          } catch {
            // No active session cookie yet
          }
        }
      } catch (retryErr) {
        setAuthStatusError(
          retryErr instanceof Error
            ? retryErr.message
            : err instanceof Error
              ? err.message
              : 'Unable to reach workspace server.'
        );
      }
    }
  }, [loadWorkspaceData]);

  useEffect(() => {
    refreshAuthStatus().finally(() => setBootLoading(false));
  }, [refreshAuthStatus]);

  useEffect(() => {
    const syncSidebarForViewport = () => {
      if (window.innerWidth < 1024) {
        setSidebarOpen(false);
      }
    };
    const syncAppViewportHeight = () => {
      const vv = window.visualViewport;
      const nextHeight = vv ? Math.round(vv.height) : window.innerHeight;
      if (nextHeight > 200) {
        document.documentElement.style.setProperty('--app-viewport-height', `${nextHeight}px`);
      }
      if (vv && window.scrollY > 0) {
        window.scrollTo(0, 0);
      }
    };
    syncSidebarForViewport();
    syncAppViewportHeight();
    window.addEventListener('resize', syncSidebarForViewport);
    window.addEventListener('resize', syncAppViewportHeight);
    window.visualViewport?.addEventListener('resize', syncAppViewportHeight);
    return () => {
      window.removeEventListener('resize', syncSidebarForViewport);
      window.removeEventListener('resize', syncAppViewportHeight);
      window.visualViewport?.removeEventListener('resize', syncAppViewportHeight);
    };
  }, []);

  useEffect(() => {
    if (!user || runningChatIds.length === 0) return;
    const timer = setInterval(() => {
      void api
        .listChats()
        .then(async (res) => {
          setChats(res.chats);
          const nextRunning = (res.activeJobs || []).map((j) => j.chatId);
          setRunningChatIds(nextRunning);
          if (activeChatId && activeChatJob?.status === 'running' && !nextRunning.includes(activeChatId)) {
            const detail = await api.getChat(activeChatId);
            setMessages(detail.messages);
            setActiveChatJob(detail.activeJob || null);
            setFailedChatJob(detail.failedJob || null);
          }
        })
        .catch(() => {});
    }, 4000);
    return () => clearInterval(timer);
  }, [user, runningChatIds.length, activeChatId, activeChatJob?.status]);

  const allowedMenus = useMemo(() => getEffectiveUserMenus(user), [user]);

  useEffect(() => {
    if (!user || allowedMenus.length === 0) return;
    if (!allowedMenus.includes(activeSection)) {
      setActiveSection(allowedMenus[0]);
    }
  }, [user, allowedMenus, activeSection]);

  const handleAuthenticated = async (authedUser: PublicUser) => {
    setUser(authedUser);
    setNeedsSetup(false);
    const allowed = getEffectiveUserMenus(authedUser);
    setActiveSection(allowed[0] || 'chat');
    await loadWorkspaceData(authedUser);
  };

  const handleSignOut = () => {
    void api.logout().catch(() => {});
    setAuthToken(null);
    setUser(null);
    setChats([]);
    setMessages([]);
    setAccessibleModels([]);
    setModelProfiles([]);
    setSkills([]);
    setFunctions([]);
    setKillSwitch(null);
    setActiveChatId(null);
    setActiveChatJob(null);
    setFailedChatJob(null);
    setRunningChatIds([]);
    setActiveSection('chat');
    void refreshAuthStatus();
  };

  const handleSelectChat = async (chatId: string) => {
    setActiveChatId(chatId);
    setActiveChatJob(null);
    setFailedChatJob(null);
    try {
      const { chat, messages: list, activeJob, failedJob } = await api.getChat(chatId);
      setChats((prev) => prev.map((c) => (c.id === chat.id ? chat : c)));
      setMessages(list);
      setActiveChatJob(activeJob || null);
      setFailedChatJob(failedJob || null);
      if (activeJob && activeJob.status === 'running') {
        setRunningChatIds((prev) => (prev.includes(chatId) ? prev : [...prev, chatId]));
      } else {
        setRunningChatIds((prev) => prev.filter((id) => id !== chatId));
      }
    } catch {
      // ignore
    }
  };

  const handleNewChat = async (): Promise<ChatConversation> => {
    const firstAllowed = accessibleModels[0];
    const { chat } = await api.createChat({
      title: 'New Chat',
      providerId: firstAllowed?.providerId,
      modelId: firstAllowed?.id,
      modelParams: firstAllowed?.isProfile ? firstAllowed.modelParams || {} : {},
    });
    setChats((prev) => [chat, ...prev]);
    setActiveChatId(chat.id);
    setMessages([]);
    setActiveChatJob(null);
    setFailedChatJob(null);
    return chat;
  };

  const handleRenameChat = async (chatId: string, title: string) => {
    const { chat } = await api.updateChat(chatId, { title });
    setChats((prev) => prev.map((c) => (c.id === chat.id ? chat : c)));
  };

  const handleTogglePinChat = async (chatId: string, pinned: boolean) => {
    const { chat } = await api.updateChat(chatId, { pinned });
    setChats((prev) => {
      const updated = prev.map((c) => (c.id === chat.id ? chat : c));
      return updated.sort((a, b) => Number(b.pinned) - Number(a.pinned));
    });
  };

  const handleDeleteChat = async (chatId: string) => {
    await api.deleteChat(chatId);
    const remaining = chats.filter((c) => c.id !== chatId);
    setChats(remaining);
    if (activeChatId === chatId) {
      if (remaining.length > 0) {
        await handleSelectChat(remaining[0].id);
      } else {
        setActiveChatId(null);
        setMessages([]);
      }
    }
  };

  if (bootLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white dark:bg-zinc-950 text-slate-500 dark:text-zinc-400 text-sm">
        Loading Arahint Intelligence (AI)...
      </div>
    );
  }

  if (!user) {
    return (
      <>
        <AuthScreen
          needsSetup={needsSetup}
          requiresBootstrapPasscode={requiresBootstrapPasscode}
          authStatusError={authStatusError}
          onRetryAuthStatus={() => void refreshAuthStatus()}
          theme={theme}
          onToggleTheme={toggleTheme}
          onAuthenticated={(u) => void handleAuthenticated(u)}
        />
        <OfflineIndicator />
      </>
    );
  }

  const isAdmin = user.role === 'admin';
  const activeChat = chats.find((c) => c.id === activeChatId) || null;
  const sectionLabel: Record<WorkspaceSection, string> = {
    chat: 'Chat',
    workflows: 'Automation',
    datasources: 'Connected Data',
    models: isAdmin ? 'AI Models' : 'Available Models',
    knowledge: 'Documents & Files',
    tools: 'Custom Actions',
    extensions: 'Guides & Extensions',
    governance: isAdmin ? 'Safety & Usage Limits' : 'My Usage',
    observability: 'Activity & System Health',
    connections: 'AI Connections',
    tokens: isAdmin ? 'Team & Access Keys' : 'My Access',
    deployment: 'Server Setup & Deployment',
  };

  return (
    <ErrorBoundary title="Workspace rendering error">
      <div className="app-viewport-shell flex overflow-hidden bg-white dark:bg-zinc-950 text-slate-900 dark:text-zinc-100">
        <Sidebar
          open={sidebarOpen}
          onCloseMobile={() => {
            if (window.innerWidth < 1024) setSidebarOpen(false);
          }}
          user={user}
          activeSection={activeSection}
          onSelectSection={setActiveSection}
          chats={chats}
          activeChatId={activeChatId}
          runningChatIds={runningChatIds}
          onSelectChat={(id) => void handleSelectChat(id)}
          onNewChat={() => void handleNewChat()}
          onRenameChat={handleRenameChat}
          onTogglePinChat={handleTogglePinChat}
          onDeleteChat={handleDeleteChat}
          onSignOut={handleSignOut}
        />

        <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Global Kill Switch Emergency Banner */}
        {killSwitch?.globalEnabled && (
          <div
            role="alert"
            className="shrink-0 bg-red-600 text-white px-4 sm:px-6 py-2 text-xs font-medium flex items-center justify-between gap-3"
          >
            <span className="flex items-center gap-2 min-w-0">
              <AlertOctagon className="w-4 h-4 shrink-0" />
              <span className="truncate">
                Emergency Pause Active:{' '}
                {killSwitch.reason || 'All AI replies are temporarily paused by the administrator.'}
              </span>
            </span>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setActiveSection('governance')}
                className="shrink-0 underline font-semibold cursor-pointer"
              >
                Manage
              </button>
            )}
          </div>
        )}

        {/* Clean Single-Row Workspace Top Bar */}
        <header className="h-14 shrink-0 flex items-center justify-between gap-4 px-4 sm:px-6 border-b border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              aria-label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
              className="p-2 rounded-lg text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-900 transition-colors cursor-pointer shrink-0"
            >
              <span className="lg:hidden">
                <Menu className="w-4 h-4" />
              </span>
              <span className="hidden lg:inline">
                <PanelLeft className="w-4 h-4" />
              </span>
            </button>
            <div className="min-w-0 flex items-center gap-2 text-sm">
              <span className="font-display font-semibold text-slate-900 dark:text-zinc-100 whitespace-nowrap">
                {sectionLabel[activeSection]}
              </span>
              {activeSection === 'chat' && activeChat && (
                <span className="hidden sm:inline text-slate-400 dark:text-zinc-500 truncate max-w-[260px]">
                  / {activeChat.title}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="p-2 rounded-lg border border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-900 transition-colors cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </header>

        <main className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {allowedMenus.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
              <div className="w-12 h-12 rounded-xl bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 flex items-center justify-center mb-4">
                <Lock className="w-5 h-5 text-slate-500 dark:text-zinc-400" />
              </div>
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100">
                No workspace menus are enabled for your account
              </h2>
              <p className="mt-1.5 text-xs text-slate-500 dark:text-zinc-400 max-w-md">
                Your workspace administrator has disabled menu access for your account. Contact your
                administrator to enable the features you need.
              </p>
            </div>
          ) : (
            <>
              {activeSection === 'chat' && allowedMenus.includes('chat') && (
                <ErrorBoundary title="Chat view encountered an error" resetKey={activeChatId}>
                  <ChatWorkspace
                    chat={activeChat}
                    messages={messages}
                    activeJob={activeChatJob}
                    failedJob={failedChatJob}
                    accessibleModels={accessibleModels}
                    actionFunctions={functions.filter((f) => f.enabled && f.type === 'action' && f.isGlobal)}
                    onChatUpdated={(updated) =>
                      setChats((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
                    }
                    onMessagesChange={setMessages}
                    onCreateChatFirst={handleNewChat}
                    onRunningJobChange={(chatId, running, job) => {
                      setRunningChatIds((prev) =>
                        running
                          ? prev.includes(chatId)
                            ? prev
                            : [...prev, chatId]
                          : prev.filter((id) => id !== chatId)
                      );
                      if (activeChatId === chatId) {
                        setActiveChatJob(running ? job || null : null);
                        if (running) setFailedChatJob(null);
                      }
                    }}
                  />
                </ErrorBoundary>
              )}

              {activeSection === 'workflows' && allowedMenus.includes('workflows') && (
                <WorkflowsManager
                  accessibleModels={accessibleModels}
                  collections={collections}
                  skills={skills}
                />
              )}

              {activeSection === 'datasources' && allowedMenus.includes('datasources') && (
                <DataConnectorsManager user={user} />
              )}

              {activeSection === 'models' && allowedMenus.includes('models') && (
                <ModelsManager
                  user={user}
                  accessibleModels={accessibleModels}
                  profiles={modelProfiles}
                  providers={providers}
                  collections={collections}
                  tools={tools}
                  skills={skills}
                  onRefreshModels={refreshModelsAndProfiles}
                  onRefreshProviders={async () => {
                    const { providers: next } = await api.listProviders();
                    setProviders(next);
                    await refreshModelsAndProfiles();
                  }}
                />
              )}

              {activeSection === 'knowledge' && allowedMenus.includes('knowledge') && (
                <KnowledgeManager
                  user={user}
                  collections={collections}
                  onRefreshCollections={async () => {
                    const { collections: next } = await api.listCollections();
                    setCollections(next);
                  }}
                />
              )}

              {activeSection === 'tools' && allowedMenus.includes('tools') && (
                <ToolsManager
                  user={user}
                  tools={tools}
                  onRefreshTools={async () => {
                    const { tools: next } = await api.listTools();
                    setTools(next);
                  }}
                />
              )}

              {activeSection === 'extensions' && allowedMenus.includes('extensions') && (
                <ExtensionsManager
                  user={user}
                  skills={skills}
                  functions={functions}
                  onRefreshSkills={async () => {
                    const { skills: next } = await api.listSkills();
                    setSkills(next);
                  }}
                  onRefreshFunctions={async () => {
                    const { functions: next } = await api.listFunctions();
                    setFunctions(next);
                    await refreshModelsAndProfiles();
                  }}
                />
              )}

              {activeSection === 'governance' && allowedMenus.includes('governance') && (
                <GovernanceManager
                  user={user}
                  providers={providers}
                  accessibleModels={accessibleModels}
                  onKillSwitchChanged={setKillSwitch}
                />
              )}

              {activeSection === 'observability' && isAdmin && <ObservabilityManager />}

              {activeSection === 'connections' && isAdmin && (
                <ConnectionsManager
                  providers={providers}
                  onRefreshProviders={async () => {
                    const { providers: next } = await api.listProviders();
                    setProviders(next);
                    await refreshModelsAndProfiles();
                  }}
                />
              )}

              {activeSection === 'tokens' && allowedMenus.includes('tokens') && (
                <TokensManager
                  user={user}
                  accessibleModels={accessibleModels}
                  providers={providers}
                  profiles={modelProfiles}
                />
              )}

              {activeSection === 'deployment' && isAdmin && <DeploymentManager />}
            </>
          )}
        </main>
      </div>

      <OfflineIndicator />
      </div>
    </ErrorBoundary>
  );
}
