import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  EyeOff,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { api } from '../services/api';
import type {
  AccessibleModelEntry,
  GuardrailRule,
  KillSwitchState,
  PiiRule,
  PublicProvider,
  PublicUser,
  Tenant,
  TokenLimitRule,
  UsageSummaryResponse,
} from '../types';

interface GovernanceManagerProps {
  user: PublicUser;
  providers: PublicProvider[];
  accessibleModels: AccessibleModelEntry[];
  onKillSwitchChanged: (next: KillSwitchState) => void;
}

export const GovernanceManager: React.FC<GovernanceManagerProps> = ({
  user,
  providers,
  accessibleModels,
  onKillSwitchChanged,
}) => {
  const isAdmin = user.role === 'admin';
  const [activeTab, setActiveTab] = useState<'usage' | 'policies' | 'killswitch'>('usage');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [usage, setUsage] = useState<UsageSummaryResponse | null>(null);
  const [limits, setLimits] = useState<TokenLimitRule[]>([]);
  const [guardrails, setGuardrails] = useState<GuardrailRule[]>([]);
  const [piiRules, setPiiRules] = useState<PiiRule[]>([]);
  const [killSwitch, setKillSwitch] = useState<KillSwitchState | null>(null);
  const [adminUsers, setAdminUsers] = useState<PublicUser[]>([]);
  const [tenants, setTenants] = useState<Tenant[]>([]);

  // New Token Limit form
  const [limitScopeType, setLimitScopeType] = useState<'global' | 'tenant' | 'user'>('global');
  const [limitScopeId, setLimitScopeId] = useState('global');
  const [dailyLimit, setDailyLimit] = useState('100000');
  const [monthlyLimit, setMonthlyLimit] = useState('2000000');
  const [maxReqLimit, setMaxReqLimit] = useState('16000');
  const [savingLimit, setSavingLimit] = useState(false);

  // New Custom Guardrail form
  const [grName, setGrName] = useState('');
  const [grType, setGrType] = useState<'keyword' | 'regex'>('keyword');
  const [grPattern, setGrPattern] = useState('');
  const [grDirection, setGrDirection] = useState<'input' | 'output' | 'both'>('both');
  const [grAction, setGrAction] = useState<'block' | 'redact' | 'warn'>('block');
  const [grMessage, setGrMessage] = useState('');
  const [savingGr, setSavingGr] = useState(false);

  // New Custom PII Masking form
  const [piiName, setPiiName] = useState('');
  const [piiType, setPiiType] = useState<'custom_regex' | 'custom_keyword'>('custom_regex');
  const [piiPattern, setPiiPattern] = useState('');
  const [piiReplacement, setPiiReplacement] = useState('[CUSTOM_REDACTED]');
  const [piiDirection, setPiiDirection] = useState<'input' | 'output' | 'both'>('both');
  const [savingPii, setSavingPii] = useState(false);

  // Live Policy Tester
  const [testDirection, setTestDirection] = useState<'input' | 'output'>('input');
  const [testText, setTestText] = useState(
    'Contact budi@company.co.id or +6281234567890 with NIK 3201012345678901.'
  );
  const [testRunning, setTestRunning] = useState(false);
  const [testOutput, setTestOutput] = useState<{
    finalText: string;
    pii: { redactionCount: number; matches: Array<{ ruleName: string; count: number }> };
    guardrails: {
      allowed: boolean;
      blockMessage: string | null;
      hits: Array<{ ruleName: string; action: string; matchedSnippet: string }>;
    };
  } | null>(null);

  // Kill Switch Draft
  const [ksReason, setKsReason] = useState('');
  const [savingKs, setSavingKs] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [usageRes, limitsRes, statusRes] = await Promise.all([
        api.getGovernanceUsage(),
        api.listTokenLimits(),
        api.getGovernanceStatus(),
      ]);
      setUsage(usageRes);
      setLimits(limitsRes.limits);
      setKillSwitch(statusRes.killSwitch);
      setKsReason(statusRes.killSwitch.reason || '');

      if (isAdmin) {
        const [grRes, piiRes, usersRes, tenantsRes] = await Promise.all([
          api.listGuardrails(),
          api.listPiiRules(),
          api.listAdminUsers(),
          api.listTenants(),
        ]);
        setGuardrails(grRes.guardrails);
        setPiiRules(piiRes.piiRules);
        setAdminUsers(usersRes.users);
        setTenants(tenantsRes.tenants);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load governance telemetry.');
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveLimit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const scopeId =
      limitScopeType === 'global'
        ? 'global'
        : limitScopeId ||
          (limitScopeType === 'tenant' ? tenants[0]?.id : adminUsers[0]?.id) ||
          '';
    if (!scopeId) {
      setError('Select a target tenant or user for the token limit.');
      return;
    }

    setSavingLimit(true);
    try {
      await api.upsertTokenLimit({
        scopeType: limitScopeType,
        scopeId,
        dailyTokenLimit: dailyLimit.trim() ? Number(dailyLimit) : null,
        monthlyTokenLimit: monthlyLimit.trim() ? Number(monthlyLimit) : null,
        maxTokensPerRequest: maxReqLimit.trim() ? Number(maxReqLimit) : null,
        enabled: true,
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save token limit.');
    } finally {
      setSavingLimit(false);
    }
  };

  const handleDeleteLimit = async (id: string) => {
    setError(null);
    try {
      await api.deleteTokenLimit(id);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove token limit.');
    }
  };

  const handleCreateGuardrail = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSavingGr(true);
    try {
      await api.createGuardrail({
        name: grName.trim(),
        ruleType: grType,
        pattern: grPattern.trim(),
        direction: grDirection,
        action: grAction,
        blockMessage: grMessage.trim() || undefined,
      });
      setGrName('');
      setGrPattern('');
      setGrMessage('');
      const { guardrails: next } = await api.listGuardrails();
      setGuardrails(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create guardrail.');
    } finally {
      setSavingGr(false);
    }
  };

  const handleCreatePii = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSavingPii(true);
    try {
      await api.createPiiRule({
        name: piiName.trim(),
        ruleType: piiType,
        pattern: piiPattern.trim(),
        replacement: piiReplacement.trim() || '[REDACTED]',
        direction: piiDirection,
      });
      setPiiName('');
      setPiiPattern('');
      const { piiRules: next } = await api.listPiiRules();
      setPiiRules(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create PII masking rule.');
    } finally {
      setSavingPii(false);
    }
  };

  const handleRunPolicyTest = async () => {
    setError(null);
    setTestRunning(true);
    try {
      const res = await api.testGovernancePolicy({
        text: testText,
        direction: testDirection,
      });
      setTestOutput(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Policy test failed.');
    } finally {
      setTestRunning(false);
    }
  };

  const patchKillSwitch = async (patch: Partial<KillSwitchState>) => {
    setError(null);
    setSavingKs(true);
    try {
      const { killSwitch: updated } = await api.updateKillSwitch(patch);
      setKillSwitch(updated);
      setKsReason(updated.reason || '');
      onKillSwitchChanged(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update kill switch.');
    } finally {
      setSavingKs(false);
    }
  };

  const toggleBlockedProvider = (providerId: string) => {
    if (!killSwitch) return;
    const next = killSwitch.blockedProviderIds.includes(providerId)
      ? killSwitch.blockedProviderIds.filter((id) => id !== providerId)
      : [...killSwitch.blockedProviderIds, providerId];
    void patchKillSwitch({ blockedProviderIds: next });
  };

  const toggleBlockedModel = (modelId: string) => {
    if (!killSwitch) return;
    const next = killSwitch.blockedModelIds.includes(modelId)
      ? killSwitch.blockedModelIds.filter((id) => id !== modelId)
      : [...killSwitch.blockedModelIds, modelId];
    void patchKillSwitch({ blockedModelIds: next });
  };

  return (
    <div className="flex-1 overflow-y-auto bg-white dark:bg-zinc-950 p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-zinc-800">
          <div>
            <h1 className="font-display text-xl font-bold text-slate-900 dark:text-zinc-100">
              AI Governance &amp; Safety Control Plane
            </h1>
            <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
              Monitor token consumption, enforce daily/monthly token limits, configure Guardrails &amp;
              PII / Custom Masking, and control the emergency AI Kill Switch.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-900 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-zinc-800">
          <button
            type="button"
            onClick={() => setActiveTab('usage')}
            className={`flex items-center gap-2 px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
              activeTab === 'usage'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                : 'border-transparent text-slate-500 hover:text-slate-900 dark:text-zinc-400'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Token Usage &amp; Limits</span>
          </button>
          {isAdmin && (
            <>
              <button
                type="button"
                onClick={() => setActiveTab('policies')}
                className={`flex items-center gap-2 px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
                  activeTab === 'policies'
                    ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                    : 'border-transparent text-slate-500 hover:text-slate-900 dark:text-zinc-400'
                }`}
              >
                <EyeOff className="w-3.5 h-3.5" />
                <span>Guardrails &amp; PII Masking</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('killswitch')}
                className={`flex items-center gap-2 px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
                  activeTab === 'killswitch'
                    ? 'border-red-600 text-red-600 dark:text-red-400'
                    : 'border-transparent text-slate-500 hover:text-slate-900 dark:text-zinc-400'
                }`}
              >
                <AlertOctagon className="w-3.5 h-3.5" />
                <span>
                  Kill Switch{killSwitch?.globalEnabled ? ' (ACTIVE)' : ''}
                </span>
              </button>
            </>
          )}
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-xs text-red-700 dark:text-red-300"
          >
            {error}
          </div>
        )}

        {/* TAB 1: TOKEN USAGE & LIMITS */}
        {activeTab === 'usage' && usage && (
          <div className="space-y-6">
            {/* 4-column KPI strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 bg-white dark:bg-zinc-900/50">
                <p className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                  Total Tokens ({usage.totals.requests} reqs)
                </p>
                <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-zinc-100">
                  {usage.totals.totalTokens.toLocaleString()}
                </p>
                <p className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-zinc-400">
                  In: {usage.totals.promptTokens.toLocaleString()} · Out:{' '}
                  {usage.totals.completionTokens.toLocaleString()}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 bg-white dark:bg-zinc-900/50">
                <p className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                  Today / This Month
                </p>
                <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-zinc-100">
                  {usage.totals.todayTokens.toLocaleString()}
                </p>
                <p className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-zinc-400">
                  Month: {usage.totals.monthTokens.toLocaleString()} tokens
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 bg-white dark:bg-zinc-900/50">
                <p className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                  Estimated Spend (USD)
                </p>
                <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-zinc-100">
                  ${usage.totals.estimatedCostUsd.toFixed(4)}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-zinc-400">
                  Calculated from real &amp; model rates
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 bg-white dark:bg-zinc-900/50">
                <p className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                  Policy Blocks / PII Masked
                </p>
                <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-zinc-100">
                  {usage.totals.blockedCount} / {usage.totals.piiRedactions}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-zinc-400">
                  Guardrail blocks &amp; redacted items
                </p>
              </div>
            </div>

            {/* Token Limit Configuration */}
            <section className="rounded-xl border border-slate-200 dark:border-zinc-800 p-5 space-y-4 bg-white dark:bg-zinc-900/50">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  Token Usage Quotas &amp; Limits ({limits.length})
                </h2>
                <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                  Enforced server-side before every completion request (HTTP 429 when exceeded).
                </p>
              </div>

              {isAdmin && (
                <form
                  onSubmit={handleSaveLimit}
                  className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 items-end pt-1"
                >
                  <div>
                    <label htmlFor="lim-scope" className="block text-[11px] font-medium mb-1">
                      Scope
                    </label>
                    <select
                      id="lim-scope"
                      value={limitScopeType}
                      onChange={(e) => {
                        const next = e.target.value as 'global' | 'tenant' | 'user';
                        setLimitScopeType(next);
                        setLimitScopeId(
                          next === 'global'
                            ? 'global'
                            : next === 'tenant'
                              ? tenants[0]?.id || ''
                              : adminUsers[0]?.id || ''
                        );
                      }}
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs"
                    >
                      <option value="global">Global</option>
                      <option value="tenant">Tenant</option>
                      <option value="user">User</option>
                    </select>
                  </div>

                  <div>
                    <label htmlFor="lim-target" className="block text-[11px] font-medium mb-1">
                      Target
                    </label>
                    {limitScopeType === 'global' ? (
                      <input
                        id="lim-target"
                        type="text"
                        value="All Workspace"
                        disabled
                        className="w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 px-2.5 py-1.5 text-xs opacity-70"
                      />
                    ) : limitScopeType === 'tenant' ? (
                      <select
                        id="lim-target"
                        value={limitScopeId}
                        onChange={(e) => setLimitScopeId(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs"
                      >
                        {tenants.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <select
                        id="lim-target"
                        value={limitScopeId}
                        onChange={(e) => setLimitScopeId(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs"
                      >
                        {adminUsers.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name} ({u.email})
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  <div>
                    <label htmlFor="lim-daily" className="block text-[11px] font-medium mb-1">
                      Daily Tokens
                    </label>
                    <input
                      id="lim-daily"
                      type="number"
                      min={100}
                      value={dailyLimit}
                      onChange={(e) => setDailyLimit(e.target.value)}
                      placeholder="100000"
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>

                  <div>
                    <label htmlFor="lim-monthly" className="block text-[11px] font-medium mb-1">
                      Monthly Tokens
                    </label>
                    <input
                      id="lim-monthly"
                      type="number"
                      min={100}
                      value={monthlyLimit}
                      onChange={(e) => setMonthlyLimit(e.target.value)}
                      placeholder="2000000"
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>

                  <div>
                    <label htmlFor="lim-req" className="block text-[11px] font-medium mb-1">
                      Max / Request
                    </label>
                    <input
                      id="lim-req"
                      type="number"
                      min={64}
                      value={maxReqLimit}
                      onChange={(e) => setMaxReqLimit(e.target.value)}
                      placeholder="16000"
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={savingLimit}
                    className="flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-3 py-1.5 text-xs font-medium cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Save Limit</span>
                  </button>
                </form>
              )}

              {limits.length > 0 && (
                <div className="overflow-x-auto border border-slate-200 dark:border-zinc-800 rounded-lg">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-slate-500">
                        <th className="py-2 px-3 font-medium">Scope</th>
                        <th className="py-2 px-3 font-medium">Target</th>
                        <th className="py-2 px-3 font-medium text-right">Daily Cap</th>
                        <th className="py-2 px-3 font-medium text-right">Monthly Cap</th>
                        <th className="py-2 px-3 font-medium text-right">Per-Req Cap</th>
                        {isAdmin && <th className="py-2 px-3 font-medium text-right">Action</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/80 dark:divide-zinc-800">
                      {limits.map((lim) => (
                        <tr key={lim.id}>
                          <td className="py-2 px-3 font-mono uppercase text-[11px]">
                            {lim.scopeType}
                          </td>
                          <td className="py-2 px-3 font-medium text-slate-800 dark:text-zinc-200">
                            {lim.scopeName || lim.scopeId}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">
                            {lim.dailyTokenLimit ? lim.dailyTokenLimit.toLocaleString() : '—'}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">
                            {lim.monthlyTokenLimit ? lim.monthlyTokenLimit.toLocaleString() : '—'}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">
                            {lim.maxTokensPerRequest ? lim.maxTokensPerRequest.toLocaleString() : '—'}
                          </td>
                          {isAdmin && (
                            <td className="py-2 px-3 text-right">
                              <button
                                type="button"
                                onClick={() => void handleDeleteLimit(lim.id)}
                                aria-label="Delete limit"
                                className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Per-Model & Per-User Usage Breakdown */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <section className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-3 bg-white dark:bg-zinc-900/50">
                <h2 className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                  Usage by Model
                </h2>
                {usage.byModel.length === 0 ? (
                  <p className="text-xs text-slate-500">No model completions recorded yet.</p>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-zinc-800 text-slate-500">
                        <th className="py-1.5 font-medium">Model</th>
                        <th className="py-1.5 font-medium text-right">Reqs</th>
                        <th className="py-1.5 font-medium text-right">Tokens</th>
                        <th className="py-1.5 font-medium text-right">Est. USD</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                      {usage.byModel.map((m) => (
                        <tr key={m.modelId}>
                          <td className="py-1.5 font-mono text-[11px]">{m.modelId}</td>
                          <td className="py-1.5 text-right font-mono tabular-nums">{m.requests}</td>
                          <td className="py-1.5 text-right font-mono tabular-nums">
                            {m.totalTokens.toLocaleString()}
                          </td>
                          <td className="py-1.5 text-right font-mono tabular-nums">
                            ${m.estimatedCostUsd.toFixed(4)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>

              <section className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-3 bg-white dark:bg-zinc-900/50">
                <h2 className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                  Usage by User
                </h2>
                {usage.byUser.length === 0 ? (
                  <p className="text-xs text-slate-500">No user requests recorded yet.</p>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-zinc-800 text-slate-500">
                        <th className="py-1.5 font-medium">User</th>
                        <th className="py-1.5 font-medium text-right">Today</th>
                        <th className="py-1.5 font-medium text-right">Month</th>
                        <th className="py-1.5 font-medium text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                      {usage.byUser.map((u) => (
                        <tr key={u.userId}>
                          <td className="py-1.5">
                            <span className="font-medium text-slate-800 dark:text-zinc-200">
                              {u.userName}
                            </span>
                          </td>
                          <td className="py-1.5 text-right font-mono tabular-nums">
                            {u.todayTokens.toLocaleString()}
                          </td>
                          <td className="py-1.5 text-right font-mono tabular-nums">
                            {u.monthTokens.toLocaleString()}
                          </td>
                          <td className="py-1.5 text-right font-mono tabular-nums">
                            {u.totalTokens.toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            </div>

            {/* Recent Audit Logs */}
            <section className="rounded-xl border border-slate-200 dark:border-zinc-800 overflow-hidden bg-white dark:bg-zinc-900/50">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-zinc-800">
                <h2 className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                  Recent Request &amp; Governance Audit Log
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-slate-500">
                      <th className="py-2 px-3 font-medium">Time</th>
                      <th className="py-2 px-3 font-medium">User</th>
                      <th className="py-2 px-3 font-medium">Model</th>
                      <th className="py-2 px-3 font-medium text-right">Tokens</th>
                      <th className="py-2 px-3 font-medium text-right">PII Masked</th>
                      <th className="py-2 px-3 font-medium">Status / Policy</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                    {usage.recentLogs.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-slate-500">
                          No requests logged yet. Send a chat message to populate live telemetry.
                        </td>
                      </tr>
                    ) : (
                      usage.recentLogs.slice(0, 25).map((log) => (
                        <tr key={log.id}>
                          <td className="py-2 px-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                            {new Date(log.createdAt).toLocaleTimeString()}
                          </td>
                          <td className="py-2 px-3 truncate max-w-[140px]">
                            {log.userName || log.userId}
                          </td>
                          <td className="py-2 px-3 font-mono text-[11px]">{log.modelId}</td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">
                            {log.totalTokens.toLocaleString()}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">
                            {log.piiMaskedCount}
                          </td>
                          <td className="py-2 px-3 font-mono text-[11px]">
                            <span
                              className={
                                log.status === 'ok'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-red-600 dark:text-red-400'
                              }
                            >
                              {log.status}
                            </span>
                            {log.guardrailAction ? ` · ${log.guardrailAction}` : ''}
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

        {/* TAB 2: GUARDRAILS & PII MASKING */}
        {activeTab === 'policies' && isAdmin && (
          <div className="space-y-6">
            {/* Interactive Live Policy & PII Tester */}
            <section className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/40 dark:bg-blue-950/20 p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    Live Guardrail &amp; PII Masking Tester
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    Test active built-in &amp; custom rules against sample text before it hits an AI
                    provider.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    aria-label="Policy test direction"
                    value={testDirection}
                    onChange={(e) => setTestDirection(e.target.value as 'input' | 'output')}
                    className="rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs"
                  >
                    <option value="input">Input (User Prompt)</option>
                    <option value="output">Output (Model Reply)</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleRunPolicyTest()}
                    disabled={testRunning}
                    className="flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-1.5 text-xs font-medium cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>{testRunning ? 'Testing...' : 'Test Policies'}</span>
                  </button>
                </div>
              </div>

              <textarea
                rows={2}
                value={testText}
                onChange={(e) => setTestText(e.target.value)}
                aria-label="Sample text for guardrail and PII testing"
                className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 p-2.5 text-xs font-mono"
              />

              {testOutput && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-3 space-y-1">
                    <p className="font-semibold text-slate-800 dark:text-zinc-200">
                      Masked Output ({testOutput.pii.redactionCount} PII redacted)
                    </p>
                    <p className="font-mono text-[11px] text-slate-700 dark:text-zinc-300 whitespace-pre-wrap">
                      {testOutput.finalText}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-3 space-y-1">
                    <p className="font-semibold text-slate-800 dark:text-zinc-200">
                      Guardrail Verdict:{' '}
                      <span
                        className={
                          !testOutput.guardrails.allowed
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-emerald-600 dark:text-emerald-400'
                        }
                      >
                        {!testOutput.guardrails.allowed ? 'BLOCKED' : 'ALLOWED'}
                      </span>
                    </p>
                    {!testOutput.guardrails.allowed && testOutput.guardrails.blockMessage && (
                      <p className="text-red-600 dark:text-red-400">
                        {testOutput.guardrails.blockMessage}
                      </p>
                    )}
                    {testOutput.guardrails.hits.length > 0 ? (
                      <ul className="list-disc pl-4 text-[11px] text-slate-600 dark:text-zinc-400">
                        {testOutput.guardrails.hits.map((h, i) => (
                          <li key={i}>
                            {h.ruleName} [{h.action}] matched &quot;{h.matchedSnippet}&quot;
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-[11px] text-slate-500">No guardrail violations matched.</p>
                    )}
                  </div>
                </div>
              )}
            </section>

            {/* Guardrails + Custom Guardrails */}
            <section className="rounded-xl border border-slate-200 dark:border-zinc-800 p-5 space-y-4 bg-white dark:bg-zinc-900/50">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  Guardrails &amp; Custom Guardrail Rules ({guardrails.length})
                </h2>
              </div>

              <div className="divide-y divide-slate-200/80 dark:divide-zinc-800 border border-slate-200 dark:border-zinc-800 rounded-lg">
                {guardrails.map((g) => (
                  <div
                    key={g.id}
                    className="p-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 dark:text-zinc-100">
                        {g.name}{' '}
                        <span className="font-mono text-[11px] text-slate-500">
                          [{g.ruleType} · {g.direction} · {g.action}]
                        </span>
                      </p>
                      {g.pattern && (
                        <p className="font-mono text-[11px] text-slate-500 truncate mt-0.5">
                          pattern: {g.pattern}
                        </p>
                      )}
                      {g.description && (
                        <p className="text-[11px] text-slate-500 mt-0.5">{g.description}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={g.enabled}
                          onChange={() =>
                            void api
                              .updateGuardrail(g.id, { enabled: !g.enabled })
                              .then(() => api.listGuardrails().then((r) => setGuardrails(r.guardrails)))
                          }
                          aria-label={`Enable guardrail ${g.name}`}
                          className="rounded border-slate-300 text-blue-600"
                        />
                        <span>{g.enabled ? 'Active' : 'Off'}</span>
                      </label>
                      {!g.isBuiltin && (
                        <button
                          type="button"
                          onClick={() =>
                            void api
                              .deleteGuardrail(g.id)
                              .then(() => api.listGuardrails().then((r) => setGuardrails(r.guardrails)))
                          }
                          aria-label={`Delete guardrail ${g.name}`}
                          className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {/* Add Custom Guardrail Form */}
              <form
                onSubmit={handleCreateGuardrail}
                className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 pt-2 border-t border-slate-100 dark:border-zinc-800 items-end"
              >
                <div className="sm:col-span-2">
                  <label htmlFor="gr-name" className="block text-[11px] font-medium mb-1">
                    Custom Guardrail Name
                  </label>
                  <input
                    id="gr-name"
                    type="text"
                    value={grName}
                    onChange={(e) => setGrName(e.target.value)}
                    placeholder="Block Confidential Project Names"
                    required
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="gr-type" className="block text-[11px] font-medium mb-1">
                    Match Type
                  </label>
                  <select
                    id="gr-type"
                    value={grType}
                    onChange={(e) => setGrType(e.target.value as 'keyword' | 'regex')}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs"
                  >
                    <option value="keyword">Keywords (comma)</option>
                    <option value="regex">Regex</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="gr-dir" className="block text-[11px] font-medium mb-1">
                    Direction
                  </label>
                  <select
                    id="gr-dir"
                    value={grDirection}
                    onChange={(e) => setGrDirection(e.target.value as 'input' | 'output' | 'both')}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs"
                  >
                    <option value="both">Input &amp; Output</option>
                    <option value="input">Input Only</option>
                    <option value="output">Output Only</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="gr-action" className="block text-[11px] font-medium mb-1">
                    Action
                  </label>
                  <select
                    id="gr-action"
                    value={grAction}
                    onChange={(e) => setGrAction(e.target.value as 'block' | 'redact' | 'warn')}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs"
                  >
                    <option value="block">Block</option>
                    <option value="redact">Redact</option>
                    <option value="warn">Warn Only</option>
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={savingGr}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 text-xs font-medium cursor-pointer"
                >
                  Add Guardrail
                </button>
                <div className="sm:col-span-3">
                  <label htmlFor="gr-pattern" className="block text-[11px] font-medium mb-1">
                    Pattern / Keywords
                  </label>
                  <input
                    id="gr-pattern"
                    type="text"
                    value={grPattern}
                    onChange={(e) => setGrPattern(e.target.value)}
                    placeholder={grType === 'keyword' ? 'project-apollo, secret-launch' : 'PROJ-\\d{4}'}
                    required
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label htmlFor="gr-msg" className="block text-[11px] font-medium mb-1">
                    Custom Block Message (optional)
                  </label>
                  <input
                    id="gr-msg"
                    type="text"
                    value={grMessage}
                    onChange={(e) => setGrMessage(e.target.value)}
                    placeholder="This request violates corporate confidentiality policy."
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs"
                  />
                </div>
              </form>
            </section>

            {/* PII Masking & Custom Masking */}
            <section className="rounded-xl border border-slate-200 dark:border-zinc-800 p-5 space-y-4 bg-white dark:bg-zinc-900/50">
              <div className="flex items-center gap-2">
                <EyeOff className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  PII Masking &amp; Custom Masking Rules ({piiRules.length})
                </h2>
              </div>

              <div className="divide-y divide-slate-200/80 dark:divide-zinc-800 border border-slate-200 dark:border-zinc-800 rounded-lg">
                {piiRules.map((p) => (
                  <div
                    key={p.id}
                    className="p-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 dark:text-zinc-100">
                        {p.name}{' '}
                        <span className="font-mono text-[11px] text-slate-500">
                          [{p.ruleType} → {p.replacement} · {p.direction}]
                        </span>
                      </p>
                      {p.pattern && (
                        <p className="font-mono text-[11px] text-slate-500 truncate mt-0.5">
                          pattern: {p.pattern}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={p.enabled}
                          onChange={() =>
                            void api
                              .updatePiiRule(p.id, { enabled: !p.enabled })
                              .then(() => api.listPiiRules().then((r) => setPiiRules(r.piiRules)))
                          }
                          aria-label={`Enable PII rule ${p.name}`}
                          className="rounded border-slate-300 text-blue-600"
                        />
                        <span>{p.enabled ? 'Masking' : 'Off'}</span>
                      </label>
                      {!p.isBuiltin && (
                        <button
                          type="button"
                          onClick={() =>
                            void api
                              .deletePiiRule(p.id)
                              .then(() => api.listPiiRules().then((r) => setPiiRules(r.piiRules)))
                          }
                          aria-label={`Delete PII rule ${p.name}`}
                          className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {/* Add Custom Masking Form */}
              <form
                onSubmit={handleCreatePii}
                className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 pt-2 border-t border-slate-100 dark:border-zinc-800 items-end"
              >
                <div className="sm:col-span-2">
                  <label htmlFor="pii-name" className="block text-[11px] font-medium mb-1">
                    Custom Masking Name
                  </label>
                  <input
                    id="pii-name"
                    type="text"
                    value={piiName}
                    onChange={(e) => setPiiName(e.target.value)}
                    placeholder="Employee ID / Invoice Code"
                    required
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="pii-type" className="block text-[11px] font-medium mb-1">
                    Type
                  </label>
                  <select
                    id="pii-type"
                    value={piiType}
                    onChange={(e) =>
                      setPiiType(e.target.value as 'custom_regex' | 'custom_keyword')
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs"
                  >
                    <option value="custom_regex">Custom Regex</option>
                    <option value="custom_keyword">Custom Keywords</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="pii-dir" className="block text-[11px] font-medium mb-1">
                    Direction
                  </label>
                  <select
                    id="pii-dir"
                    value={piiDirection}
                    onChange={(e) => setPiiDirection(e.target.value as 'input' | 'output' | 'both')}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs"
                  >
                    <option value="both">Input &amp; Output</option>
                    <option value="input">Input Only</option>
                    <option value="output">Output Only</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="pii-rep" className="block text-[11px] font-medium mb-1">
                    Replacement Tag
                  </label>
                  <input
                    id="pii-rep"
                    type="text"
                    value={piiReplacement}
                    onChange={(e) => setPiiReplacement(e.target.value)}
                    placeholder="[EMP_REDACTED]"
                    required
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <button
                  type="submit"
                  disabled={savingPii}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 text-xs font-medium cursor-pointer"
                >
                  Add Masking
                </button>
                <div className="sm:col-span-6">
                  <label htmlFor="pii-pat" className="block text-[11px] font-medium mb-1">
                    Pattern ({piiType === 'custom_regex' ? 'RegExp' : 'comma-separated terms'})
                  </label>
                  <input
                    id="pii-pat"
                    type="text"
                    value={piiPattern}
                    onChange={(e) => setPiiPattern(e.target.value)}
                    placeholder={
                      piiType === 'custom_regex' ? 'EMP-[0-9]{5}' : 'ProjectTitan, InternalSecret'
                    }
                    required
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
              </form>
            </section>
          </div>
        )}

        {/* TAB 3: KILL SWITCH */}
        {activeTab === 'killswitch' && isAdmin && killSwitch && (
          <div className="space-y-6">
            <section
              className={`rounded-xl border p-6 space-y-4 ${
                killSwitch.globalEnabled
                  ? 'border-red-400 dark:border-red-800 bg-red-50/70 dark:bg-red-950/30'
                  : 'border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <AlertOctagon
                      className={`w-5 h-5 ${
                        killSwitch.globalEnabled ? 'text-red-600' : 'text-slate-500'
                      }`}
                    />
                    <h2 className="font-display text-base font-bold text-slate-900 dark:text-zinc-100">
                      Global AI Kill Switch
                    </h2>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-zinc-400 max-w-2xl">
                    Immediately halts all chat completions and OpenWebUI API gateway calls with HTTP
                    503 across every user, tenant, and provider until resumed.
                  </p>
                </div>

                <button
                  type="button"
                  disabled={savingKs}
                  onClick={() =>
                    void patchKillSwitch({
                      globalEnabled: !killSwitch.globalEnabled,
                      reason: ksReason,
                    })
                  }
                  className={`rounded-lg px-4 py-2.5 text-xs font-semibold cursor-pointer transition-colors ${
                    killSwitch.globalEnabled
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                      : 'bg-red-600 hover:bg-red-700 text-white'
                  }`}
                >
                  {killSwitch.globalEnabled ? 'Resume AI Traffic' : 'Activate Global Kill Switch'}
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 border-t border-slate-200/80 dark:border-zinc-800">
                <div className="md:col-span-2">
                  <label htmlFor="ks-reason" className="block text-xs font-medium mb-1">
                    Maintenance / Incident Message (returned in HTTP 503 &amp; top banner)
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="ks-reason"
                      type="text"
                      value={ksReason}
                      onChange={(e) => setKsReason(e.target.value)}
                      placeholder="Emergency pause: reviewing provider incident."
                      className="flex-1 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => void patchKillSwitch({ reason: ksReason })}
                      disabled={savingKs}
                      className="rounded-lg border border-slate-300 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:hover:bg-zinc-800 cursor-pointer"
                    >
                      Save Message
                    </button>
                  </div>
                </div>
                <div className="flex items-end pb-1">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={killSwitch.allowAdminBypass}
                      onChange={(e) =>
                        void patchKillSwitch({ allowAdminBypass: e.target.checked })
                      }
                      className="rounded border-slate-300 text-blue-600"
                    />
                    <span>Allow Admin Bypass during Kill Switch</span>
                  </label>
                </div>
              </div>
            </section>

            {/* Granular Provider & Model Kill Switches */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <section className="rounded-xl border border-slate-200 dark:border-zinc-800 p-5 space-y-3 bg-white dark:bg-zinc-900/50">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  Per-Provider Kill Switch ({killSwitch.blockedProviderIds.length} paused)
                </h3>
                <div className="space-y-2 max-h-60 overflow-y-auto">
                  {providers.map((p) => {
                    const blocked = killSwitch.blockedProviderIds.includes(p.id);
                    return (
                      <label
                        key={p.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/80 dark:border-zinc-800 px-3 py-2 text-xs cursor-pointer"
                      >
                        <span className="truncate">
                          <span className="font-medium text-slate-900 dark:text-zinc-100">
                            {p.name}
                          </span>{' '}
                          <span className="font-mono text-[11px] text-slate-500">({p.type})</span>
                        </span>
                        <span className="flex items-center gap-1.5 shrink-0">
                          <input
                            type="checkbox"
                            checked={blocked}
                            onChange={() => toggleBlockedProvider(p.id)}
                            className="rounded border-slate-300 text-red-600"
                          />
                          <span className={blocked ? 'text-red-600 font-medium' : 'text-slate-500'}>
                            {blocked ? 'Paused' : 'Live'}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </section>

              <section className="rounded-xl border border-slate-200 dark:border-zinc-800 p-5 space-y-3 bg-white dark:bg-zinc-900/50">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  Per-Model Kill Switch ({killSwitch.blockedModelIds.length} paused)
                </h3>
                <div className="space-y-2 max-h-60 overflow-y-auto">
                  {Array.from(new Map(accessibleModels.map((m) => [m.id, m])).values()).map((m) => {
                    const blocked = killSwitch.blockedModelIds.includes(m.id);
                    return (
                      <label
                        key={m.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/80 dark:border-zinc-800 px-3 py-2 text-xs cursor-pointer"
                      >
                        <span className="font-mono text-[11px] truncate text-slate-900 dark:text-zinc-100">
                          {m.id}
                        </span>
                        <span className="flex items-center gap-1.5 shrink-0">
                          <input
                            type="checkbox"
                            checked={blocked}
                            onChange={() => toggleBlockedModel(m.id)}
                            className="rounded border-slate-300 text-red-600"
                          />
                          <span className={blocked ? 'text-red-600 font-medium' : 'text-slate-500'}>
                            {blocked ? 'Paused' : 'Live'}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </section>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
