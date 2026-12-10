import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import { api } from '../services/api';
import type {
  AuditLogRecord,
  AuditLogStats,
  PrometheusSummaryPayload,
} from '../types';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatUptime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export const ObservabilityManager: React.FC = () => {
  const [tab, setTab] = useState<'prometheus' | 'audit'>('prometheus');
  const [metrics, setMetrics] = useState<PrometheusSummaryPayload | null>(null);
  const [metricsFilter, setMetricsFilter] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [logs, setLogs] = useState<AuditLogRecord[]>([]);
  const [totalLogs, setTotalLogs] = useState(0);
  const [stats, setStats] = useState<AuditLogStats | null>(null);
  const [selectedLog, setSelectedLog] = useState<AuditLogRecord | null>(null);

  // Audit filters
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [outcomeFilter, setOutcomeFilter] = useState('all');
  const [severityFilter, setSeverityFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadMetrics = useCallback(async () => {
    try {
      const data = await api.getPrometheusSummary();
      setMetrics(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Prometheus metrics.');
    }
  }, []);

  const loadAuditLogs = useCallback(async () => {
    try {
      const res = await api.listAuditLogs({
        category: categoryFilter,
        outcome: outcomeFilter,
        severity: severityFilter,
        search: searchQuery,
        limit: 120,
      });
      setLogs(res.logs);
      setTotalLogs(res.total);
      setStats(res.stats);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load audit logs.');
    }
  }, [categoryFilter, outcomeFilter, severityFilter, searchQuery]);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    await Promise.all([loadMetrics(), loadAuditLogs()]);
    setLoading(false);
  }, [loadMetrics, loadAuditLogs]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const filteredPrometheusText = useMemo(() => {
    const raw = metrics?.prometheusText || '';
    const q = metricsFilter.trim().toLowerCase();
    if (!q) return raw;
    return raw
      .split('\n')
      .filter((line) => line.toLowerCase().includes(q))
      .join('\n');
  }, [metrics, metricsFilter]);

  const scrapeUrl = `${window.location.origin}/metrics`;
  const scrapeYaml = `scrape_configs:
  - job_name: 'arahint-intelligence'
    scrape_interval: 15s
    metrics_path: /metrics
    static_configs:
      - targets: ['${window.location.host}']`;

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleExport = async (format: 'jsonl' | 'csv') => {
    setExporting(true);
    try {
      const text = await api.exportAuditLogsBlob({
        format,
        category: categoryFilter,
        outcome: outcomeFilter,
        severity: severityFilter,
        search: searchQuery,
      });
      const blob = new Blob([text], {
        type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/x-ndjson;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `arahint-audit-logs-${new Date().toISOString().slice(0, 10)}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Audit export failed.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-white dark:bg-zinc-950">
      <div className="max-w-6xl mx-auto px-6 py-6 space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 dark:border-zinc-800 pb-5">
          <div className="space-y-1">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-950 dark:text-zinc-50">
              Observability &amp; Audit Trail
            </h1>
            <p className="text-sm text-slate-600 dark:text-zinc-400">
              Live Prometheus 0.0.4 metrics exposition for Grafana/SRE monitoring alongside a forensic, SIEM-exportable application audit trail.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-zinc-900 border border-slate-200/80 dark:border-zinc-800">
              <button
                type="button"
                onClick={() => setTab('prometheus')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  tab === 'prometheus'
                    ? 'bg-white dark:bg-zinc-800 text-slate-950 dark:text-zinc-50 shadow-2xs'
                    : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
                }`}
              >
                Prometheus Metrics
              </button>
              <button
                type="button"
                onClick={() => setTab('audit')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  tab === 'audit'
                    ? 'bg-white dark:bg-zinc-800 text-slate-950 dark:text-zinc-50 shadow-2xs'
                    : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
                }`}
              >
                Audit Trail ({stats?.totalEvents ?? totalLogs})
              </button>
            </div>
            <button
              type="button"
              onClick={() => void refreshAll()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 px-3 py-2 text-xs font-medium text-slate-700 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-900 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2"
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

        {/* TAB 1: PROMETHEUS METRICS */}
        {tab === 'prometheus' && metrics && (
          <div className="space-y-6">
            {/* 4-Column Tabular KPI Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-1">
                <p className="text-xs text-slate-500 dark:text-zinc-400">HTTP API Requests</p>
                <p className="font-mono text-2xl font-semibold tabular-nums text-slate-950 dark:text-zinc-50">
                  {metrics.httpTotalRequests.toLocaleString()}
                </p>
                <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                  {metrics.httpInFlight} in-flight · up {formatUptime(metrics.uptimeSeconds)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-1">
                <p className="text-xs text-slate-500 dark:text-zinc-400">LLM Inference &amp; Tokens</p>
                <p className="font-mono text-2xl font-semibold tabular-nums text-slate-950 dark:text-zinc-50">
                  {metrics.llmTotalTokens.toLocaleString()}
                </p>
                <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                  {metrics.llmTotalRequests} reqs · ${metrics.llmEstimatedCostUsd.toFixed(4)} est
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-1">
                <p className="text-xs text-slate-500 dark:text-zinc-400">Data Queries &amp; Workflows</p>
                <p className="font-mono text-2xl font-semibold tabular-nums text-slate-950 dark:text-zinc-50">
                  {(metrics.dataSourceQueries + metrics.workflowExecutions).toLocaleString()}
                </p>
                <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                  {metrics.dataSourceQueries} data queries · {metrics.workflowExecutions} runs
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-1">
                <p className="text-xs text-slate-500 dark:text-zinc-400">Host Process Memory</p>
                <p className="font-mono text-2xl font-semibold tabular-nums text-slate-950 dark:text-zinc-50">
                  {formatBytes(metrics.rssBytes)}
                </p>
                <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                  Heap {formatBytes(metrics.heapUsedBytes)} · {metrics.auditEventsTotal} audit events
                </p>
              </div>
            </div>

            {/* Scrape Configuration Card */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    Scrape Endpoint (OpenMetrics / Prometheus 0.0.4)
                  </h2>
                  <button
                    type="button"
                    onClick={() => void copyText('url', scrapeUrl)}
                    className="inline-flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    {copiedKey === 'url' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedKey === 'url' ? 'Copied' : 'Copy URL'}</span>
                  </button>
                </div>
                <div className="rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 px-3 py-2 font-mono text-xs text-slate-800 dark:text-zinc-200 break-all">
                  GET {scrapeUrl}
                </div>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  Auth mode:{' '}
                  <span className="font-medium text-slate-700 dark:text-zinc-300">
                    {metrics.requiresScrapeToken
                      ? 'Bearer PROMETHEUS_SCRAPE_TOKEN enforced'
                      : 'Open host scrape (set PROMETHEUS_SCRAPE_TOKEN in .env to require Bearer auth)'}
                  </span>
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    prometheus.yml Job Snippet
                  </h2>
                  <button
                    type="button"
                    onClick={() => void copyText('yaml', scrapeYaml)}
                    className="inline-flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    {copiedKey === 'yaml' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedKey === 'yaml' ? 'Copied' : 'Copy YAML'}</span>
                  </button>
                </div>
                <pre className="rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 p-2.5 font-mono text-[11px] text-slate-800 dark:text-zinc-200 overflow-x-auto">
                  {scrapeYaml}
                </pre>
              </div>
            </div>

            {/* Live Prometheus Exposition Stream */}
            <div className="rounded-xl border border-slate-200 dark:border-zinc-800 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/60 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    Live /metrics Exposition Output
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    Generated {new Date(metrics.generatedAt).toLocaleTimeString()} · Covers HTTP histograms, Node runtime, LLM tokens/cost, Guardrails, PII, Workflows, Data Sources, and Audit counters
                  </p>
                </div>
                <div className="relative w-64">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={metricsFilter}
                    onChange={(e) => setMetricsFilter(e.target.value)}
                    placeholder="Filter metric series..."
                    aria-label="Filter Prometheus metric series"
                    className="w-full rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 pl-8 pr-3 py-1.5 text-xs"
                  />
                </div>
              </div>
              <pre className="p-4 font-mono text-[11px] leading-relaxed text-slate-800 dark:text-zinc-200 bg-white dark:bg-zinc-950 overflow-x-auto max-h-[440px]">
                {filteredPrometheusText || '# No matching metric lines'}
              </pre>
            </div>
          </div>
        )}

        {/* TAB 2: COMPREHENSIVE AUDIT TRAIL */}
        {tab === 'audit' && (
          <div className="space-y-5">
            {stats && (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4">
                  <p className="text-xs text-slate-500 dark:text-zinc-400">Total Recorded Events</p>
                  <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-950 dark:text-zinc-50">
                    {stats.totalEvents.toLocaleString()}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4">
                  <p className="text-xs text-slate-500 dark:text-zinc-400">Last 24 Hours</p>
                  <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-950 dark:text-zinc-50">
                    {stats.last24hEvents.toLocaleString()}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4">
                  <p className="text-xs text-slate-500 dark:text-zinc-400">Blocked / Denied</p>
                  <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-amber-600 dark:text-amber-400">
                    {stats.blockedOrDeniedEvents.toLocaleString()}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4">
                  <p className="text-xs text-slate-500 dark:text-zinc-400">Errors / Critical</p>
                  <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-red-600 dark:text-red-400">
                    {stats.errorEvents.toLocaleString()}
                  </p>
                </div>
              </div>
            )}

            {/* Filter & Export Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
                <div className="relative flex-1 min-w-[200px] max-w-sm">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search action, actor, path, request ID..."
                    aria-label="Search audit trail"
                    className="w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 pl-8 pr-3 py-1.5 text-xs"
                  />
                </div>
                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  aria-label="Filter by audit category"
                  className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs"
                >
                  <option value="all">All Categories</option>
                  <option value="auth">Auth</option>
                  <option value="datasource">Data Source</option>
                  <option value="governance">Governance</option>
                  <option value="workflow">Workflow</option>
                  <option value="chat">Chat</option>
                  <option value="admin">Admin</option>
                  <option value="knowledge">Knowledge</option>
                  <option value="tools">Tools</option>
                  <option value="system">System</option>
                </select>
                <select
                  value={outcomeFilter}
                  onChange={(e) => setOutcomeFilter(e.target.value)}
                  aria-label="Filter by audit outcome"
                  className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs"
                >
                  <option value="all">All Outcomes</option>
                  <option value="success">Success</option>
                  <option value="blocked">Blocked</option>
                  <option value="denied">Denied</option>
                  <option value="error">Error</option>
                </select>
                <select
                  value={severityFilter}
                  onChange={(e) => setSeverityFilter(e.target.value)}
                  aria-label="Filter by audit severity"
                  className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs"
                >
                  <option value="all">All Severities</option>
                  <option value="info">Info</option>
                  <option value="warn">Warn</option>
                  <option value="error">Error</option>
                  <option value="critical">Critical</option>
                </select>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void handleExport('jsonl')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-900 whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export JSONL</span>
                </button>
                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void handleExport('csv')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-900 whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
              </div>
            </div>

            {/* High-Density Forensic Table */}
            <div className="rounded-xl border border-slate-200 dark:border-zinc-800 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-slate-50 dark:bg-zinc-900 border-b border-slate-200 dark:border-zinc-800 text-slate-500 dark:text-zinc-400">
                    <tr>
                      <th className="px-4 py-2.5 font-medium whitespace-nowrap">Timestamp</th>
                      <th className="px-4 py-2.5 font-medium whitespace-nowrap">Category · Action</th>
                      <th className="px-4 py-2.5 font-medium whitespace-nowrap">Outcome</th>
                      <th className="px-4 py-2.5 font-medium whitespace-nowrap">Actor</th>
                      <th className="px-4 py-2.5 font-medium">Summary</th>
                      <th className="px-4 py-2.5 font-medium text-right whitespace-nowrap">Duration</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                    {logs.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-slate-500 dark:text-zinc-400">
                          No audit events match the active filters.
                        </td>
                      </tr>
                    ) : (
                      logs.map((entry) => {
                        const isSelected = selectedLog?.id === entry.id;
                        return (
                          <tr
                            key={entry.id}
                            onClick={() => setSelectedLog(isSelected ? null : entry)}
                            className={`cursor-pointer transition-colors ${
                              isSelected
                                ? 'bg-blue-50/70 dark:bg-blue-950/30'
                                : 'hover:bg-slate-50/80 dark:hover:bg-zinc-900/50'
                            }`}
                          >
                            <td className="px-4 py-2.5 font-mono tabular-nums text-[11px] text-slate-500 dark:text-zinc-400 whitespace-nowrap">
                              {new Date(entry.timestamp).toLocaleTimeString()}
                            </td>
                            <td className="px-4 py-2.5 whitespace-nowrap">
                              <span className="font-mono text-[11px] text-slate-500 dark:text-zinc-400 uppercase">
                                {entry.category}
                              </span>
                              <span className="mx-1.5 text-slate-300 dark:text-zinc-700">·</span>
                              <span className="font-mono text-[11px] font-medium text-slate-900 dark:text-zinc-100">
                                {entry.action}
                              </span>
                            </td>
                            <td className="px-4 py-2.5 whitespace-nowrap font-mono text-[11px] uppercase">
                              <span
                                className={
                                  entry.outcome === 'success'
                                    ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                    : entry.outcome === 'blocked' || entry.outcome === 'denied'
                                      ? 'text-amber-700 dark:text-amber-400 font-semibold'
                                      : 'text-red-700 dark:text-red-400 font-semibold'
                                }
                              >
                                {entry.outcome}
                              </span>
                            </td>
                            <td className="px-4 py-2.5 whitespace-nowrap text-slate-700 dark:text-zinc-300">
                              {entry.actorEmail || 'system'}
                            </td>
                            <td className="px-4 py-2.5 text-slate-700 dark:text-zinc-300 max-w-md truncate">
                              {entry.summary}
                            </td>
                            <td className="px-4 py-2.5 font-mono tabular-nums text-right text-[11px] text-slate-500 dark:text-zinc-400 whitespace-nowrap">
                              {entry.durationMs}ms
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Selected Forensic Event Inspector */}
            {selectedLog && (
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/60 p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-[11px] font-medium uppercase tracking-wider text-blue-600 dark:text-blue-400">
                      Forensic Event Inspector
                    </p>
                    <h3 className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-zinc-100">
                      {selectedLog.action}
                    </h3>
                    <p className="text-xs font-mono text-slate-500 dark:text-zinc-400">
                      Event {selectedLog.id} · Request {selectedLog.requestId || 'internal'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedLog(null)}
                    aria-label="Close forensic inspector"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div>
                    <span className="text-slate-500 dark:text-zinc-400 block">Actor</span>
                    <span className="font-mono text-slate-900 dark:text-zinc-100">
                      {selectedLog.actorEmail || 'system'} ({selectedLog.actorRole || 'host'})
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-zinc-400 block">HTTP</span>
                    <span className="font-mono text-slate-900 dark:text-zinc-100">
                      {selectedLog.httpMethod ? `${selectedLog.httpMethod} ${selectedLog.httpPath} (${selectedLog.httpStatus})` : 'Internal Event'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-zinc-400 block">Client IP</span>
                    <span className="font-mono text-slate-900 dark:text-zinc-100">
                      {selectedLog.ipAddress || 'localhost'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-zinc-400 block">Timestamp</span>
                    <span className="font-mono tabular-nums text-slate-900 dark:text-zinc-100">
                      {selectedLog.timestamp}
                    </span>
                  </div>
                </div>

                <pre className="rounded-lg bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 p-3 font-mono text-[11px] text-slate-800 dark:text-zinc-200 overflow-x-auto max-h-60">
                  {JSON.stringify(selectedLog.metadata, null, 2)}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
