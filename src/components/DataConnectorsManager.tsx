import React, { useCallback, useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  CheckCircle2,
  Database,
  Globe,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../services/api';
import type {
  DataSourceKind,
  IntegrationPresetItem,
  PublicDataSourceRecord,
  PublicUser,
  SmartDataQueryResult,
} from '../types';
import { IntegrationCatalogPanel } from './IntegrationCatalogPanel';

interface DataConnectorsManagerProps {
  user: PublicUser;
}

const SAMPLE_QUESTIONS = [
  'ehh berapa revenue saya minggu ini?',
  'Cek metrik Prometheus & total HTTP request server',
  'Ringkasan invoice yang belum lunas atau overdue',
  'Siapa top customer dengan MRR tertinggi?',
  'Cek tiket support yang urgent dan rata-rata SLA',
];

export const DataConnectorsManager: React.FC<DataConnectorsManagerProps> = ({ user }) => {
  const isAdmin = user.role === 'admin';
  const [tab, setTab] = useState<'smart' | 'catalog' | 'sources' | 'console'>('smart');
  const [sources, setSources] = useState<PublicDataSourceRecord[]>([]);
  const [presets, setPresets] = useState<IntegrationPresetItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Smart Intent Query state
  const [question, setQuestion] = useState('ehh berapa revenue saya minggu ini?');
  const [runningSmart, setRunningSmart] = useState(false);
  const [smartResult, setSmartResult] = useState<SmartDataQueryResult | null>(null);

  // Add Source modal/drawer state
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newKind, setNewKind] = useState<DataSourceKind>('postgres');
  const [newDesc, setNewDesc] = useState('');
  const [newTags, setNewTags] = useState('revenue, sales, analytics');
  const [newUri, setNewUri] = useState('');
  const [newAuthHeaderName, setNewAuthHeaderName] = useState('Authorization');
  const [newAuthHeaderValue, setNewAuthHeaderValue] = useState('');
  const [newEndpointsRaw, setNewEndpointsRaw] = useState(
    '/revenue-summary | Weekly & monthly revenue totals\n/orders | Recent completed orders'
  );
  const [creating, setCreating] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);

  // Read-Only SQL & API Console state
  const [consoleSourceId, setConsoleSourceId] = useState('');
  const [consoleSql, setConsoleSql] = useState(
    "SELECT order_date, customer_name, region, net_revenue_idr, status FROM sales_orders WHERE status != 'cancelled' ORDER BY order_date DESC LIMIT 20"
  );
  const [consoleEndpoint, setConsoleEndpoint] = useState('/revenue-summary');
  const [runningConsole, setRunningConsole] = useState(false);
  const [consoleResult, setConsoleResult] = useState<{
    httpStatus: number;
    ok: boolean;
    data: Record<string, unknown>;
  } | null>(null);

  const loadSources = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, catRes] = await Promise.all([
        api.listDataSources(),
        api.listIntegrationCatalog().catch(() => ({ presets: [] as IntegrationPresetItem[] })),
      ]);
      setSources(res.sources);
      setPresets(catRes.presets);
      if (res.sources.length > 0 && !consoleSourceId) {
        setConsoleSourceId(res.sources[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load connected data sources.');
    } finally {
      setLoading(false);
    }
  }, [consoleSourceId]);

  useEffect(() => {
    void loadSources();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleApplyPreset = (preset: IntegrationPresetItem) => {
    setNewName(preset.name);
    setNewKind(preset.kind);
    setNewUri(preset.uriTemplate);
    setNewDesc(preset.defaultDescription);
    setNewTags(preset.defaultTags.join(', '));
    setNewAuthHeaderName(preset.authHeaderName || 'Authorization');
    setNewAuthHeaderValue('');
    if (preset.defaultEndpoints && preset.defaultEndpoints.length > 0) {
      setNewEndpointsRaw(
        preset.defaultEndpoints.map((ep) => `${ep.path} | ${ep.description}`).join('\n')
      );
    }
    setTab('sources');
    setShowAddForm(true);
  };

  const handleRunSmartQuery = async (customQ?: string) => {
    const q = (customQ ?? question).trim();
    if (!q) return;
    if (customQ) setQuestion(customQ);
    setRunningSmart(true);
    setError(null);
    try {
      const res = await api.runSmartDataQuery(q);
      setSmartResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Smart intent query failed.');
    } finally {
      setRunningSmart(false);
    }
  };

  const handleCreateSource = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const endpoints =
        newKind === 'rest_api'
          ? newEndpointsRaw
              .split('\n')
              .map((line) => line.trim())
              .filter(Boolean)
              .map((line) => {
                const [p, ...rest] = line.split('|');
                return { path: (p || '/').trim(), description: rest.join('|').trim() };
              })
          : [];

      const tags = newTags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

      const needsHttpAuth = [
        'rest_api',
        'clickhouse',
        'elasticsearch',
        'graphql',
        'prometheus',
      ].includes(newKind);

      const res = await api.createDataSource({
        name: newName.trim(),
        kind: newKind,
        description: newDesc.trim(),
        tags,
        connectionUri: newUri.trim(),
        authHeaderName: needsHttpAuth ? newAuthHeaderName.trim() : undefined,
        authHeaderValue: needsHttpAuth ? newAuthHeaderValue.trim() : undefined,
        endpoints,
        enabled: true,
      });
      setSources((prev) => [...prev, res.source]);
      setShowAddForm(false);
      setNewName('');
      setNewDesc('');
      setNewUri('');
      setNewAuthHeaderValue('');
      setNotice(`Registered read-only connector "${res.source.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create data connector.');
    } finally {
      setCreating(false);
    }
  };

  const handleTestSource = async (id: string) => {
    setTestingId(id);
    setError(null);
    setNotice(null);
    try {
      const res = await api.testDataSource(id);
      setSources((prev) => prev.map((s) => (s.id === id ? res.source : s)));
      if (res.ok) {
        setNotice(`${res.source.name}: ${res.message}`);
      } else {
        setError(`${res.source.name}: ${res.message}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection test failed.');
    } finally {
      setTestingId(null);
    }
  };

  const handleToggleEnabled = async (src: PublicDataSourceRecord) => {
    try {
      const res = await api.updateDataSource(src.id, { enabled: !src.enabled });
      setSources((prev) => prev.map((s) => (s.id === src.id ? res.source : s)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update source state.');
    }
  };

  const handleDeleteSource = async (src: PublicDataSourceRecord) => {
    try {
      await api.deleteDataSource(src.id);
      setSources((prev) => prev.filter((s) => s.id !== src.id));
      setNotice(`Removed connector "${src.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete data source.');
    }
  };

  const selectedConsoleSource = sources.find((s) => s.id === consoleSourceId) || sources[0] || null;

  const handleRunConsoleQuery = async () => {
    if (!selectedConsoleSource) return;
    setRunningConsole(true);
    setError(null);
    try {
      const kind = selectedConsoleSource.kind;
      let payload: Record<string, unknown> = { sql: consoleSql };
      if (kind === 'rest_api') {
        payload = { endpointPath: consoleEndpoint };
      } else if (kind === 'prometheus') {
        payload = { promql: consoleSql };
      } else if (kind === 'redis') {
        payload = { command: consoleSql };
      } else if (kind === 'graphql' || kind === 'mongodb') {
        payload = { query: consoleSql };
      } else if (kind === 'elasticsearch') {
        payload = { endpointPath: consoleEndpoint || '/_search', query: consoleSql };
      } else if (kind === 's3_datalake') {
        payload = { prefixOrKey: consoleEndpoint };
      }
      const res = await api.runReadOnlySourceQuery(selectedConsoleSource.id, payload);
      setConsoleResult({
        httpStatus: res.httpStatus,
        ok: res.ok,
        data: (res.data || {}) as Record<string, unknown>,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Query execution failed.');
    } finally {
      setRunningConsole(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-white dark:bg-zinc-950">
      <div className="max-w-6xl mx-auto px-6 py-6 space-y-6">
        {/* Header & Primary Segmented Navigation */}
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 dark:border-zinc-800 pb-5">
          <div className="space-y-1">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-950 dark:text-zinc-50">
              Data Connectors &amp; Intent Router
            </h1>
            <p className="text-sm text-slate-600 dark:text-zinc-400">
              Connect PostgreSQL, MySQL, ClickHouse, SQLite, MongoDB, Redis, Elasticsearch, GraphQL, Prometheus, S3 Data Lake, or SaaS REST APIs in strict read-only mode.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-zinc-900 border border-slate-200/80 dark:border-zinc-800">
              <button
                type="button"
                onClick={() => setTab('smart')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  tab === 'smart'
                    ? 'bg-white dark:bg-zinc-800 text-slate-950 dark:text-zinc-50 shadow-2xs'
                    : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
                }`}
              >
                Smart Intent Query
              </button>
              <button
                type="button"
                onClick={() => setTab('catalog')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  tab === 'catalog'
                    ? 'bg-white dark:bg-zinc-800 text-slate-950 dark:text-zinc-50 shadow-2xs'
                    : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
                }`}
              >
                Integration Catalog ({presets.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('sources')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  tab === 'sources'
                    ? 'bg-white dark:bg-zinc-800 text-slate-950 dark:text-zinc-50 shadow-2xs'
                    : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
                }`}
              >
                Connected Sources ({sources.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('console')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  tab === 'console'
                    ? 'bg-white dark:bg-zinc-800 text-slate-950 dark:text-zinc-50 shadow-2xs'
                    : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
                }`}
              >
                Read-Only Console
              </button>
            </div>
            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  setTab('sources');
                  setShowAddForm(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Source</span>
              </button>
            )}
          </div>
        </div>

        {/* Status Banners */}
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-3"
          >
            <span className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </span>
            <button type="button" onClick={() => setError(null)} aria-label="Dismiss error" className="cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        {notice && (
          <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-3">
            <span className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{notice}</span>
            </span>
            <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss notice" className="cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* TAB 1: SMART INTENT QUERY ROUTER */}
        {tab === 'smart' && (
          <div className="space-y-6">
            <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/50 dark:bg-zinc-900/40 p-5 space-y-4">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-zinc-400">
                  <Lock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>
                    All database connections enforce strict Read-Only transactions · Chat LLMs also access these sources automatically
                  </span>
                </div>
                <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                  {sources.filter((s) => s.enabled).length} active sources
                </span>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleRunSmartQuery();
                }}
                className="flex flex-col sm:flex-row gap-2.5"
              >
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={question}
                    onChange={(e) => setQuestion(e.target.value)}
                    placeholder="Ask anything in Indonesian or English, e.g. ehh berapa revenue saya minggu ini?"
                    aria-label="Business data question"
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 pl-10 pr-4 py-2.5 text-sm text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
                  />
                </div>
                <button
                  type="submit"
                  disabled={runningSmart || !question.trim()}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-5 py-2.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Sparkles className="w-4 h-4" />
                  <span>{runningSmart ? 'Analyzing...' : 'Analyze & Query'}</span>
                </button>
              </form>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-slate-500 dark:text-zinc-400">Try:</span>
                {SAMPLE_QUESTIONS.map((sample) => (
                  <button
                    key={sample}
                    type="button"
                    onClick={() => void handleRunSmartQuery(sample)}
                    className="text-left text-xs text-slate-700 dark:text-zinc-300 hover:text-blue-600 dark:hover:text-blue-400 underline underline-offset-4 decoration-slate-300 dark:decoration-zinc-700 hover:decoration-blue-500 transition-colors cursor-pointer"
                  >
                    {sample}
                  </button>
                ))}
              </div>
            </div>

            {smartResult && (
              <div className="space-y-5">
                {/* Synthesized Executive Answer */}
                <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-zinc-400">
                    <span className="font-medium text-slate-900 dark:text-zinc-100">
                      Synthesized Answer
                    </span>
                    <span className="font-mono tabular-nums">
                      Intent: {smartResult.intent.domain} · {smartResult.intent.timeframeLabel} ·{' '}
                      {Math.round(smartResult.intent.confidence * 100)}% confidence · {smartResult.durationMs}ms
                    </span>
                  </div>
                  <div className="prose prose-sm dark:prose-invert max-w-none text-slate-800 dark:text-zinc-200">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{smartResult.answer}</ReactMarkdown>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-zinc-400 pt-2 border-t border-slate-100 dark:border-zinc-800">
                    {smartResult.intent.reasoning} · Routed to{' '}
                    {smartResult.selectedSources.map((s) => `${s.sourceName} (${s.kind.toUpperCase()})`).join(' + ')}
                  </p>
                </div>

                {/* Per-Source Execution Traces */}
                <div className="space-y-4">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    Multi-Source Read-Only Execution Trace ({smartResult.executions.length})
                  </h2>
                  {smartResult.executions.map((exec, idx) => (
                    <div
                      key={`${exec.sourceId}-${idx}`}
                      className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 overflow-hidden"
                    >
                      <div className="px-4 py-3 border-b border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/60 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          {exec.kind === 'rest_api' ? (
                            <Globe className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                          ) : (
                            <Database className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          )}
                          <span className="font-semibold text-slate-900 dark:text-zinc-100">
                            {exec.sourceName}
                          </span>
                          <span className="text-slate-400">·</span>
                          <span className="text-slate-600 dark:text-zinc-400">
                            {exec.kind.toUpperCase()} Read-Only
                          </span>
                        </div>
                        <div className="font-mono tabular-nums text-[11px] text-slate-600 dark:text-zinc-400">
                          {exec.status === 'ok'
                            ? `OK · ${exec.rowCount} rows · ${exec.durationMs}ms`
                            : `ERROR · ${exec.error}`}
                        </div>
                      </div>

                      <div className="p-4 space-y-3">
                        <p className="text-xs text-slate-600 dark:text-zinc-400">{exec.rationale}</p>
                        {exec.sql && (
                          <pre className="rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 p-3 font-mono text-xs text-slate-800 dark:text-zinc-200 overflow-x-auto">
                            {exec.sql}
                          </pre>
                        )}
                        {exec.endpointPath && (
                          <div className="rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 px-3 py-2 font-mono text-xs text-slate-800 dark:text-zinc-200">
                            GET {exec.endpointPath}
                          </div>
                        )}

                        {exec.rows.length > 0 && (
                          <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-zinc-800">
                            <table className="w-full text-left text-xs border-collapse">
                              <thead className="bg-slate-50 dark:bg-zinc-900 border-b border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400">
                                <tr>
                                  {Object.keys(exec.rows[0]).map((col) => (
                                    <th key={col} className="px-3 py-2 font-medium whitespace-nowrap">
                                      {col}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                                {exec.rows.slice(0, 15).map((row, rIdx) => (
                                  <tr key={rIdx} className="hover:bg-slate-50/80 dark:hover:bg-zinc-900/50">
                                    {Object.keys(exec.rows[0]).map((col) => {
                                      const val = row[col];
                                      const isNum = typeof val === 'number';
                                      return (
                                        <td
                                          key={col}
                                          className={`px-3 py-2 whitespace-nowrap text-slate-800 dark:text-zinc-200 ${
                                            isNum ? 'font-mono tabular-nums' : ''
                                          }`}
                                        >
                                          {isNum
                                            ? val.toLocaleString('id-ID')
                                            : typeof val === 'object' && val !== null
                                              ? JSON.stringify(val)
                                              : String(val ?? '')}
                                        </td>
                                      );
                                    })}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: N8N-STYLE INTEGRATION CATALOG */}
        {tab === 'catalog' && (
          <IntegrationCatalogPanel
            presets={presets}
            isAdmin={isAdmin}
            onSelectPreset={handleApplyPreset}
          />
        )}

        {/* TAB 3: CONNECTED SOURCES */}
        {tab === 'sources' && (
          <div className="space-y-5">
            {showAddForm && isAdmin && (
              <form
                onSubmit={(e) => void handleCreateSource(e)}
                className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/60 dark:bg-zinc-900/60 p-5 space-y-4"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                      Connect New Read-Only Data Source
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-zinc-400">
                      Database connectors run exclusively inside Read-Only transactions; REST APIs allow GET only.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAddForm(false)}
                    aria-label="Close form"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div>
                    <label htmlFor="ds-name" className="block font-medium text-slate-700 dark:text-zinc-300 mb-1">
                      Connector Name
                    </label>
                    <input
                      id="ds-name"
                      type="text"
                      required
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="Production Billing Replica"
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label htmlFor="ds-kind" className="block font-medium text-slate-700 dark:text-zinc-300 mb-1">
                      Connector Type (Read-Only Enforced)
                    </label>
                    <select
                      id="ds-kind"
                      value={newKind}
                      onChange={(e) => setNewKind(e.target.value as DataSourceKind)}
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                    >
                      <option value="postgres">PostgreSQL / Supabase / Neon (Read-Only TX)</option>
                      <option value="mysql">MySQL / MariaDB / TiDB (Read-Only TX)</option>
                      <option value="clickhouse">ClickHouse OLAP (HTTP readonly=1)</option>
                      <option value="sqlite">SQLite File (Host Read-Only Handle)</option>
                      <option value="mongodb">MongoDB / Atlas (Read-Only Find/Aggregate)</option>
                      <option value="redis">Redis / Valkey / Upstash (Read-Only Allowlist)</option>
                      <option value="prometheus">Prometheus / VictoriaMetrics (PromQL)</option>
                      <option value="elasticsearch">Elasticsearch / OpenSearch (_search Only)</option>
                      <option value="graphql">GraphQL API (Query-Only, Mutations Blocked)</option>
                      <option value="s3_datalake">AWS S3 / MinIO / R2 Data Lake (Read-Only)</option>
                      <option value="rest_api">External REST / SaaS API (Read-Only GET)</option>
                    </select>
                  </div>

                  <div className="md:col-span-2">
                    <label htmlFor="ds-uri" className="block font-medium text-slate-700 dark:text-zinc-300 mb-1">
                      {newKind === 'rest_api' || newKind === 'graphql' || newKind === 'prometheus' || newKind === 'elasticsearch' || newKind === 'clickhouse'
                        ? 'Endpoint / Base URL (HTTPS)'
                        : newKind === 'sqlite'
                          ? 'SQLite File Path (inside DATA_DIR)'
                          : newKind === 's3_datalake'
                            ? 'S3 Bucket URI (s3://bucket/prefix/)'
                            : 'Read-Only Connection URI'}
                    </label>
                    <input
                      id="ds-uri"
                      type="text"
                      required
                      value={newUri}
                      onChange={(e) => setNewUri(e.target.value)}
                      placeholder={
                        newKind === 'postgres'
                          ? 'postgresql://readonly_user:pass@db.company.internal:5432/analytics'
                          : newKind === 'mysql'
                            ? 'mysql://readonly_user:pass@db.company.internal:3306/erp'
                            : newKind === 'clickhouse'
                              ? 'https://clickhouse.company.internal:8443/?database=analytics'
                              : newKind === 'mongodb'
                                ? 'mongodb://readonly:pass@mongo.company.internal:27017/app'
                                : newKind === 'redis'
                                  ? 'redis://:pass@redis.company.internal:6379/0'
                                  : newKind === 'prometheus'
                                    ? 'internal://arahint-prometheus or https://prometheus.company.internal'
                                    : newKind === 'elasticsearch'
                                      ? 'https://es.company.internal:9200'
                                      : newKind === 'graphql'
                                        ? 'https://api.linear.app/graphql'
                                        : newKind === 's3_datalake'
                                          ? 's3://analytics-exports/reports/'
                                          : newKind === 'sqlite'
                                            ? 'sample_business_analytics.sqlite'
                                            : 'https://api.erp.company.com/v1'
                      }
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 font-mono text-xs"
                    />
                  </div>

                  <div className="md:col-span-2">
                    <label htmlFor="ds-desc" className="block font-medium text-slate-700 dark:text-zinc-300 mb-1">
                      Domain Description (helps LLM Intent Router know when to query this source)
                    </label>
                    <input
                      id="ds-desc"
                      type="text"
                      value={newDesc}
                      onChange={(e) => setNewDesc(e.target.value)}
                      placeholder="Contains weekly revenue, invoices, subscription MRR, and customer accounts."
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                    />
                  </div>

                  <div>
                    <label htmlFor="ds-tags" className="block font-medium text-slate-700 dark:text-zinc-300 mb-1">
                      Intent Keywords (comma-separated)
                    </label>
                    <input
                      id="ds-tags"
                      type="text"
                      value={newTags}
                      onChange={(e) => setNewTags(e.target.value)}
                      placeholder="revenue, omzet, orders, invoices"
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                    />
                  </div>

                  {['rest_api', 'clickhouse', 'elasticsearch', 'graphql', 'prometheus'].includes(newKind) && (
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label htmlFor="ds-hdr-name" className="block font-medium text-slate-700 dark:text-zinc-300 mb-1">
                          Auth Header Name
                        </label>
                        <input
                          id="ds-hdr-name"
                          type="text"
                          value={newAuthHeaderName}
                          onChange={(e) => setNewAuthHeaderName(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label htmlFor="ds-hdr-val" className="block font-medium text-slate-700 dark:text-zinc-300 mb-1">
                          Secret Value (stored server-side)
                        </label>
                        <input
                          id="ds-hdr-val"
                          type="password"
                          value={newAuthHeaderValue}
                          onChange={(e) => setNewAuthHeaderValue(e.target.value)}
                          placeholder="Bearer ..."
                          className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 font-mono text-xs"
                        />
                      </div>
                    </div>
                  )}

                  {newKind === 'rest_api' && (
                    <div className="md:col-span-2">
                      <label htmlFor="ds-eps" className="block font-medium text-slate-700 dark:text-zinc-300 mb-1">
                        Read-Only GET Endpoints (`path | description`, one per line)
                      </label>
                      <textarea
                        id="ds-eps"
                        rows={3}
                        value={newEndpointsRaw}
                        onChange={(e) => setNewEndpointsRaw(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 font-mono text-xs"
                      />
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowAddForm(false)}
                    className="rounded-lg border border-slate-200 dark:border-zinc-700 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={creating}
                    className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-4 py-2 text-xs font-medium cursor-pointer"
                  >
                    {creating ? 'Connecting...' : 'Save & Introspect'}
                  </button>
                </div>
              </form>
            )}

            {loading ? (
              <div className="py-10 text-center text-sm text-slate-500">Loading data sources...</div>
            ) : (
              <div className="space-y-4">
                {sources.map((src) => (
                  <div
                    key={src.id}
                    className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-5 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2">
                          {src.kind === 'rest_api' ? (
                            <Globe className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                          ) : (
                            <Database className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          )}
                          <h3 className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100">
                            {src.name}
                          </h3>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-zinc-400">
                          <span className="font-mono uppercase">{src.kind}</span>
                          <span aria-hidden="true">·</span>
                          <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                            Strict Read-Only
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{src.connectionDisplay}</span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={
                              src.lastStatus === 'connected'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : src.lastStatus === 'error'
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-slate-500'
                            }
                          >
                            {src.lastStatus === 'connected'
                              ? 'Connected'
                              : src.lastStatus === 'error'
                                ? 'Error'
                                : 'Untested'}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setConsoleSourceId(src.id);
                            if (src.kind === 'rest_api' && src.endpoints[0]) {
                              setConsoleEndpoint(src.endpoints[0].path);
                            }
                            setTab('console');
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-900 whitespace-nowrap cursor-pointer"
                        >
                          <Terminal className="w-3.5 h-3.5" />
                          <span>Query</span>
                        </button>
                        {isAdmin && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleTestSource(src.id)}
                              disabled={testingId === src.id}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-900 whitespace-nowrap cursor-pointer"
                            >
                              <RefreshCw className={`w-3.5 h-3.5 ${testingId === src.id ? 'animate-spin' : ''}`} />
                              <span>Introspect</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleEnabled(src)}
                              className="rounded-lg border border-slate-200 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-900 whitespace-nowrap cursor-pointer"
                            >
                              {src.enabled ? 'Disable' : 'Enable'}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteSource(src)}
                              aria-label={`Delete ${src.name}`}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {src.description && (
                      <p className="text-xs text-slate-600 dark:text-zinc-400">{src.description}</p>
                    )}

                    {/* Discovered Schema Tables or REST Endpoints */}
                    {src.tables.length > 0 && (
                      <div className="pt-2 border-t border-slate-100 dark:border-zinc-800/80 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                        {src.tables.map((t) => (
                          <div
                            key={t.name}
                            className="rounded-lg bg-slate-50 dark:bg-zinc-900/70 border border-slate-200/70 dark:border-zinc-800 px-3 py-2"
                          >
                            <div className="flex items-center justify-between gap-2 font-mono text-[11px] font-semibold text-slate-900 dark:text-zinc-100">
                              <span>{t.name}</span>
                              {t.rowCountEstimate !== undefined && (
                                <span className="text-slate-500 font-normal tabular-nums">
                                  {t.rowCountEstimate.toLocaleString()} rows
                                </span>
                              )}
                            </div>
                            <p className="mt-1 font-mono text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                              {t.columns.join(', ')}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}

                    {src.endpoints.length > 0 && (
                      <div className="pt-2 border-t border-slate-100 dark:border-zinc-800/80 space-y-1.5 text-xs">
                        {src.endpoints.map((ep) => (
                          <div key={ep.path} className="flex items-baseline gap-2 text-xs">
                            <span className="font-mono text-[11px] font-medium text-blue-600 dark:text-blue-400">
                              GET {ep.path}
                            </span>
                            <span className="text-slate-400">—</span>
                            <span className="text-slate-600 dark:text-zinc-400">{ep.description}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB 3: READ-ONLY SQL & API CONSOLE */}
        {tab === 'console' && (
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/50 dark:bg-zinc-900/50 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <label htmlFor="console-source" className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                    Target Source
                  </label>
                  <select
                    id="console-source"
                    value={selectedConsoleSource?.id || ''}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setConsoleSourceId(nextId);
                      setConsoleResult(null);
                      const found = sources.find((s) => s.id === nextId);
                      if (!found) return;
                      if (found.kind === 'rest_api' && found.endpoints[0]) {
                        setConsoleEndpoint(found.endpoints[0].path);
                      } else if (found.kind === 'prometheus') {
                        setConsoleSql('arahint_http_requests_total');
                      } else if (found.kind === 'redis') {
                        setConsoleSql('DBSIZE');
                      } else if (found.kind === 'mongodb') {
                        setConsoleSql('{"collection":"orders","operation":"find","filter":{},"limit":20}');
                      } else if (found.kind === 'graphql') {
                        setConsoleSql('query { __schema { queryType { name } } }');
                      } else if (found.kind === 'elasticsearch') {
                        setConsoleEndpoint('/_cat/indices?format=json');
                        setConsoleSql('');
                      } else if (found.kind === 's3_datalake') {
                        setConsoleEndpoint('');
                      } else {
                        setConsoleSql(
                          "SELECT order_date, customer_name, region, net_revenue_idr, status FROM sales_orders WHERE status != 'cancelled' ORDER BY order_date DESC LIMIT 20"
                        );
                      }
                    }}
                    className="rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-1.5 text-xs font-medium"
                  >
                    {sources.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.kind.toUpperCase()} · Read-Only)
                      </option>
                    ))}
                  </select>
                </div>

                <span className="text-xs text-slate-500 dark:text-zinc-400">
                  All write/mutation operations are automatically blocked &amp; recorded in Audit Trail
                </span>
              </div>

              {selectedConsoleSource?.kind === 'rest_api' || selectedConsoleSource?.kind === 's3_datalake' ? (
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={consoleEndpoint}
                    onChange={(e) => setConsoleEndpoint(e.target.value)}
                    placeholder={
                      selectedConsoleSource.kind === 's3_datalake'
                        ? 'Prefix or object key (e.g. reports/weekly.json)'
                        : '/revenue-summary'
                    }
                    aria-label="Read-only endpoint or object key"
                    className="flex-1 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => void handleRunConsoleQuery()}
                    disabled={runningConsole}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 text-xs font-medium whitespace-nowrap cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>
                      {runningConsole
                        ? 'Running...'
                        : selectedConsoleSource.kind === 's3_datalake'
                          ? 'Read S3 Object'
                          : 'Run GET Request'}
                    </span>
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {selectedConsoleSource?.kind === 'elasticsearch' && (
                    <input
                      type="text"
                      value={consoleEndpoint}
                      onChange={(e) => setConsoleEndpoint(e.target.value)}
                      placeholder="/_search or /_cat/indices?format=json"
                      aria-label="Elasticsearch read-only path"
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 font-mono text-xs"
                    />
                  )}
                  <textarea
                    rows={4}
                    value={consoleSql}
                    onChange={(e) => setConsoleSql(e.target.value)}
                    aria-label="Read-only query editor"
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 p-3 font-mono text-xs text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-3 text-xs">
                      {selectedConsoleSource?.kind === 'prometheus' ? (
                        <>
                          <button
                            type="button"
                            onClick={() => setConsoleSql('arahint_http_requests_total')}
                            className="text-slate-600 dark:text-zinc-400 hover:text-blue-600 underline underline-offset-4 cursor-pointer"
                          >
                            HTTP Requests
                          </button>
                          <button
                            type="button"
                            onClick={() => setConsoleSql('arahint_datasource_queries_total')}
                            className="text-slate-600 dark:text-zinc-400 hover:text-blue-600 underline underline-offset-4 cursor-pointer"
                          >
                            Data Queries
                          </button>
                          <button
                            type="button"
                            onClick={() => setConsoleSql('arahint_process_uptime_seconds')}
                            className="text-slate-600 dark:text-zinc-400 hover:text-blue-600 underline underline-offset-4 cursor-pointer"
                          >
                            Host Uptime
                          </button>
                        </>
                      ) : selectedConsoleSource?.kind === 'redis' ? (
                        <>
                          <button
                            type="button"
                            onClick={() => setConsoleSql('SCAN 0 COUNT 20')}
                            className="text-slate-600 dark:text-zinc-400 hover:text-blue-600 underline underline-offset-4 cursor-pointer"
                          >
                            Load SCAN Keys
                          </button>
                          <button
                            type="button"
                            onClick={() => setConsoleSql('FLUSHALL')}
                            className="text-red-600 dark:text-red-400 hover:underline underline-offset-4 cursor-pointer"
                          >
                            Test Block (FLUSHALL)
                          </button>
                        </>
                      ) : selectedConsoleSource?.kind === 'graphql' ? (
                        <button
                          type="button"
                          onClick={() => setConsoleSql('mutation { deleteOrder(id: "1") { ok } }')}
                          className="text-red-600 dark:text-red-400 hover:underline underline-offset-4 cursor-pointer"
                        >
                          Test Block (mutation)
                        </button>
                      ) : selectedConsoleSource?.kind === 'mongodb' ? (
                        <button
                          type="button"
                          onClick={() => setConsoleSql('{"collection":"orders","operation":"deleteMany"}')}
                          className="text-red-600 dark:text-red-400 hover:underline underline-offset-4 cursor-pointer"
                        >
                          Test Block (deleteMany)
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              setConsoleSql(
                                "SELECT region, COUNT(*) AS orders, SUM(net_revenue_idr) AS net_revenue_idr FROM sales_orders WHERE status != 'cancelled' AND date(order_date) >= date('now', '-6 days') GROUP BY region ORDER BY net_revenue_idr DESC"
                              )
                            }
                            className="text-slate-600 dark:text-zinc-400 hover:text-blue-600 underline underline-offset-4 cursor-pointer"
                          >
                            Load Weekly Revenue SQL
                          </button>
                          <button
                            type="button"
                            onClick={() => setConsoleSql('DELETE FROM sales_orders')}
                            className="text-red-600 dark:text-red-400 hover:underline underline-offset-4 cursor-pointer"
                          >
                            Test Read-Only Block (DELETE)
                          </button>
                        </>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRunConsoleQuery()}
                      disabled={runningConsole}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 text-xs font-medium whitespace-nowrap cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>
                        {runningConsole
                          ? 'Running...'
                          : selectedConsoleSource?.kind === 'prometheus'
                            ? 'Run PromQL'
                            : 'Run Read-Only Query'}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {consoleResult && (
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-4 space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span
                    className={`font-semibold ${
                      consoleResult.ok
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {consoleResult.data.status === 'blocked_write'
                      ? 'Blocked by Read-Only SQL Guardrail (HTTP 403)'
                      : consoleResult.ok
                        ? `Query Succeeded (${String(consoleResult.data.rowCount ?? 1)} rows · ${String(consoleResult.data.durationMs ?? 0)}ms)`
                        : `Query Failed (HTTP ${consoleResult.httpStatus})`}
                  </span>
                </div>
                {typeof consoleResult.data.error === 'string' && (
                  <p className="text-xs text-red-700 dark:text-red-300">
                    {consoleResult.data.error}
                  </p>
                )}
                {consoleResult.ok && (
                  <pre className="rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 p-3 font-mono text-[11px] text-slate-800 dark:text-zinc-200 overflow-x-auto max-h-80">
                    {JSON.stringify(
                      consoleResult.data.rows ?? consoleResult.data.data ?? consoleResult.data,
                      null,
                      2
                    )}
                  </pre>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
