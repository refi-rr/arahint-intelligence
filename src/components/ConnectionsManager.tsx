import React, { useState } from 'react';
import { Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { api } from '../services/api';
import type { ProviderType, PublicProvider } from '../types';

interface ConnectionsManagerProps {
  providers: PublicProvider[];
  onRefreshProviders: () => Promise<void>;
}

export interface ProviderPreset {
  label: string;
  type: Exclude<ProviderType, 'gemini-builtin'>;
  baseUrl: string;
  models: string;
  requiresKey: boolean;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    label: 'OpenAI',
    type: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    models: 'gpt-4o-mini, gpt-4o, gpt-4.1, o3-mini',
    requiresKey: true,
  },
  {
    label: 'Anthropic Claude',
    type: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    models: 'claude-sonnet-4-20250514, claude-3-7-sonnet-latest, claude-3-5-haiku-latest',
    requiresKey: true,
  },
  {
    label: 'Google Gemini API',
    type: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    models: 'gemini-2.5-flash, gemini-2.5-pro, gemini-3.1-flash-lite',
    requiresKey: true,
  },
  {
    label: 'OpenRouter',
    type: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: 'openai/gpt-4o-mini, anthropic/claude-3.7-sonnet, deepseek/deepseek-r1',
    requiresKey: true,
  },
  {
    label: 'DeepSeek',
    type: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    models: 'deepseek-chat, deepseek-reasoner',
    requiresKey: true,
  },
  {
    label: 'Groq',
    type: 'openai-compatible',
    baseUrl: 'https://api.groq.com/openai/v1',
    models: 'llama-3.3-70b-versatile, llama-3.1-8b-instant',
    requiresKey: true,
  },
  {
    label: 'xAI Grok',
    type: 'openai-compatible',
    baseUrl: 'https://api.x.ai/v1',
    models: 'grok-3, grok-3-mini',
    requiresKey: true,
  },
  {
    label: 'Mistral AI',
    type: 'openai-compatible',
    baseUrl: 'https://api.mistral.ai/v1',
    models: 'mistral-large-latest, codestral-latest',
    requiresKey: true,
  },
  {
    label: 'Together AI',
    type: 'openai-compatible',
    baseUrl: 'https://api.together.xyz/v1',
    models: 'meta-llama/Llama-3.3-70B-Instruct-Turbo, Qwen/Qwen2.5-72B-Instruct-Turbo',
    requiresKey: true,
  },
  {
    label: 'Ollama Local',
    type: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    models: 'llama3.2, qwen2.5-coder:7b, deepseek-r1:8b',
    requiresKey: false,
  },
  {
    label: 'LM Studio',
    type: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:1234/v1',
    models: 'local-model',
    requiresKey: false,
  },
  {
    label: 'vLLM / LiteLLM',
    type: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:8000/v1',
    models: 'meta-llama/Llama-3.1-8B-Instruct',
    requiresKey: false,
  },
];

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

export const ConnectionsManager: React.FC<ConnectionsManagerProps> = ({
  providers,
  onRefreshProviders,
}) => {
  const [showModal, setShowModal] = useState(false);
  const [editingProvider, setEditingProvider] = useState<PublicProvider | null>(null);
  const [name, setName] = useState('');
  const [type, setType] = useState<Exclude<ProviderType, 'gemini-builtin'>>('openai-compatible');
  const [baseUrl, setBaseUrl] = useState('https://api.openai.com/v1');
  const [apiKey, setApiKey] = useState('');
  const [modelsCsv, setModelsCsv] = useState('gpt-4o-mini, gpt-4o');
  const [quickModelInput, setQuickModelInput] = useState('');
  const [saving, setSaving] = useState(false);

  const [testingId, setTestingId] = useState<string | null>(null);
  const [testMessages, setTestMessages] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [pageError, setPageError] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [discoverStatus, setDiscoverStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [detectedModels, setDetectedModels] = useState<string[]>([]);

  const openAddModal = () => {
    setEditingProvider(null);
    setName('');
    setType('openai-compatible');
    setBaseUrl('https://api.openai.com/v1');
    setApiKey('');
    setModelsCsv('gpt-4o-mini, gpt-4o');
    setQuickModelInput('');
    setModalError(null);
    setDiscoverStatus(null);
    setDetectedModels([]);
    setShowModal(true);
  };

  const openEditModal = (provider: PublicProvider) => {
    setEditingProvider(provider);
    setName(provider.name);
    setType(provider.type === 'gemini-builtin' ? 'gemini' : provider.type);
    setBaseUrl(provider.baseUrl);
    setApiKey('');
    setModelsCsv(provider.models.join(', '));
    setQuickModelInput('');
    setModalError(null);
    setDiscoverStatus(null);
    setDetectedModels([]);
    setShowModal(true);
  };

  const applyPreset = (preset: ProviderPreset) => {
    setName(preset.label);
    setType(preset.type);
    setBaseUrl(preset.baseUrl);
    setModelsCsv(preset.models);
    setModalError(null);
    setDiscoverStatus(null);
    setDetectedModels([]);
  };

  const handleDiscoverInModal = async () => {
    setDiscovering(true);
    setDiscoverStatus(null);
    setModalError(null);
    try {
      const res = await api.discoverModels({
        type: editingProvider ? editingProvider.type : type,
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim(),
        providerId: editingProvider?.id,
      });
      setDiscoverStatus({ ok: res.ok, text: res.message });
      if (res.ok && res.models.length > 0) {
        setDetectedModels(res.models);
        // When creating a new provider or replacing default preset models, auto-populate detected models
        const currentList = parseModelList(modelsCsv);
        const isDefaultPreset =
          !editingProvider &&
          (currentList.length === 0 ||
            currentList.join(', ') === 'gpt-4o-mini, gpt-4o' ||
            PROVIDER_PRESETS.some((p) => p.models === modelsCsv));
        if (isDefaultPreset) {
          setModelsCsv(res.models.slice(0, 30).join(', '));
        }
      }
    } catch (err) {
      setDiscoverStatus({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to detect models from endpoint.',
      });
    } finally {
      setDiscovering(false);
    }
  };

  const handleToggleDetectedModel = (modelId: string) => {
    const current = parseModelList(modelsCsv);
    if (current.includes(modelId)) {
      setModelsCsv(current.filter((m) => m !== modelId).join(', '));
    } else {
      setModelsCsv([...current, modelId].join(', '));
    }
  };

  const handleAppendQuickModel = () => {
    const next = parseModelList(`${modelsCsv}, ${quickModelInput}`);
    setModelsCsv(next.join(', '));
    setQuickModelInput('');
  };

  const handleRemoveModelChip = (modelId: string) => {
    const remaining = parseModelList(modelsCsv).filter((m) => m !== modelId);
    setModelsCsv(remaining.join(', '));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    const models = parseModelList(modelsCsv);
    if (models.length === 0) {
      setModalError('Specify at least one model ID (comma or newline separated).');
      return;
    }

    setSaving(true);
    try {
      if (editingProvider) {
        if (editingProvider.type === 'gemini-builtin') {
          await api.updateProvider(editingProvider.id, { models });
        } else {
          await api.updateProvider(editingProvider.id, {
            name: name.trim(),
            baseUrl: baseUrl.trim(),
            apiKey: apiKey.trim() || undefined,
            models,
          });
        }
      } else {
        await api.createProvider({
          name: name.trim(),
          type,
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim() || undefined,
          models,
          enabled: true,
        });
      }
      await onRefreshProviders();
      setShowModal(false);
      setEditingProvider(null);
      setApiKey('');
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to save provider connection.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (provider: PublicProvider) => {
    setPageError(null);
    try {
      await api.updateProvider(provider.id, { enabled: !provider.enabled });
      await onRefreshProviders();
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Unable to update connection.');
    }
  };

  const handleTest = async (providerId: string) => {
    setTestingId(providerId);
    try {
      const res = await api.testProvider(providerId);
      setTestMessages((prev) => ({
        ...prev,
        [providerId]: { ok: res.ok, text: res.message },
      }));
      if (res.ok) await onRefreshProviders();
    } catch (err) {
      setTestMessages((prev) => ({
        ...prev,
        [providerId]: {
          ok: false,
          text: err instanceof Error ? err.message : 'Connection test failed.',
        },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (providerId: string) => {
    setPageError(null);
    try {
      await api.deleteProvider(providerId);
      await onRefreshProviders();
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Unable to delete connection.');
    }
  };

  const parsedModelPreview = parseModelList(modelsCsv);
  const isEditingBuiltIn = editingProvider?.type === 'gemini-builtin';

  return (
    <div className="flex-1 overflow-y-auto bg-white dark:bg-zinc-950 p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-zinc-800">
          <div>
            <h1 className="font-display text-xl font-bold text-slate-900 dark:text-zinc-100">
              AI Service Connections
            </h1>
            <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
              Connect your preferred AI services — including OpenAI, Claude, Gemini, DeepSeek, Groq, or private local models running on your own machine.
            </p>
          </div>
          <button
            type="button"
            onClick={openAddModal}
            className="flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-2 text-xs font-medium cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add AI Backend</span>
          </button>
        </div>

        {pageError && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-xs text-red-700 dark:text-red-300"
          >
            {pageError}
          </div>
        )}

        <div className="divide-y divide-slate-200/80 dark:divide-zinc-800 rounded-xl border border-slate-200 dark:border-zinc-800 overflow-hidden">
          {providers.map((provider) => {
            const notice = testMessages[provider.id];
            return (
              <div
                key={provider.id}
                className="p-5 bg-white dark:bg-zinc-950 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                      {provider.name}
                    </h2>
                    <span className="text-xs text-slate-500 dark:text-zinc-400">
                      · {provider.type} · {provider.enabled ? 'Enabled' : 'Disabled'}
                      {provider.type !== 'ollama' && (
                        <> · {provider.hasApiKey ? 'Key set' : 'No key'}</>
                      )}
                    </span>
                  </div>
                  <p className="text-xs font-mono text-slate-600 dark:text-zinc-400 truncate">
                    {provider.type === 'gemini-builtin'
                      ? 'Managed via host server @google/genai SDK (server environment)'
                      : provider.baseUrl}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    Models ({provider.models.length}):{' '}
                    <span className="font-mono text-slate-700 dark:text-zinc-300">
                      {provider.models.join(', ')}
                    </span>
                  </p>
                  {notice && (
                    <p
                      className={`text-xs pt-1 ${
                        notice.ok
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-red-600 dark:text-red-400'
                      }`}
                    >
                      {notice.text}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => openEditModal(provider)}
                    aria-label={`Edit ${provider.name}`}
                    className="flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-900 cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    <span>Edit Models</span>
                  </button>
                  <button
                    type="button"
                    disabled={testingId === provider.id}
                    onClick={() => void handleTest(provider.id)}
                    className="flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-900 cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${testingId === provider.id ? 'animate-spin' : ''}`}
                    />
                    <span>{provider.type === 'gemini-builtin' ? 'Verify' : 'Sync Models'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleToggle(provider)}
                    className="rounded-lg border border-slate-200 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-900 cursor-pointer"
                  >
                    {provider.enabled ? 'Disable' : 'Enable'}
                  </button>
                  {!provider.isSystem && (
                    <button
                      type="button"
                      onClick={() => void handleDelete(provider.id)}
                      aria-label={`Delete ${provider.name}`}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Add / Edit External AI Provider Modal */}
      {showModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-provider-title"
        >
          <div className="w-full max-w-xl rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2
                id="add-provider-title"
                className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100"
              >
                {editingProvider
                  ? `Edit Provider & Models: ${editingProvider.name}`
                  : 'Connect External AI Backend'}
              </h2>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                aria-label="Close backend modal"
                className="p-1.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {!editingProvider && (
              <div className="mt-3 space-y-1.5">
                <p className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                  Quick Provider Presets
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
            )}

            {modalError && (
              <div
                role="alert"
                className="mt-4 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2 text-xs text-red-700 dark:text-red-300"
              >
                {modalError}
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
              {!isEditingBuiltIn && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="prov-name"
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                      >
                        Connection Name
                      </label>
                      <input
                        id="prov-name"
                        type="text"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="OpenRouter / DeepSeek / Ollama"
                        required
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="prov-type"
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                      >
                        Protocol Compatibility
                      </label>
                      <select
                        id="prov-type"
                        value={type}
                        disabled={Boolean(editingProvider)}
                        onChange={(e) => {
                          const nextType = e.target.value as Exclude<
                            ProviderType,
                            'gemini-builtin'
                          >;
                          setType(nextType);
                          if (nextType === 'gemini' && !baseUrl) {
                            setBaseUrl('https://generativelanguage.googleapis.com');
                          } else if (nextType === 'anthropic' && !baseUrl) {
                            setBaseUrl('https://api.anthropic.com');
                          } else if (nextType === 'ollama' && !baseUrl) {
                            setBaseUrl('http://127.0.0.1:11434');
                          }
                        }}
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 disabled:opacity-60 px-3 py-2 text-xs"
                      >
                        <option value="openai-compatible">
                          OpenAI-Compatible (OpenAI / OpenRouter / DeepSeek / Groq / vLLM)
                        </option>
                        <option value="gemini">Google Gemini API (Custom API Key)</option>
                        <option value="anthropic">Anthropic Messages API (Claude)</option>
                        <option value="ollama">Ollama Native (/api/chat)</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="prov-url"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                    >
                      Base Endpoint URL
                    </label>
                    <input
                      id="prov-url"
                      type="text"
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      placeholder={
                        type === 'gemini'
                          ? 'https://generativelanguage.googleapis.com'
                          : type === 'ollama'
                            ? 'http://127.0.0.1:11434'
                            : type === 'anthropic'
                              ? 'https://api.anthropic.com'
                              : 'https://api.openai.com/v1'
                      }
                      required
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs font-mono"
                    />
                  </div>

                  {type !== 'ollama' && (
                    <div>
                      <label
                        htmlFor="prov-secret"
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                      >
                        {editingProvider
                          ? 'Update API Key (leave blank to keep existing key)'
                          : 'Upstream API Key / Bearer Token (optional for local proxies)'}
                      </label>
                      <input
                        id="prov-secret"
                        type="password"
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        placeholder={
                          editingProvider?.hasApiKey
                            ? '•••••••••••••••• (stored server-side)'
                            : 'Stored server-side only, never returned to browser'
                        }
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs font-mono"
                      />
                    </div>
                  )}
                </>
              )}

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="prov-models"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300"
                  >
                    Model IDs (comma or newline separated)
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleDiscoverInModal()}
                    disabled={discovering || (!isEditingBuiltIn && !baseUrl.trim())}
                    className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 px-2.5 py-1 text-[11px] font-medium text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className={`w-3 h-3 ${discovering ? 'animate-spin' : ''}`} />
                    <span>{discovering ? 'Detecting...' : 'Auto-Detect Models'}</span>
                  </button>
                </div>

                {discoverStatus && (
                  <p
                    className={`text-[11px] ${
                      discoverStatus.ok
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {discoverStatus.text}
                  </p>
                )}

                {detectedModels.length > 0 && (
                  <div className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/60 p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                        Detected from endpoint ({detectedModels.length}) — click to toggle:
                      </span>
                      <button
                        type="button"
                        onClick={() => setModelsCsv(detectedModels.join(', '))}
                        className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                      >
                        Use All Detected
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                      {detectedModels.map((m) => {
                        const selected = parsedModelPreview.includes(m);
                        return (
                          <button
                            key={m}
                            type="button"
                            onClick={() => handleToggleDetectedModel(m)}
                            className={`rounded-md border px-2 py-0.5 text-[11px] font-mono cursor-pointer transition-colors ${
                              selected
                                ? 'border-blue-600 bg-blue-600 text-white'
                                : 'border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800'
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
                  id="prov-models"
                  rows={3}
                  value={modelsCsv}
                  onChange={(e) => setModelsCsv(e.target.value)}
                  placeholder="gpt-4o-mini, deepseek-chat, claude-sonnet-4-20250514"
                  required
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs font-mono"
                />

                <div className="flex gap-2">
                  <input
                    id="prov-quick-model"
                    type="text"
                    value={quickModelInput}
                    onChange={(e) => setQuickModelInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && quickModelInput.trim()) {
                        e.preventDefault();
                        handleAppendQuickModel();
                      }
                    }}
                    placeholder="Add single model ID (e.g. openai/gpt-4.1-mini)"
                    className="flex-1 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-1.5 text-xs font-mono"
                  />
                  <button
                    type="button"
                    onClick={handleAppendQuickModel}
                    disabled={!quickModelInput.trim()}
                    className="rounded-lg border border-slate-200 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
                  >
                    + Add Model
                  </button>
                </div>

                {parsedModelPreview.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {parsedModelPreview.map((m) => (
                      <span
                        key={m}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800/80 px-2 py-0.5 text-[11px] font-mono text-slate-700 dark:text-zinc-200"
                      >
                        <span>{m}</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveModelChip(m)}
                          aria-label={`Remove model ${m}`}
                          className="text-slate-400 hover:text-red-500 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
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
                  {saving
                    ? 'Saving...'
                    : editingProvider
                      ? 'Save Changes'
                      : 'Save Connection'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
