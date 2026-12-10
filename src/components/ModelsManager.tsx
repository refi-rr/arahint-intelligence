import React, { useEffect, useState } from 'react';
import { BookOpen, Layers, Lock, Pencil, Plus, RefreshCw, Server, Trash2, Users, Wrench, X } from 'lucide-react';
import { api } from '../services/api';
import { PROVIDER_PRESETS, type ProviderPreset } from './ConnectionsManager';
import type {
  AccessibleModelEntry,
  KnowledgeCollection,
  ModelParameters,
  ModelProfile,
  ProviderType,
  PublicProvider,
  PublicUser,
  ReasoningEffort,
  SkillRecord,
  ToolDefinition,
} from '../types';

interface ModelsManagerProps {
  user: PublicUser;
  accessibleModels: AccessibleModelEntry[];
  profiles: ModelProfile[];
  providers: PublicProvider[];
  collections: KnowledgeCollection[];
  tools: ToolDefinition[];
  skills: SkillRecord[];
  onRefreshModels: () => Promise<void>;
  onRefreshProviders: () => Promise<void>;
}

function slugifyId(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+/g, '-')
    .replace(/[-_.]+$/, '')
    .slice(0, 62);
}

function parseModelList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,]+/)) {
    const cleaned = part.trim();
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

export const ModelsManager: React.FC<ModelsManagerProps> = ({
  user,
  accessibleModels,
  profiles,
  providers,
  collections,
  tools,
  skills,
  onRefreshModels,
  onRefreshProviders,
}) => {
  const isAdmin = user.role === 'admin';
  const [adminUsers, setAdminUsers] = useState<PublicUser[]>([]);
  const [pageError, setPageError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Create / Edit Profile Modal
  const [showModal, setShowModal] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [profileId, setProfileId] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [providerId, setProviderId] = useState('');
  const [baseModelId, setBaseModelId] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [knowledgeIds, setKnowledgeIds] = useState<string[]>([]);
  const [toolIds, setToolIds] = useState<string[]>([]);
  const [skillIds, setSkillIds] = useState<string[]>([]);
  const [paramTemp, setParamTemp] = useState('');
  const [paramMaxTokens, setParamMaxTokens] = useState('');
  const [paramReasoning, setParamReasoning] = useState<'' | ReasoningEffort>('');
  const [accessControl, setAccessControl] = useState<'public' | 'restricted'>('restricted');
  const [allowedUserIds, setAllowedUserIds] = useState<string[]>([]);

  // Quick Add Base Model / New Provider Modal
  const [showAddModelModal, setShowAddModelModal] = useState(false);
  const [addModelTab, setAddModelTab] = useState<'existing' | 'new-provider'>('existing');
  const [addModelError, setAddModelError] = useState<string | null>(null);
  const [addModelSaving, setAddModelSaving] = useState(false);
  const [targetProviderId, setTargetProviderId] = useState('');
  const [newModelsCsv, setNewModelsCsv] = useState('');
  // New Provider tab fields
  const [newProvName, setNewProvName] = useState('');
  const [newProvType, setNewProvType] =
    useState<Exclude<ProviderType, 'gemini-builtin'>>('openai-compatible');
  const [newProvUrl, setNewProvUrl] = useState('https://api.openai.com/v1');
  const [newProvKey, setNewProvKey] = useState('');
  const [newProvModels, setNewProvModels] = useState('gpt-4o-mini, gpt-4o');
  // Live model auto-detection in Add Model / Provider modal
  const [discoveringModels, setDiscoveringModels] = useState(false);
  const [discoverNotice, setDiscoverNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [discoveredList, setDiscoveredList] = useState<string[]>([]);

  useEffect(() => {
    if (!isAdmin) return;
    api
      .listAdminUsers()
      .then((res) => setAdminUsers(res.users))
      .catch(() => {});
  }, [isAdmin]);

  const enabledProviders = providers.filter((p) => p.enabled);
  const orderedProviders = [...enabledProviders, ...providers.filter((p) => !p.enabled)];
  const activeProvider = orderedProviders.find((p) => p.id === providerId) || orderedProviders[0];

  const openCreateModal = () => {
    const firstProv = orderedProviders[0];
    setEditingId(null);
    setProfileId('');
    setSlugTouched(false);
    setName('');
    setDescription('');
    setProviderId(firstProv?.id || '');
    setBaseModelId(firstProv?.models[0] || '');
    setSystemPrompt('');
    setKnowledgeIds(collections[0] ? [collections[0].id] : []);
    setToolIds(tools.filter((t) => t.enabled).slice(0, 2).map((t) => t.id));
    setSkillIds([]);
    setParamTemp('');
    setParamMaxTokens('');
    setParamReasoning('');
    setAccessControl('restricted');
    setAllowedUserIds([]);
    setModalError(null);
    setShowModal(true);
  };

  const openEditModal = (profile: ModelProfile) => {
    setEditingId(profile.id);
    setProfileId(profile.id);
    setSlugTouched(true);
    setName(profile.name);
    setDescription(profile.description);
    setProviderId(profile.providerId);
    setBaseModelId(profile.baseModelId);
    setSystemPrompt(profile.systemPrompt);
    setKnowledgeIds(profile.knowledgeIds);
    setToolIds(profile.toolIds);
    setSkillIds(profile.skillIds || []);
    setParamTemp(
      typeof profile.modelParams?.temperature === 'number'
        ? String(profile.modelParams.temperature)
        : ''
    );
    setParamMaxTokens(
      typeof profile.modelParams?.maxTokens === 'number'
        ? String(profile.modelParams.maxTokens)
        : ''
    );
    setParamReasoning(profile.modelParams?.reasoningEffort || '');
    setAccessControl(profile.accessControl);
    setAllowedUserIds(profile.allowedUserIds);
    setModalError(null);
    setShowModal(true);
  };

  const openAddModelModal = (tab: 'existing' | 'new-provider' = 'existing', preselectId?: string) => {
    setAddModelTab(tab);
    setAddModelError(null);
    setDiscoverNotice(null);
    setDiscoveredList([]);
    setTargetProviderId(preselectId || orderedProviders[0]?.id || '');
    setNewModelsCsv('');
    setNewProvName('');
    setNewProvType('openai-compatible');
    setNewProvUrl('https://api.openai.com/v1');
    setNewProvKey('');
    setNewProvModels('gpt-4o-mini, gpt-4o');
    setShowAddModelModal(true);
  };

  const applyPreset = (preset: ProviderPreset) => {
    setNewProvName(preset.label);
    setNewProvType(preset.type);
    setNewProvUrl(preset.baseUrl);
    setNewProvModels(preset.models);
    setAddModelError(null);
    setDiscoverNotice(null);
    setDiscoveredList([]);
  };

  const handleAutoDetectModels = async () => {
    setDiscoveringModels(true);
    setDiscoverNotice(null);
    setAddModelError(null);
    try {
      if (addModelTab === 'existing') {
        const chosen = providers.find((p) => p.id === targetProviderId);
        if (!chosen) {
          setDiscoverNotice({ ok: false, text: 'Select an AI provider first.' });
          return;
        }
        const res = await api.discoverModels({
          type: chosen.type,
          baseUrl: chosen.baseUrl,
          providerId: chosen.id,
        });
        setDiscoverNotice({ ok: res.ok, text: res.message });
        if (res.ok && res.models.length > 0) {
          setDiscoveredList(res.models);
          const unadded = res.models.filter((m) => !chosen.models.includes(m));
          if (!newModelsCsv.trim()) {
            setNewModelsCsv((unadded.length > 0 ? unadded : res.models).slice(0, 25).join(', '));
          }
        }
      } else {
        const res = await api.discoverModels({
          type: newProvType,
          baseUrl: newProvUrl.trim(),
          apiKey: newProvKey.trim(),
        });
        setDiscoverNotice({ ok: res.ok, text: res.message });
        if (res.ok && res.models.length > 0) {
          setDiscoveredList(res.models);
          const current = parseModelList(newProvModels);
          const isDefaultPreset =
            current.length === 0 ||
            current.join(', ') === 'gpt-4o-mini, gpt-4o' ||
            PROVIDER_PRESETS.some((p) => p.models === newProvModels);
          if (isDefaultPreset) {
            setNewProvModels(res.models.slice(0, 30).join(', '));
          }
        }
      }
    } catch (err) {
      setDiscoverNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to detect models from endpoint.',
      });
    } finally {
      setDiscoveringModels(false);
    }
  };

  const toggleDetectedIntoCsv = (modelId: string, currentCsv: string, setter: (v: string) => void) => {
    const list = parseModelList(currentCsv);
    if (list.includes(modelId)) {
      setter(list.filter((m) => m !== modelId).join(', '));
    } else {
      setter([...list, modelId].join(', '));
    }
  };

  const toggleItem = (list: string[], id: string, setter: (v: string[]) => void) => {
    setter(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    const cleanedSlug = (profileId || slugifyId(name)).trim().toLowerCase();
    const cleanedBaseModel = baseModelId.trim();

    if (!cleanedSlug || !/^[a-z0-9][a-z0-9._-]{1,62}$/.test(cleanedSlug)) {
      setModalError(
        'Model Profile ID must be at least 2 characters, lowercase alphanumeric with . _ or -.'
      );
      return;
    }
    if (!providerId) {
      setModalError('Select a Base AI Provider first.');
      return;
    }
    if (!cleanedBaseModel) {
      setModalError('Enter or select a Base Model ID.');
      return;
    }

    setSaving(true);
    try {
      // Ensure selected provider is enabled so the mapped profile is immediately usable
      const selectedProv = providers.find((p) => p.id === providerId);
      if (selectedProv && !selectedProv.enabled) {
        await api.updateProvider(selectedProv.id, { enabled: true });
      }

      const modelParams: ModelParameters = {};
      if (paramTemp.trim() !== '') modelParams.temperature = Number(paramTemp);
      if (paramMaxTokens.trim() !== '') modelParams.maxTokens = Number(paramMaxTokens);
      if (paramReasoning) modelParams.reasoningEffort = paramReasoning;

      if (editingId) {
        await api.updateModelProfile(editingId, {
          name: name.trim(),
          description: description.trim(),
          providerId,
          baseModelId: cleanedBaseModel,
          systemPrompt,
          knowledgeIds,
          toolIds,
          skillIds,
          modelParams,
          accessControl,
          allowedUserIds,
        });
      } else {
        await api.createModelProfile({
          id: cleanedSlug,
          name: name.trim(),
          description: description.trim(),
          providerId,
          baseModelId: cleanedBaseModel,
          systemPrompt,
          knowledgeIds,
          toolIds,
          skillIds,
          modelParams,
          accessControl,
          allowedUserIds,
        });
      }
      await onRefreshProviders();
      setShowModal(false);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to save model profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleAddModelSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddModelError(null);
    setAddModelSaving(true);
    try {
      if (addModelTab === 'existing') {
        const models = parseModelList(newModelsCsv);
        if (!targetProviderId) {
          setAddModelError('Select an AI provider.');
          return;
        }
        if (models.length === 0) {
          setAddModelError('Enter at least one model ID (comma or newline separated).');
          return;
        }
        await api.addProviderModels(targetProviderId, models);
        const chosen = providers.find((p) => p.id === targetProviderId);
        if (chosen && !chosen.enabled) {
          await api.updateProvider(targetProviderId, { enabled: true });
        }
      } else {
        const models = parseModelList(newProvModels);
        if (!newProvName.trim()) {
          setAddModelError('Provider connection name is required.');
          return;
        }
        if (models.length === 0) {
          setAddModelError('Specify at least one model ID.');
          return;
        }
        await api.createProvider({
          name: newProvName.trim(),
          type: newProvType,
          baseUrl: newProvUrl.trim(),
          apiKey: newProvKey.trim() || undefined,
          models,
          enabled: true,
        });
      }
      await onRefreshProviders();
      setShowAddModelModal(false);
    } catch (err) {
      setAddModelError(err instanceof Error ? err.message : 'Failed to add model.');
    } finally {
      setAddModelSaving(false);
    }
  };

  const handleToggleProfileEnabled = async (profile: ModelProfile) => {
    setPageError(null);
    try {
      await api.updateModelProfile(profile.id, { enabled: !profile.enabled });
      await onRefreshModels();
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Unable to toggle model profile.');
    }
  };

  const handleDeleteProfile = async (id: string) => {
    setPageError(null);
    try {
      await api.deleteModelProfile(id);
      await onRefreshModels();
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Unable to delete model profile.');
    }
  };

  const collectionMap = new Map(collections.map((c) => [c.id, c.name]));
  const toolMap = new Map(tools.map((t) => [t.id, t]));
  const providerMap = new Map(providers.map((p) => [p.id, p.name]));

  if (!isAdmin) {
    return (
      <div className="flex-1 overflow-y-auto bg-white dark:bg-zinc-950 p-6">
        <div className="max-w-5xl mx-auto space-y-6">
          <div className="pb-4 border-b border-slate-200 dark:border-zinc-800">
            <h1 className="font-display text-xl font-bold text-slate-900 dark:text-zinc-100">
              Authorized Models
            </h1>
            <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
              Your Host Administrator controls which AI models and mapped knowledge/tool profiles
              are accessible to your account.
            </p>
          </div>

          {accessibleModels.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/60 p-8 text-center space-y-2">
              <Lock className="w-6 h-6 mx-auto text-slate-400" />
              <p className="text-sm font-medium text-slate-800 dark:text-zinc-200">
                No models assigned yet
              </p>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Ask your Host Administrator to grant model access in the Tenants & Keys console.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {accessibleModels.map((m) => (
                <div
                  key={`${m.providerId}::${m.id}`}
                  className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50 p-5 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100 truncate">
                        {m.name}
                      </h2>
                      <p className="font-mono text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                        {m.id} · {m.providerName}
                      </p>
                    </div>
                    <span className="text-[11px] font-medium text-blue-600 dark:text-blue-400 shrink-0">
                      {m.isProfile ? 'Mapped Profile' : 'Base Model'}
                    </span>
                  </div>
                  {m.description && (
                    <p className="text-xs text-slate-600 dark:text-zinc-400 leading-relaxed">
                      {m.description}
                    </p>
                  )}
                  {(m.knowledgeIds.length > 0 || m.toolIds.length > 0) && (
                    <div className="pt-2 border-t border-slate-100 dark:border-zinc-800 text-[11px] text-slate-500 dark:text-zinc-400 space-y-1">
                      {m.knowledgeIds.length > 0 && (
                        <p>
                          Knowledge:{' '}
                          <span className="text-slate-700 dark:text-zinc-200">
                            {m.knowledgeIds.map((id) => collectionMap.get(id) || id).join(', ')}
                          </span>
                        </p>
                      )}
                      {m.toolIds.length > 0 && (
                        <p>
                          Tools:{' '}
                          <span className="font-mono text-slate-700 dark:text-zinc-200">
                            {m.toolIds.map((id) => toolMap.get(id)?.name || id).join(', ')}
                          </span>
                        </p>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto bg-white dark:bg-zinc-950 p-6">
      <div className="max-w-6xl mx-auto space-y-8">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-zinc-800">
          <div>
            <h1 className="font-display text-xl font-bold text-slate-900 dark:text-zinc-100">
              AI Models &amp; Custom Assistants
            </h1>
            <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
              Connect any AI model and pair it with specific document folders, custom actions, and team member permissions.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => openAddModelModal('new-provider')}
              className="flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 text-slate-800 dark:text-zinc-100 px-3.5 py-2 text-xs font-medium cursor-pointer"
            >
              <Server className="w-3.5 h-3.5" />
              <span>Add AI Model / Provider</span>
            </button>
            <button
              type="button"
              onClick={openCreateModal}
              className="flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-2 text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Create Model Profile</span>
            </button>
          </div>
        </div>

        {pageError && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-xs text-red-700 dark:text-red-300"
          >
            {pageError}
          </div>
        )}

        {/* Mapped Model Profiles */}
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
              Mapped Model Profiles ({profiles.length})
            </h2>
          </div>

          {profiles.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/60 dark:bg-zinc-900/50 p-8 text-center text-xs text-slate-500 dark:text-zinc-400">
              No custom model profiles created yet. Click &quot;Create Model Profile&quot; to bind a
              model with Knowledge Collections and Python/Webhook Tools.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {profiles.map((profile) => (
                <div
                  key={profile.id}
                  className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50 p-5 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100 truncate">
                          {profile.name}
                        </h3>
                        <p className="font-mono text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                          id: {profile.id} → {profile.baseModelId} (
                          {providerMap.get(profile.providerId) || 'Provider'})
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-zinc-400 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={profile.enabled}
                            onChange={() => void handleToggleProfileEnabled(profile)}
                            aria-label={`Enable ${profile.name}`}
                            className="rounded border-slate-300 text-blue-600"
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() => openEditModal(profile)}
                          aria-label={`Edit ${profile.name}`}
                          className="p-1.5 rounded text-slate-500 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteProfile(profile.id)}
                          aria-label={`Delete ${profile.name}`}
                          className="p-1.5 rounded text-slate-500 hover:text-red-600 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {profile.description && (
                      <p className="text-xs text-slate-600 dark:text-zinc-400 leading-relaxed">
                        {profile.description}
                      </p>
                    )}

                    <dl className="grid grid-cols-1 gap-2 pt-2 border-t border-slate-100 dark:border-zinc-800 text-xs">
                      <div className="flex items-start gap-2">
                        <BookOpen className="w-3.5 h-3.5 text-slate-400 mt-0.5 shrink-0" />
                        <div className="min-w-0">
                          <dt className="text-[11px] text-slate-500 dark:text-zinc-400">
                            Mapped Knowledge ({profile.knowledgeIds.length})
                          </dt>
                          <dd className="text-slate-800 dark:text-zinc-200 truncate">
                            {profile.knowledgeIds.length > 0
                              ? profile.knowledgeIds
                                  .map((id) => collectionMap.get(id) || id)
                                  .join(', ')
                              : 'None attached'}
                          </dd>
                        </div>
                      </div>

                      <div className="flex items-start gap-2">
                        <Wrench className="w-3.5 h-3.5 text-slate-400 mt-0.5 shrink-0" />
                        <div className="min-w-0">
                          <dt className="text-[11px] text-slate-500 dark:text-zinc-400">
                            Mapped Tools ({profile.toolIds.length})
                          </dt>
                          <dd className="font-mono text-[11px] text-slate-800 dark:text-zinc-200 truncate">
                            {profile.toolIds.length > 0
                              ? profile.toolIds
                                  .map((id) => {
                                    const t = toolMap.get(id);
                                    return t ? `${t.name}${t.kind === 'python' ? ' [py]' : ''}` : id;
                                  })
                                  .join(', ')
                              : 'None attached'}
                          </dd>
                        </div>
                      </div>

                      <div className="flex items-start gap-2">
                        <Users className="w-3.5 h-3.5 text-slate-400 mt-0.5 shrink-0" />
                        <div className="min-w-0">
                          <dt className="text-[11px] text-slate-500 dark:text-zinc-400">
                            User Access Control
                          </dt>
                          <dd className="text-slate-800 dark:text-zinc-200">
                            {profile.accessControl === 'public'
                              ? 'Public (all authenticated users)'
                              : `Restricted (${profile.allowedUserIds.length} explicit users + admins)`}
                          </dd>
                        </div>
                      </div>
                    </dl>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Base Provider Models Reference */}
        <section className="space-y-3 pt-2 border-t border-slate-200 dark:border-zinc-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                Base Models Across Enabled AI Backends
              </h2>
              <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                Non-admin users cannot access raw base models unless explicitly granted in Tenants
                &amp; Keys.
              </p>
            </div>
            <button
              type="button"
              onClick={() => openAddModelModal('existing')}
              className="flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-900 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Model to Provider</span>
            </button>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-zinc-800 overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-slate-500 dark:text-zinc-400">
                  <th className="py-2.5 px-4 font-medium">Base Model ID</th>
                  <th className="py-2.5 px-3 font-medium">AI Backend</th>
                  <th className="py-2.5 px-3 font-medium">Protocol</th>
                  <th className="py-2.5 px-4 font-medium text-right">Default Visibility</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80 dark:divide-zinc-800">
                {enabledProviders.flatMap((p) =>
                  p.models.map((m) => (
                    <tr key={`${p.id}::${m}`}>
                      <td className="py-2.5 px-4 font-mono font-medium text-slate-900 dark:text-zinc-100">
                        {m}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-zinc-400">{p.name}</td>
                      <td className="py-2.5 px-3 font-mono text-slate-500 dark:text-zinc-400">
                        {p.type}
                      </td>
                      <td className="py-2.5 px-4 text-right text-slate-500 dark:text-zinc-400">
                        Admin + explicit per-user ACL
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* Modal: Quick Add Base Model or Connect New Provider */}
      {showAddModelModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-base-model-title"
        >
          <div className="w-full max-w-xl rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-zinc-800">
              <h2
                id="add-base-model-title"
                className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100"
              >
                Add AI Model or Connect New Provider
              </h2>
              <button
                type="button"
                onClick={() => setShowAddModelModal(false)}
                aria-label="Close add model modal"
                className="p-1.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-4 inline-flex rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 p-1">
              <button
                type="button"
                onClick={() => {
                  setAddModelTab('existing');
                  setAddModelError(null);
                  setDiscoverNotice(null);
                  setDiscoveredList([]);
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer ${
                  addModelTab === 'existing'
                    ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 shadow-xs'
                    : 'text-slate-600 dark:text-zinc-400'
                }`}
              >
                Add to Existing Provider
              </button>
              <button
                type="button"
                onClick={() => {
                  setAddModelTab('new-provider');
                  setAddModelError(null);
                  setDiscoverNotice(null);
                  setDiscoveredList([]);
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer ${
                  addModelTab === 'new-provider'
                    ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 shadow-xs'
                    : 'text-slate-600 dark:text-zinc-400'
                }`}
              >
                Connect New Provider
              </button>
            </div>

            {addModelError && (
              <div
                role="alert"
                className="mt-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2 text-xs text-red-700 dark:text-red-300"
              >
                {addModelError}
              </div>
            )}

            <form onSubmit={handleAddModelSubmit} className="mt-4 space-y-3.5">
              {addModelTab === 'existing' ? (
                <>
                  <div>
                    <label
                      htmlFor="add-model-provider"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                    >
                      Target AI Provider
                    </label>
                    <select
                      id="add-model-provider"
                      value={targetProviderId}
                      onChange={(e) => {
                        setTargetProviderId(e.target.value);
                        setDiscoverNotice(null);
                        setDiscoveredList([]);
                      }}
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                    >
                      {orderedProviders.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.type}){!p.enabled ? ' — disabled (will enable)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label
                        htmlFor="add-model-ids"
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300"
                      >
                        New Model ID(s) (comma or newline separated)
                      </label>
                      <button
                        type="button"
                        onClick={() => void handleAutoDetectModels()}
                        disabled={discoveringModels || !targetProviderId}
                        className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 px-2.5 py-1 text-[11px] font-medium text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 disabled:opacity-50 cursor-pointer"
                      >
                        <RefreshCw className={`w-3 h-3 ${discoveringModels ? 'animate-spin' : ''}`} />
                        <span>{discoveringModels ? 'Detecting...' : 'Auto-Detect Models'}</span>
                      </button>
                    </div>

                    {discoverNotice && (
                      <p
                        className={`text-[11px] ${
                          discoverNotice.ok
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {discoverNotice.text}
                      </p>
                    )}

                    {discoveredList.length > 0 && (
                      <div className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/60 p-2.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                            Available on provider ({discoveredList.length}) — click to select:
                          </span>
                          <button
                            type="button"
                            onClick={() => setNewModelsCsv(discoveredList.join(', '))}
                            className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                          >
                            Select All
                          </button>
                        </div>
                        <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                          {discoveredList.map((m) => {
                            const selected = parseModelList(newModelsCsv).includes(m);
                            return (
                              <button
                                key={m}
                                type="button"
                                onClick={() => toggleDetectedIntoCsv(m, newModelsCsv, setNewModelsCsv)}
                                className={`rounded-md border px-2 py-0.5 text-[11px] font-mono cursor-pointer ${
                                  selected
                                    ? 'border-blue-600 bg-blue-600 text-white'
                                    : 'border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-700 dark:text-zinc-300'
                                }`}
                              >
                                {selected ? `✓ ${m}` : `+ ${m}`}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <textarea
                      id="add-model-ids"
                      rows={3}
                      value={newModelsCsv}
                      onChange={(e) => setNewModelsCsv(e.target.value)}
                      placeholder="deepseek-reasoner, gpt-4.1-mini, llama3.3:70b"
                      required
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs font-mono"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                      Choose a Provider Preset
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {PROVIDER_PRESETS.map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => applyPreset(preset)}
                          className="rounded-md border border-slate-200 dark:border-zinc-700 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="quick-prov-name"
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                      >
                        Provider Name
                      </label>
                      <input
                        id="quick-prov-name"
                        type="text"
                        value={newProvName}
                        onChange={(e) => setNewProvName(e.target.value)}
                        placeholder="OpenRouter / DeepSeek / Ollama"
                        required
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="quick-prov-type"
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                      >
                        Protocol
                      </label>
                      <select
                        id="quick-prov-type"
                        value={newProvType}
                        onChange={(e) =>
                          setNewProvType(e.target.value as Exclude<ProviderType, 'gemini-builtin'>)
                        }
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                      >
                        <option value="openai-compatible">OpenAI-Compatible</option>
                        <option value="gemini">Google Gemini API</option>
                        <option value="anthropic">Anthropic Claude</option>
                        <option value="ollama">Ollama Native</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="quick-prov-url"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                    >
                      Base Endpoint URL
                    </label>
                    <input
                      id="quick-prov-url"
                      type="text"
                      value={newProvUrl}
                      onChange={(e) => setNewProvUrl(e.target.value)}
                      placeholder="https://api.openai.com/v1"
                      required
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs font-mono"
                    />
                  </div>

                  {newProvType !== 'ollama' && (
                    <div>
                      <label
                        htmlFor="quick-prov-key"
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                      >
                        API Key (stored server-side only)
                      </label>
                      <input
                        id="quick-prov-key"
                        type="password"
                        value={newProvKey}
                        onChange={(e) => setNewProvKey(e.target.value)}
                        placeholder="Optional for local proxies"
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs font-mono"
                      />
                    </div>
                  )}

                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label
                        htmlFor="quick-prov-models"
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300"
                      >
                        Model IDs (comma or newline separated)
                      </label>
                      <button
                        type="button"
                        onClick={() => void handleAutoDetectModels()}
                        disabled={discoveringModels || !newProvUrl.trim()}
                        className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 px-2.5 py-1 text-[11px] font-medium text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 disabled:opacity-50 cursor-pointer"
                      >
                        <RefreshCw className={`w-3 h-3 ${discoveringModels ? 'animate-spin' : ''}`} />
                        <span>{discoveringModels ? 'Detecting...' : 'Auto-Detect Models'}</span>
                      </button>
                    </div>

                    {discoverNotice && (
                      <p
                        className={`text-[11px] ${
                          discoverNotice.ok
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {discoverNotice.text}
                      </p>
                    )}

                    {discoveredList.length > 0 && (
                      <div className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/60 p-2.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                            Detected from endpoint ({discoveredList.length}) — click to toggle:
                          </span>
                          <button
                            type="button"
                            onClick={() => setNewProvModels(discoveredList.join(', '))}
                            className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                          >
                            Use All Detected
                          </button>
                        </div>
                        <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                          {discoveredList.map((m) => {
                            const selected = parseModelList(newProvModels).includes(m);
                            return (
                              <button
                                key={m}
                                type="button"
                                onClick={() => toggleDetectedIntoCsv(m, newProvModels, setNewProvModels)}
                                className={`rounded-md border px-2 py-0.5 text-[11px] font-mono cursor-pointer ${
                                  selected
                                    ? 'border-blue-600 bg-blue-600 text-white'
                                    : 'border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-700 dark:text-zinc-300'
                                }`}
                              >
                                {selected ? `✓ ${m}` : `+ ${m}`}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <textarea
                      id="quick-prov-models"
                      rows={2}
                      value={newProvModels}
                      onChange={(e) => setNewProvModels(e.target.value)}
                      required
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs font-mono"
                    />
                  </div>
                </>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModelModal(false)}
                  className="rounded-lg border border-slate-200 dark:border-zinc-700 px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={addModelSaving}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  {addModelSaving
                    ? 'Saving...'
                    : addModelTab === 'existing'
                      ? 'Add Model(s)'
                      : 'Save Provider & Models'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create / Edit Model Profile Modal */}
      {showModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="model-profile-modal-title"
        >
          <div className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-zinc-800">
              <h2
                id="model-profile-modal-title"
                className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100"
              >
                {editingId ? `Edit Model Profile: ${editingId}` : 'Create Mapped Model Profile'}
              </h2>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                aria-label="Close modal"
                className="p-1.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {modalError && (
              <div
                role="alert"
                className="mt-4 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2 text-xs text-red-700 dark:text-red-300"
              >
                {modalError}
              </div>
            )}

            <form onSubmit={handleSaveProfile} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="mp-name"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Display Name
                  </label>
                  <input
                    id="mp-name"
                    type="text"
                    value={name}
                    onChange={(e) => {
                      const nextName = e.target.value;
                      setName(nextName);
                      if (!editingId && !slugTouched) {
                        setProfileId(slugifyId(nextName));
                      }
                    }}
                    placeholder="Finance RAG & Python Analyst"
                    required
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor="mp-id"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Model Profile ID (API slug)
                  </label>
                  <input
                    id="mp-id"
                    type="text"
                    value={profileId}
                    disabled={Boolean(editingId)}
                    onChange={(e) => {
                      setSlugTouched(true);
                      setProfileId(e.target.value);
                    }}
                    placeholder="finance-rag-assistant"
                    required
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 disabled:opacity-60 px-3 py-2 text-xs font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="mp-provider"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Base AI Provider
                  </label>
                  <select
                    id="mp-provider"
                    value={providerId}
                    onChange={(e) => {
                      const nextProv = orderedProviders.find((p) => p.id === e.target.value);
                      setProviderId(e.target.value);
                      if (nextProv?.models[0]) setBaseModelId(nextProv.models[0]);
                    }}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                  >
                    {orderedProviders.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.type}){!p.enabled ? ' — disabled' : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="mp-base-model"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Base Model ID (select or type new)
                  </label>
                  <input
                    id="mp-base-model"
                    type="text"
                    list="mp-base-model-options"
                    value={baseModelId}
                    onChange={(e) => setBaseModelId(e.target.value)}
                    placeholder="e.g. gpt-4o-mini or deepseek/deepseek-r1"
                    required
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs font-mono"
                  />
                  <datalist id="mp-base-model-options">
                    {(activeProvider?.models || []).map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </div>
              </div>

              <div>
                <label
                  htmlFor="mp-desc"
                  className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                >
                  Description
                </label>
                <input
                  id="mp-desc"
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Purpose and scope of this mapped model profile"
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                />
              </div>

              <div>
                <label
                  htmlFor="mp-system"
                  className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                >
                  Default System Prompt
                </label>
                <textarea
                  id="mp-system"
                  rows={3}
                  value={systemPrompt}
                  onChange={(e) => setSystemPrompt(e.target.value)}
                  placeholder="Instructions automatically injected whenever this model profile is invoked..."
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 p-3 text-xs"
                />
              </div>

              {/* Knowledge Mapping */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="rounded-lg border border-slate-200 dark:border-zinc-800 p-3 space-y-2">
                  <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                    Mapped Knowledge Collections
                  </p>
                  {collections.length === 0 ? (
                    <p className="text-[11px] text-slate-500">No knowledge collections yet.</p>
                  ) : (
                    <div className="space-y-1.5 max-h-36 overflow-y-auto">
                      {collections.map((col) => (
                        <label
                          key={col.id}
                          className="flex items-start gap-2 text-xs text-slate-700 dark:text-zinc-300 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={knowledgeIds.includes(col.id)}
                            onChange={() => toggleItem(knowledgeIds, col.id, setKnowledgeIds)}
                            className="mt-0.5 rounded border-slate-300 text-blue-600"
                          />
                          <span className="truncate">{col.name}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>

                {/* Tools Mapping */}
                <div className="rounded-lg border border-slate-200 dark:border-zinc-800 p-3 space-y-2">
                  <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                    Mapped Tools (Python, Built-in, Webhook)
                  </p>
                  <div className="space-y-1.5 max-h-36 overflow-y-auto">
                    {tools.map((t) => (
                      <label
                        key={t.id}
                        className="flex items-start gap-2 text-xs text-slate-700 dark:text-zinc-300 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={toolIds.includes(t.id)}
                          onChange={() => toggleItem(toolIds, t.id, setToolIds)}
                          className="mt-0.5 rounded border-slate-300 text-blue-600"
                        />
                        <span className="font-mono text-[11px] truncate">
                          {t.name}
                          <span className="text-slate-400 ml-1">({t.kind})</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              {/* Skills & Default Model Parameters */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="rounded-lg border border-slate-200 dark:border-zinc-800 p-3 space-y-2">
                  <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                    Attached Skills ({skillIds.length})
                  </p>
                  {skills.length === 0 ? (
                    <p className="text-[11px] text-slate-500">No skills available.</p>
                  ) : (
                    <div className="space-y-1.5 max-h-28 overflow-y-auto">
                      {skills
                        .filter((s) => s.enabled)
                        .map((sk) => (
                          <label
                            key={sk.id}
                            className="flex items-start gap-2 text-xs text-slate-700 dark:text-zinc-300 cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={skillIds.includes(sk.id)}
                              onChange={() => toggleItem(skillIds, sk.id, setSkillIds)}
                              className="mt-0.5 rounded border-slate-300 text-blue-600"
                            />
                            <span className="truncate">{sk.name}</span>
                          </label>
                        ))}
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-slate-200 dark:border-zinc-800 p-3 space-y-2">
                  <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                    Default Parameters (Temperature / Reasoning)
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label htmlFor="mp-temp" className="block text-[11px] text-slate-500 mb-0.5">
                        Temp
                      </label>
                      <input
                        id="mp-temp"
                        type="number"
                        step="0.1"
                        min={0}
                        max={2}
                        value={paramTemp}
                        onChange={(e) => setParamTemp(e.target.value)}
                        placeholder="0.7"
                        className="w-full rounded border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2 py-1 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label htmlFor="mp-maxtok" className="block text-[11px] text-slate-500 mb-0.5">
                        Max Tok
                      </label>
                      <input
                        id="mp-maxtok"
                        type="number"
                        min={16}
                        max={128000}
                        value={paramMaxTokens}
                        onChange={(e) => setParamMaxTokens(e.target.value)}
                        placeholder="4096"
                        className="w-full rounded border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2 py-1 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label htmlFor="mp-reason" className="block text-[11px] text-slate-500 mb-0.5">
                        Reason
                      </label>
                      <select
                        id="mp-reason"
                        value={paramReasoning}
                        onChange={(e) =>
                          setParamReasoning(e.target.value as '' | ReasoningEffort)
                        }
                        className="w-full rounded border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-1.5 py-1 text-xs"
                      >
                        <option value="">Default</option>
                        <option value="off">Off</option>
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                      </select>
                    </div>
                  </div>
                </div>
              </div>

              {/* Access Control */}
              <div className="rounded-lg border border-slate-200 dark:border-zinc-800 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                    Model Access Control
                  </span>
                  <div className="flex items-center gap-3 text-xs">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="radio"
                        name="accessControl"
                        checked={accessControl === 'restricted'}
                        onChange={() => setAccessControl('restricted')}
                      />
                      <span>Restricted (Selected Users)</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="radio"
                        name="accessControl"
                        checked={accessControl === 'public'}
                        onChange={() => setAccessControl('public')}
                      />
                      <span>Public (All Users)</span>
                    </label>
                  </div>
                </div>

                {accessControl === 'restricted' && (
                  <div className="space-y-1.5 max-h-32 overflow-y-auto pt-1 border-t border-slate-100 dark:border-zinc-800">
                    {adminUsers.filter((u) => u.role !== 'admin').length === 0 ? (
                      <p className="text-[11px] text-slate-500">
                        Admins always have access. Create non-admin users in Tenants &amp; Keys to
                        assign them here.
                      </p>
                    ) : (
                      adminUsers
                        .filter((u) => u.role !== 'admin')
                        .map((u) => (
                          <label
                            key={u.id}
                            className="flex items-center gap-2 text-xs text-slate-700 dark:text-zinc-300 cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={allowedUserIds.includes(u.id)}
                              onChange={() => toggleItem(allowedUserIds, u.id, setAllowedUserIds)}
                              className="rounded border-slate-300 text-blue-600"
                            />
                            <span>
                              {u.name} <span className="text-slate-400">({u.email})</span>
                            </span>
                          </label>
                        ))
                    )}
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="rounded-lg border border-slate-200 dark:border-zinc-700 px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  {saving ? 'Saving...' : editingId ? 'Save Changes' : 'Create Profile'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
