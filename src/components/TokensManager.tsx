import React, { useEffect, useState } from 'react';
import {
  Building2,
  Check,
  Copy,
  FileCode2,
  KeyRound,
  LayoutGrid,
  Lock,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { api } from '../services/api';
import {
  CONFIGURABLE_NON_ADMIN_MENU_ITEMS,
  DEFAULT_NON_ADMIN_MENU_IDS,
  getMenuDisplayLabel,
} from '../utils/menuConfig';
import type {
  AccessibleModelEntry,
  ModelProfile,
  NonAdminMenuId,
  PersonalAccessToken,
  PublicProvider,
  PublicUser,
  Tenant,
  TokenScope,
  UserRole,
} from '../types';

interface TokensManagerProps {
  user: PublicUser;
  accessibleModels: AccessibleModelEntry[];
  providers: PublicProvider[];
  profiles: ModelProfile[];
}

const ALL_SCOPES: Array<{ id: TokenScope; label: string; adminOnly?: boolean }> = [
  { id: 'chat:write', label: 'chat:write' },
  { id: 'models:read', label: 'models:read' },
  { id: 'knowledge:read', label: 'knowledge:read' },
  { id: 'knowledge:write', label: 'knowledge:write' },
  { id: 'tools:execute', label: 'tools:execute' },
  { id: 'admin:provision', label: 'admin:provision', adminOnly: true },
];

export const TokensManager: React.FC<TokensManagerProps> = ({
  user,
  accessibleModels,
  providers,
  profiles,
}) => {
  const isAdmin = user.role === 'admin';
  const [activeTab, setActiveTab] = useState<'tenants' | 'keys' | 'openapi'>('tenants');

  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [tokens, setTokens] = useState<PersonalAccessToken[]>([]);
  const [openApiJson, setOpenApiJson] = useState<string>('');

  const [revealedToken, setRevealedToken] = useState<{ label: string; plaintext: string } | null>(
    null
  );
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Admin: Register Tenant Modal
  const [showTenantModal, setShowTenantModal] = useState(false);
  const [tenantName, setTenantName] = useState('');
  const [tenantSlug, setTenantSlug] = useState('');
  const [tenantPlan, setTenantPlan] = useState<'starter' | 'pro' | 'enterprise'>('pro');
  const [includeInitUser, setIncludeInitUser] = useState(true);
  const [initUserName, setInitUserName] = useState('');
  const [initUserEmail, setInitUserEmail] = useState('');
  const [initUserPassword, setInitUserPassword] = useState('');
  const [initUserModels, setInitUserModels] = useState<string[]>([]);
  const [initUserGenKey, setInitUserGenKey] = useState(true);

  // Admin: Create User Modal
  const [showUserModal, setShowUserModal] = useState(false);
  const [newUserTenantId, setNewUserTenantId] = useState('');
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserRole, setNewUserRole] = useState<UserRole>('user');
  const [newUserModels, setNewUserModels] = useState<string[]>([]);
  const [newUserGenKey, setNewUserGenKey] = useState(true);

  // Admin: Configure Per-User Model ACL Modal
  const [aclUser, setAclUser] = useState<PublicUser | null>(null);
  const [aclSelection, setAclSelection] = useState<string[]>([]);

  // Admin: Global Non-Admin Menu Defaults & Per-User Menu Overrides
  const [defaultNonAdminMenus, setDefaultNonAdminMenus] = useState<NonAdminMenuId[]>([
    ...DEFAULT_NON_ADMIN_MENU_IDS,
  ]);
  const [savingDefaultMenus, setSavingDefaultMenus] = useState(false);
  const [menuSavedBanner, setMenuSavedBanner] = useState<string | null>(null);
  const [menuAclUser, setMenuAclUser] = useState<PublicUser | null>(null);
  const [menuAclMode, setMenuAclMode] = useState<'default' | 'custom'>('default');
  const [menuAclSelection, setMenuAclSelection] = useState<NonAdminMenuId[]>([]);
  const [savingUserMenus, setSavingUserMenus] = useState(false);

  // Admin: Generate API Key form
  const [targetUserId, setTargetUserId] = useState<string>(user.id);
  const [keyLabel, setKeyLabel] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<TokenScope[]>([
    'chat:write',
    'models:read',
    'knowledge:read',
    'tools:execute',
  ]);
  const [expiresInDays, setExpiresInDays] = useState<string>('90');
  const [creatingKey, setCreatingKey] = useState(false);

  // All assignable model IDs (mapped profiles + enabled base models)
  const assignableModels = [
    ...profiles.map((p) => ({
      id: p.id,
      label: `${p.name} (${p.id})`,
      type: 'Profile',
    })),
    ...providers
      .filter((p) => p.enabled)
      .flatMap((p) =>
        p.models.map((m) => ({
          id: m,
          label: `${m} — ${p.name}`,
          type: 'Base',
        }))
      ),
  ];

  const loadData = async () => {
    try {
      const tokRes = await api.listTokens();
      setTokens(tokRes.tokens);
      if (isAdmin) {
        const [tenRes, usrRes, menuRes] = await Promise.all([
          api.listTenants(),
          api.listAdminUsers(),
          api.getNonAdminDefaultMenus(),
        ]);
        setTenants(tenRes.tenants);
        setUsers(usrRes.users);
        setDefaultNonAdminMenus(menuRes.menus);
        if (!newUserTenantId && tenRes.tenants[0]) {
          setNewUserTenantId(tenRes.tenants[0].id);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load access data.');
    }
  };

  useEffect(() => {
    void loadData();
    api
      .getOpenApiSpec()
      .then((spec) => setOpenApiJson(JSON.stringify(spec, null, 2)))
      .catch(() => {});
  }, [isAdmin]);

  const toggleList = (list: string[], id: string, setter: (v: string[]) => void) => {
    setter(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  };

  const handleRegisterTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await api.createTenant({
        name: tenantName.trim(),
        slug: tenantSlug.trim() || undefined,
        plan: tenantPlan,
        initialUser: includeInitUser
          ? {
              name: initUserName.trim(),
              email: initUserEmail.trim(),
              password: initUserPassword,
              role: 'user',
              allowedModelIds: initUserModels,
              generateApiKey: initUserGenKey,
              apiKeyName: `${tenantName.trim()} API Key`,
            }
          : undefined,
      });
      if (res.apiKey) {
        setRevealedToken({
          label: `${res.user?.email || res.tenant.name} — ${res.apiKey.token.name}`,
          plaintext: res.apiKey.plaintext,
        });
      }
      setShowTenantModal(false);
      setTenantName('');
      setTenantSlug('');
      setInitUserName('');
      setInitUserEmail('');
      setInitUserPassword('');
      setInitUserModels([]);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to register tenant.');
    }
  };

  const handleDeleteTenant = async (id: string) => {
    setError(null);
    try {
      await api.deleteTenant(id);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete tenant.');
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await api.createAdminUser({
        tenantId: newUserTenantId || null,
        name: newUserName.trim(),
        email: newUserEmail.trim(),
        password: newUserPassword,
        role: newUserRole,
        allowedModelIds: newUserModels,
        generateApiKey: newUserGenKey,
        apiKeyName: `${newUserName.trim()} Key`,
      });
      if (res.apiKey) {
        setRevealedToken({
          label: `${res.user.email} — ${res.apiKey.token.name}`,
          plaintext: res.apiKey.plaintext,
        });
      }
      setShowUserModal(false);
      setNewUserName('');
      setNewUserEmail('');
      setNewUserPassword('');
      setNewUserModels([]);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create user.');
    }
  };

  const handleSaveAcl = async () => {
    if (!aclUser) return;
    setError(null);
    try {
      await api.updateUserAllowedModels(aclUser.id, aclSelection);
      setAclUser(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update model permissions.');
    }
  };

  const toggleDefaultNonAdminMenu = (menuId: NonAdminMenuId) => {
    setDefaultNonAdminMenus((prev) =>
      prev.includes(menuId) ? prev.filter((id) => id !== menuId) : [...prev, menuId]
    );
  };

  const handleSaveDefaultNonAdminMenus = async (overrideList?: NonAdminMenuId[]) => {
    setError(null);
    setMenuSavedBanner(null);
    setSavingDefaultMenus(true);
    try {
      const targetMenus = overrideList ?? defaultNonAdminMenus;
      const res = await api.updateNonAdminDefaultMenus(targetMenus);
      setDefaultNonAdminMenus(res.menus);
      setMenuSavedBanner(
        `Default menus updated (${res.menus.length} menu${res.menus.length === 1 ? '' : 's'} enabled for non-admin users).`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update default non-admin menus.');
    } finally {
      setSavingDefaultMenus(false);
    }
  };

  const handleSaveUserMenus = async () => {
    if (!menuAclUser) return;
    setError(null);
    setSavingUserMenus(true);
    try {
      await api.updateUserAllowedMenus(
        menuAclUser.id,
        menuAclMode === 'default' ? null : menuAclSelection
      );
      setMenuAclUser(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update user menu permissions.');
    } finally {
      setSavingUserMenus(false);
    }
  };

  const handleRoleChange = async (uid: string, role: UserRole) => {
    setError(null);
    try {
      await api.updateUserRole(uid, role);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to change role.');
    }
  };

  const handleGenerateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (keyLabel.trim().length < 2) {
      setError('Enter a descriptive API key label.');
      return;
    }
    setCreatingKey(true);
    try {
      const days = expiresInDays === 'never' ? null : Number(expiresInDays);
      const res = await api.generateUserApiKey(targetUserId, {
        name: keyLabel.trim(),
        scopes: selectedScopes,
        expiresInDays: days,
      });
      const owner = users.find((u) => u.id === targetUserId);
      setRevealedToken({
        label: `${owner?.email || user.email} — ${res.token.name}`,
        plaintext: res.plaintext,
      });
      setKeyLabel('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate API key.');
    } finally {
      setCreatingKey(false);
    }
  };

  const handleRevokeKey = async (tok: PersonalAccessToken) => {
    setError(null);
    try {
      if (tok.userId) {
        await api.revokeUserApiKey(tok.userId, tok.id);
      } else {
        await api.revokeToken(tok.id);
      }
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke API key.');
    }
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const tenantCurl = `curl -X POST "${origin}/api/v1/admin/tenants" \\
  -H "Authorization: Bearer <ADMIN_API_KEY_WITH_admin:provision>" \\
  -H "Content-Type: application/json" \\
  -d '{
    "name": "Acme Engineering",
    "plan": "pro",
    "initialUser": {
      "name": "Maya Lin",
      "email": "maya@acme.local",
      "password": "StrongPassword123!",
      "allowedModelIds": ["host-ops-rag", "gemini-3.1-flash-lite"],
      "generateApiKey": true
    }
  }'`;

  const userKeyCurl = `curl -X POST "${origin}/api/v1/admin/users/<USER_ID>/api-key" \\
  -H "Authorization: Bearer <ADMIN_API_KEY_WITH_admin:provision>" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"Backend Service Key","scopes":["chat:write","models:read","tools:execute"],"expiresInDays":90}'`;

  const openWebUICurl = `curl -X POST "${origin}/api/v1/chat/completions" \\
  -H "Authorization: Bearer ${revealedToken?.plaintext || 'odk_user_api_key'}" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"host-ops-rag","messages":[{"role":"user","content":"Summarize our host deployment guide"}]}'`;

  // --- NON-ADMIN READ-ONLY VIEW ---
  if (!isAdmin) {
    return (
      <div className="flex-1 overflow-y-auto bg-white dark:bg-zinc-950 p-6">
        <div className="max-w-5xl mx-auto space-y-6">
          <div className="pb-4 border-b border-slate-200 dark:border-zinc-800">
            <h1 className="font-display text-xl font-bold text-slate-900 dark:text-zinc-100">
              My Access &amp; Admin-Issued API Keys
            </h1>
            <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
              {user.tenantName ? `Tenant: ${user.tenantName} · ` : ''}
              API key provisioning and model permissions are managed exclusively by your Host
              Administrator.
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/60 p-4 flex items-start gap-3 text-xs text-slate-600 dark:text-zinc-300">
            <Lock className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
            <p>
              Non-admin accounts cannot generate or revoke API keys. Contact your Host Administrator
              if you need a new API key or additional model access.
            </p>
          </div>

          <section className="space-y-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
              Assigned API Keys ({tokens.length})
            </h2>
            <div className="rounded-xl border border-slate-200 dark:border-zinc-800 overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-slate-500 dark:text-zinc-400">
                    <th className="py-2.5 px-4 font-medium">Label</th>
                    <th className="py-2.5 px-3 font-medium">Prefix</th>
                    <th className="py-2.5 px-3 font-medium">Scopes</th>
                    <th className="py-2.5 px-4 font-medium text-right">Last Used</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80 dark:divide-zinc-800">
                  {tokens.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-slate-500 dark:text-zinc-400">
                        No API keys have been issued to your account yet.
                      </td>
                    </tr>
                  ) : (
                    tokens.map((tok) => (
                      <tr key={tok.id}>
                        <td className="py-3 px-4 font-medium text-slate-900 dark:text-zinc-100">
                          {tok.name}
                        </td>
                        <td className="py-3 px-3 font-mono text-slate-600 dark:text-zinc-400">
                          {tok.prefix}...
                        </td>
                        <td className="py-3 px-3 font-mono text-[11px] text-slate-600 dark:text-zinc-400">
                          {tok.scopes.join(', ')}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                          {tok.lastUsedAt ? new Date(tok.lastUsedAt).toLocaleDateString() : 'Never'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="space-y-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
              Authorized Models ({accessibleModels.length})
            </h2>
            {accessibleModels.length === 0 ? (
              <p className="text-xs text-slate-500">No models assigned to your account.</p>
            ) : (
              <div className="divide-y divide-slate-200/80 dark:divide-zinc-800 rounded-xl border border-slate-200 dark:border-zinc-800">
                {accessibleModels.map((m) => (
                  <div key={`${m.providerId}::${m.id}`} className="px-4 py-2.5 flex items-center justify-between text-xs">
                    <span className="font-mono font-medium text-slate-900 dark:text-zinc-100">
                      {m.id}
                    </span>
                    <span className="text-slate-500 dark:text-zinc-400">
                      {m.isProfile ? `Mapped Profile → ${m.baseModelId}` : m.providerName}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    );
  }

  // --- ADMIN GOVERNANCE CONSOLE ---
  const selectedTargetUser = users.find((u) => u.id === targetUserId);

  return (
    <div className="flex-1 overflow-y-auto bg-white dark:bg-zinc-950 p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-zinc-800">
          <div>
            <h1 className="font-display text-xl font-bold text-slate-900 dark:text-zinc-100">
              Team Members, Access Permissions &amp; Keys
            </h1>
            <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
              Add team workspaces and user accounts, choose which AI models each person can use, and create personal access keys.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setError(null);
                setShowTenantModal(true);
              }}
              className="flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-2 text-xs font-medium cursor-pointer"
            >
              <Building2 className="w-3.5 h-3.5" />
              <span>Add Organization</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setShowUserModal(true);
              }}
              className="flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 hover:bg-slate-50 dark:hover:bg-zinc-900 text-slate-700 dark:text-zinc-200 px-3.5 py-2 text-xs font-medium cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Add Member</span>
            </button>
          </div>
        </div>

        {/* Clean Segmented Sub-Navigation */}
        <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800">
          {[
            { id: 'tenants' as const, label: `Organizations & Members (${users.length})` },
            { id: 'keys' as const, label: `Access Keys (${tokens.length})` },
            { id: 'openapi' as const, label: 'Developer API Reference' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === tab.id
                  ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 shadow-2xs'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-xs text-red-700 dark:text-red-300"
          >
            {error}
          </div>
        )}

        {/* One-time Revealed API Key Banner */}
        {revealedToken && (
          <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                New API Key generated for {revealedToken.label} — copy now (shown once)
              </p>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void copyText(revealedToken.plaintext)}
                  className="flex items-center gap-1 rounded-md border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-zinc-900 px-2.5 py-1 text-xs font-medium text-emerald-800 dark:text-emerald-200 cursor-pointer"
                >
                  {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copied ? 'Copied' : 'Copy Key'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setRevealedToken(null)}
                  aria-label="Dismiss key reveal"
                  className="p-1 rounded text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            <code className="block w-full overflow-x-auto rounded bg-white dark:bg-zinc-950 border border-emerald-200 dark:border-emerald-900 px-3 py-2 text-xs font-mono text-slate-900 dark:text-zinc-100">
              {revealedToken.plaintext}
            </code>
          </div>
        )}

        {/* TAB 1: TENANTS & USERS */}
        {activeTab === 'tenants' && (
          <div className="space-y-8">
            <section className="space-y-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                Registered Tenants ({tenants.length})
              </h2>
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-slate-500 dark:text-zinc-400">
                      <th className="py-2.5 px-4 font-medium">Tenant</th>
                      <th className="py-2.5 px-3 font-medium">Slug</th>
                      <th className="py-2.5 px-3 font-medium">Plan</th>
                      <th className="py-2.5 px-3 font-medium">Users</th>
                      <th className="py-2.5 px-4 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/80 dark:divide-zinc-800">
                    {tenants.map((t) => (
                      <tr key={t.id}>
                        <td className="py-3 px-4 font-medium text-slate-900 dark:text-zinc-100">
                          {t.name}
                        </td>
                        <td className="py-3 px-3 font-mono text-slate-600 dark:text-zinc-400">
                          {t.slug}
                        </td>
                        <td className="py-3 px-3 capitalize text-slate-600 dark:text-zinc-400">
                          {t.plan}
                        </td>
                        <td className="py-3 px-3 font-mono tabular-nums text-slate-600 dark:text-zinc-400">
                          {t.userCount ?? 0}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {t.slug !== 'default-org' ? (
                            <button
                              type="button"
                              onClick={() => void handleDeleteTenant(t.id)}
                              className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Remove</span>
                            </button>
                          ) : (
                            <span className="text-[11px] text-slate-400">Primary</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Default Non-Admin Menu Visibility Controls */}
            <section
              aria-labelledby="non-admin-menu-defaults-heading"
              className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/50 dark:bg-zinc-900/40 p-5 space-y-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2
                    id="non-admin-menu-defaults-heading"
                    className="text-sm font-semibold text-slate-900 dark:text-zinc-100 flex items-center gap-2"
                  >
                    <LayoutGrid className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    <span>Non-Admin Workspace Menu Access</span>
                  </h2>
                  <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                    Enable or disable sidebar menus for non-admin users globally. Individual users
                    can also be customized below.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={savingDefaultMenus}
                    onClick={() => void handleSaveDefaultNonAdminMenus([...DEFAULT_NON_ADMIN_MENU_IDS])}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-200 cursor-pointer disabled:opacity-50"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset to Default (6)</span>
                  </button>
                  <button
                    type="button"
                    disabled={savingDefaultMenus}
                    onClick={() => void handleSaveDefaultNonAdminMenus()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{savingDefaultMenus ? 'Saving...' : 'Save Menu Defaults'}</span>
                  </button>
                </div>
              </div>

              {menuSavedBanner && (
                <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200">
                  {menuSavedBanner}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {CONFIGURABLE_NON_ADMIN_MENU_ITEMS.map((item) => {
                  const enabled = defaultNonAdminMenus.includes(item.id);
                  return (
                    <label
                      key={item.id}
                      className={`flex items-start gap-2.5 rounded-lg border p-3 transition-colors cursor-pointer ${
                        enabled
                          ? 'border-blue-300 dark:border-blue-800 bg-white dark:bg-zinc-900'
                          : 'border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/50 opacity-80'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={() => toggleDefaultNonAdminMenu(item.id)}
                        aria-label={`Enable ${item.label} for non-admin users`}
                        className="mt-0.5 rounded border-slate-300 text-blue-600"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                            {item.label}
                          </span>
                          {item.defaultEnabled && (
                            <span className="text-[10px] font-medium text-slate-500 dark:text-zinc-400">
                              · Default
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-zinc-400">
                          {item.description}
                        </p>
                      </div>
                    </label>
                  );
                })}
              </div>
            </section>

            <section className="space-y-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                Users &amp; Per-User Access Control ({users.length})
              </h2>
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-slate-500 dark:text-zinc-400">
                      <th className="py-2.5 px-4 font-medium">User</th>
                      <th className="py-2.5 px-3 font-medium">Tenant</th>
                      <th className="py-2.5 px-3 font-medium">Role</th>
                      <th className="py-2.5 px-3 font-medium">Allowed Menus</th>
                      <th className="py-2.5 px-3 font-medium">Allowed Models</th>
                      <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/80 dark:divide-zinc-800">
                    {users.map((u) => {
                      const effectiveMenus = (u.allowedMenus || defaultNonAdminMenus) as NonAdminMenuId[];
                      const isCustomMenus = u.role !== 'admin' && Array.isArray(u.customAllowedMenus);
                      return (
                        <tr key={u.id}>
                          <td className="py-3 px-4">
                            <p className="font-medium text-slate-900 dark:text-zinc-100">{u.name}</p>
                            <p className="text-[11px] text-slate-500 dark:text-zinc-400">{u.email}</p>
                          </td>
                          <td className="py-3 px-3 text-slate-600 dark:text-zinc-400">
                            {u.tenantName || 'Default'}
                          </td>
                          <td className="py-3 px-3">
                            <select
                              value={u.role}
                              disabled={u.id === user.id}
                              aria-label={`Role for ${u.email}`}
                              onChange={(e) => void handleRoleChange(u.id, e.target.value as UserRole)}
                              className="rounded border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1 text-xs"
                            >
                              <option value="admin">admin</option>
                              <option value="user">user</option>
                            </select>
                          </td>
                          <td className="py-3 px-3 text-[11px] text-slate-600 dark:text-zinc-300">
                            {u.role === 'admin' ? (
                              <span>All menus (Admin)</span>
                            ) : (
                              <div>
                                <span className="font-medium text-slate-800 dark:text-zinc-200">
                                  {isCustomMenus
                                    ? `Custom (${effectiveMenus.length})`
                                    : `Default (${effectiveMenus.length})`}
                                </span>
                                <p className="text-[10px] text-slate-500 dark:text-zinc-400 max-w-[200px] truncate">
                                  {effectiveMenus.length > 0
                                    ? effectiveMenus.map((m) => getMenuDisplayLabel(m)).join(', ')
                                    : 'No menus enabled'}
                                </p>
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-3 font-mono text-[11px] text-slate-600 dark:text-zinc-300">
                            {u.role === 'admin'
                              ? 'All models (Admin)'
                              : u.allowedModelIds.length > 0
                                ? u.allowedModelIds.join(', ')
                                : 'None assigned'}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap space-x-1.5">
                            {u.role !== 'admin' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMenuAclUser(u);
                                    if (Array.isArray(u.customAllowedMenus)) {
                                      setMenuAclMode('custom');
                                      setMenuAclSelection([...u.customAllowedMenus]);
                                    } else {
                                      setMenuAclMode('default');
                                      setMenuAclSelection([...defaultNonAdminMenus]);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-zinc-700 px-2.5 py-1 text-xs text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 cursor-pointer"
                                >
                                  <LayoutGrid className="w-3 h-3" />
                                  <span>Menus</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAclUser(u);
                                    setAclSelection(u.allowedModelIds);
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-zinc-700 px-2.5 py-1 text-xs text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 cursor-pointer"
                                >
                                  <SlidersHorizontal className="w-3 h-3" />
                                  <span>Models ACL</span>
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setTargetUserId(u.id);
                                setActiveTab('keys');
                              }}
                              className="inline-flex items-center gap-1 rounded border border-blue-200 dark:border-blue-800 px-2.5 py-1 text-xs text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/40 cursor-pointer"
                            >
                              <KeyRound className="w-3 h-3" />
                              <span>Mint Key</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {/* TAB 2: ADMIN USER API KEY PROVISIONING */}
        {activeTab === 'keys' && (
          <div className="space-y-6">
            <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/60 p-5 space-y-4">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  Generate API Key for a User (Admin Only)
                </h2>
              </div>

              <form onSubmit={handleGenerateKey} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label
                      htmlFor="key-target-user"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                    >
                      Target User
                    </label>
                    <select
                      id="key-target-user"
                      value={targetUserId}
                      onChange={(e) => setTargetUserId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                    >
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} ({u.email}) — {u.role}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="pat-name"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                    >
                      Key Label
                    </label>
                    <input
                      id="pat-name"
                      type="text"
                      value={keyLabel}
                      onChange={(e) => setKeyLabel(e.target.value)}
                      placeholder="e.g. Tenant Backend Integration"
                      required
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="pat-expiry"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                    >
                      Expiration
                    </label>
                    <select
                      id="pat-expiry"
                      value={expiresInDays}
                      onChange={(e) => setExpiresInDays(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                    >
                      <option value="30">30 days</option>
                      <option value="90">90 days</option>
                      <option value="365">1 year</option>
                      <option value="never">No expiration</option>
                    </select>
                  </div>
                </div>

                <div>
                  <span className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5">
                    Permission Scopes
                  </span>
                  <div className="flex flex-wrap gap-3">
                    {ALL_SCOPES.filter(
                      (sc) => !sc.adminOnly || selectedTargetUser?.role === 'admin'
                    ).map((sc) => (
                      <label
                        key={sc.id}
                        className="inline-flex items-center gap-1.5 text-xs font-mono text-slate-700 dark:text-zinc-300 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={selectedScopes.includes(sc.id)}
                          onChange={() =>
                            setSelectedScopes((prev) =>
                              prev.includes(sc.id)
                                ? prev.filter((s) => s !== sc.id)
                                : [...prev, sc.id]
                            )
                          }
                          className="rounded border-slate-300 text-blue-600"
                        />
                        <span>{sc.label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={creatingKey}
                  className="flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{creatingKey ? 'Generating...' : 'Generate User API Key'}</span>
                </button>
              </form>
            </section>

            <section className="space-y-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                All Issued User API Keys ({tokens.length})
              </h2>
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-slate-500 dark:text-zinc-400">
                      <th className="py-2.5 px-4 font-medium">Owner</th>
                      <th className="py-2.5 px-3 font-medium">Label</th>
                      <th className="py-2.5 px-3 font-medium">Prefix</th>
                      <th className="py-2.5 px-3 font-medium">Scopes</th>
                      <th className="py-2.5 px-4 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/80 dark:divide-zinc-800">
                    {tokens.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-slate-500 dark:text-zinc-400">
                          No user API keys have been minted yet.
                        </td>
                      </tr>
                    ) : (
                      tokens.map((tok) => (
                        <tr key={tok.id}>
                          <td className="py-3 px-4">
                            <p className="font-medium text-slate-900 dark:text-zinc-100">
                              {tok.userName || user.name}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                              {tok.userEmail || user.email}
                            </p>
                          </td>
                          <td className="py-3 px-3 font-medium text-slate-800 dark:text-zinc-200">
                            {tok.name}
                          </td>
                          <td className="py-3 px-3 font-mono text-slate-600 dark:text-zinc-400">
                            {tok.prefix}...
                          </td>
                          <td className="py-3 px-3 font-mono text-[11px] text-slate-600 dark:text-zinc-400">
                            {tok.scopes.join(', ')}
                          </td>
                          <td className="py-3 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => void handleRevokeKey(tok)}
                              className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Revoke</span>
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {/* TAB 3: OPENAPI 3.1 SPEC & ADMIN PROVISIONING CURL EXAMPLES */}
        {activeTab === 'openapi' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/60 p-4">
              <div className="flex items-center gap-2.5">
                <FileCode2 className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                <div>
                  <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                    OpenAPI 3.1.0 Specification Endpoint
                  </p>
                  <p className="font-mono text-[11px] text-slate-500 dark:text-zinc-400">
                    GET {origin}/api/openapi.json
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void copyText(`${origin}/api/openapi.json`)}
                className="flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Copy Spec URL</span>
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <h2 className="text-xs font-semibold text-slate-900 dark:text-zinc-100 mb-1.5">
                  1. Admin-Only Tenant Registration + Initial User &amp; API Key
                </h2>
                <pre className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-950 text-slate-100 p-4 overflow-x-auto text-xs font-mono leading-relaxed">
                  {tenantCurl}
                </pre>
              </div>

              <div>
                <h2 className="text-xs font-semibold text-slate-900 dark:text-zinc-100 mb-1.5">
                  2. Admin-Only User API Key Generation
                </h2>
                <pre className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-950 text-slate-100 p-4 overflow-x-auto text-xs font-mono leading-relaxed">
                  {userKeyCurl}
                </pre>
              </div>

              <div>
                <h2 className="text-xs font-semibold text-slate-900 dark:text-zinc-100 mb-1.5">
                  3. OpenWebUI-Compatible Chat Completions (Mapped Profile + ACL Enforced)
                </h2>
                <pre className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-950 text-slate-100 p-4 overflow-x-auto text-xs font-mono leading-relaxed">
                  {openWebUICurl}
                </pre>
              </div>

              {openApiJson && (
                <div>
                  <h2 className="text-xs font-semibold text-slate-900 dark:text-zinc-100 mb-1.5">
                    Live /api/openapi.json Schema
                  </h2>
                  <pre className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-slate-800 dark:text-zinc-200 p-4 overflow-x-auto max-h-80 text-[11px] font-mono leading-relaxed">
                    {openApiJson}
                  </pre>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Modal: Register Tenant */}
      {showTenantModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="register-tenant-title"
        >
          <div className="w-full max-w-xl rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-zinc-800">
              <h2
                id="register-tenant-title"
                className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100"
              >
                Register New Tenant
              </h2>
              <button
                type="button"
                onClick={() => setShowTenantModal(false)}
                aria-label="Close modal"
                className="p-1.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleRegisterTenant} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="tenant-name"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Organization / Tenant Name
                  </label>
                  <input
                    id="tenant-name"
                    type="text"
                    value={tenantName}
                    onChange={(e) => setTenantName(e.target.value)}
                    placeholder="Acme Engineering"
                    required
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor="tenant-plan"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Plan
                  </label>
                  <select
                    id="tenant-plan"
                    value={tenantPlan}
                    onChange={(e) =>
                      setTenantPlan(e.target.value as 'starter' | 'pro' | 'enterprise')
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                  >
                    <option value="starter">Starter</option>
                    <option value="pro">Pro</option>
                    <option value="enterprise">Enterprise</option>
                  </select>
                </div>
              </div>

              <div>
                <label
                  htmlFor="tenant-slug"
                  className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                >
                  Slug (optional — auto-generated if empty)
                </label>
                <input
                  id="tenant-slug"
                  type="text"
                  value={tenantSlug}
                  onChange={(e) => setTenantSlug(e.target.value)}
                  placeholder="acme-engineering"
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs font-mono"
                />
              </div>

              <label className="flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-zinc-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeInitUser}
                  onChange={(e) => setIncludeInitUser(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Provision an initial tenant user &amp; model ACLs now</span>
              </label>

              {includeInitUser && (
                <div className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/60 p-4 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="init-user-name"
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                      >
                        User Name
                      </label>
                      <input
                        id="init-user-name"
                        type="text"
                        value={initUserName}
                        onChange={(e) => setInitUserName(e.target.value)}
                        placeholder="Maya Lin"
                        required
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="init-user-email"
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                      >
                        User Email
                      </label>
                      <input
                        id="init-user-email"
                        type="email"
                        value={initUserEmail}
                        onChange={(e) => setInitUserEmail(e.target.value)}
                        placeholder="maya@acme.local"
                        required
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs"
                      />
                    </div>
                  </div>
                  <div>
                    <label
                      htmlFor="init-user-pass"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                    >
                      Initial Password (min 8 chars)
                    </label>
                    <input
                      id="init-user-pass"
                      type="password"
                      value={initUserPassword}
                      onChange={(e) => setInitUserPassword(e.target.value)}
                      placeholder="Minimum 8 characters"
                      required
                      minLength={8}
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <p className="text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5">
                      Allowed Models for This User
                    </p>
                    <div className="space-y-1 max-h-32 overflow-y-auto">
                      {assignableModels.map((m) => (
                        <label
                          key={m.id}
                          className="flex items-center gap-2 text-xs text-slate-700 dark:text-zinc-300 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={initUserModels.includes(m.id)}
                            onChange={() => toggleList(initUserModels, m.id, setInitUserModels)}
                            className="rounded border-slate-300 text-blue-600"
                          />
                          <span className="font-mono text-[11px]">{m.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={initUserGenKey}
                      onChange={(e) => setInitUserGenKey(e.target.checked)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    <span>Generate an initial API key (odk_...) immediately</span>
                  </label>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowTenantModal(false)}
                  className="rounded-lg border border-slate-200 dark:border-zinc-700 px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  Register Tenant
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Create User */}
      {showUserModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-user-title"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl my-8">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-zinc-800">
              <h2
                id="create-user-title"
                className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100"
              >
                Create User Account (Admin Only)
              </h2>
              <button
                type="button"
                onClick={() => setShowUserModal(false)}
                aria-label="Close modal"
                className="p-1.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateUser} className="mt-4 space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="nu-tenant"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Tenant
                  </label>
                  <select
                    id="nu-tenant"
                    value={newUserTenantId}
                    onChange={(e) => setNewUserTenantId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                  >
                    {tenants.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="nu-role"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Role
                  </label>
                  <select
                    id="nu-role"
                    value={newUserRole}
                    onChange={(e) => setNewUserRole(e.target.value as UserRole)}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                  >
                    <option value="user">User (Restricted ACL)</option>
                    <option value="admin">Host Admin</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="nu-name"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Full Name
                  </label>
                  <input
                    id="nu-name"
                    type="text"
                    value={newUserName}
                    onChange={(e) => setNewUserName(e.target.value)}
                    placeholder="Budi Santoso"
                    required
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor="nu-email"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Email Address
                  </label>
                  <input
                    id="nu-email"
                    type="email"
                    value={newUserEmail}
                    onChange={(e) => setNewUserEmail(e.target.value)}
                    placeholder="budi@company.local"
                    required
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="nu-pass"
                  className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                >
                  Password (min 8 chars)
                </label>
                <input
                  id="nu-pass"
                  type="password"
                  value={newUserPassword}
                  onChange={(e) => setNewUserPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  required
                  minLength={8}
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                />
              </div>

              {newUserRole === 'user' && (
                <div className="rounded-lg border border-slate-200 dark:border-zinc-800 p-3 space-y-1.5">
                  <p className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                    Allowed Models for This User
                  </p>
                  <div className="space-y-1 max-h-32 overflow-y-auto">
                    {assignableModels.map((m) => (
                      <label
                        key={m.id}
                        className="flex items-center gap-2 text-xs text-slate-700 dark:text-zinc-300 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={newUserModels.includes(m.id)}
                          onChange={() => toggleList(newUserModels, m.id, setNewUserModels)}
                          className="rounded border-slate-300 text-blue-600"
                        />
                        <span className="font-mono text-[11px]">{m.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newUserGenKey}
                  onChange={(e) => setNewUserGenKey(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Generate API key (odk_...) for this user right away</span>
              </label>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowUserModal(false)}
                  className="rounded-lg border border-slate-200 dark:border-zinc-700 px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  Create User
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Configure Per-User Model ACL */}
      {aclUser && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="acl-modal-title"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2
                  id="acl-modal-title"
                  className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100"
                >
                  Model Access Control
                </h2>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  {aclUser.name} ({aclUser.email})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAclUser(null)}
                aria-label="Close modal"
                className="p-1.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5 max-h-64 overflow-y-auto rounded-lg border border-slate-200 dark:border-zinc-800 p-3">
              {assignableModels.map((m) => (
                <label
                  key={m.id}
                  className="flex items-center gap-2.5 py-1 text-xs text-slate-700 dark:text-zinc-300 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={aclSelection.includes(m.id)}
                    onChange={() => toggleList(aclSelection, m.id, setAclSelection)}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  <span className="font-mono text-[11px]">{m.label}</span>
                </label>
              ))}
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAclUser(null)}
                className="rounded-lg border border-slate-200 dark:border-zinc-700 px-4 py-2 text-xs font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSaveAcl()}
                className="rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 text-xs font-medium cursor-pointer"
              >
                Save Permissions
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Configure Per-User Menu Access */}
      {menuAclUser && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="menu-acl-modal-title"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2
                  id="menu-acl-modal-title"
                  className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100"
                >
                  User Menu Access
                </h2>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  {menuAclUser.name} ({menuAclUser.email})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMenuAclUser(null)}
                aria-label="Close modal"
                className="p-1.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setMenuAclMode('default');
                  setMenuAclSelection([...defaultNonAdminMenus]);
                }}
                className={`rounded-lg border px-3 py-2 text-xs font-medium text-left cursor-pointer ${
                  menuAclMode === 'default'
                    ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                    : 'border-slate-200 dark:border-zinc-700 text-slate-600 dark:text-zinc-300'
                }`}
              >
                Use Workspace Default
                <span className="block text-[10px] font-normal opacity-80">
                  Inherits {defaultNonAdminMenus.length} enabled menus
                </span>
              </button>
              <button
                type="button"
                onClick={() => setMenuAclMode('custom')}
                className={`rounded-lg border px-3 py-2 text-xs font-medium text-left cursor-pointer ${
                  menuAclMode === 'custom'
                    ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                    : 'border-slate-200 dark:border-zinc-700 text-slate-600 dark:text-zinc-300'
                }`}
              >
                Custom Menus
                <span className="block text-[10px] font-normal opacity-80">
                  Override for this user
                </span>
              </button>
            </div>

            <div className="space-y-1.5 max-h-64 overflow-y-auto rounded-lg border border-slate-200 dark:border-zinc-800 p-3">
              {CONFIGURABLE_NON_ADMIN_MENU_ITEMS.map((item) => {
                const checked =
                  menuAclMode === 'default'
                    ? defaultNonAdminMenus.includes(item.id)
                    : menuAclSelection.includes(item.id);
                return (
                  <label
                    key={item.id}
                    className={`flex items-start gap-2.5 py-1 text-xs ${
                      menuAclMode === 'default'
                        ? 'opacity-65 cursor-not-allowed'
                        : 'text-slate-700 dark:text-zinc-300 cursor-pointer'
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={menuAclMode === 'default'}
                      checked={checked}
                      onChange={() => {
                        setMenuAclSelection((prev) =>
                          prev.includes(item.id)
                            ? prev.filter((id) => id !== item.id)
                            : [...prev, item.id]
                        );
                      }}
                      className="mt-0.5 rounded border-slate-300 text-blue-600"
                    />
                    <div className="min-w-0">
                      <span className="font-medium text-slate-900 dark:text-zinc-100">
                        {item.label}
                      </span>
                      <p className="text-[10px] text-slate-500 dark:text-zinc-400">
                        {item.description}
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMenuAclUser(null)}
                className="rounded-lg border border-slate-200 dark:border-zinc-700 px-4 py-2 text-xs font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingUserMenus}
                onClick={() => void handleSaveUserMenus()}
                className="rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                {savingUserMenus ? 'Saving...' : 'Save Menu Access'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
