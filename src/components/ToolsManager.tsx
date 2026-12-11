import React, { useRef, useState } from 'react';
import { Code2, Pencil, Play, Plus, Trash2, Upload, Webhook, X } from 'lucide-react';
import { api } from '../services/api';
import { ToolVisualEmbed } from './ToolVisualEmbed';
import { extractToolVisualOutputs, summarizeToolResultForJson } from '../utils/toolRichOutput';
import type { PublicUser, ToolCallTrace, ToolDefinition, ToolMethodMeta } from '../types';

interface ToolsManagerProps {
  user: PublicUser;
  tools: ToolDefinition[];
  onRefreshTools: () => Promise<void>;
}

const DEFAULT_PYTHON_TEMPLATE = `import math

class Tools:
    def compute_compound_growth(self, principal: float, annual_rate_pct: float, years: int = 5) -> dict:
        """Calculate compound growth and total interest over a period of years."""
        rate = annual_rate_pct / 100.0
        final_amount = principal * math.pow(1.0 + rate, years)
        return {
            "principal": principal,
            "annual_rate_pct": annual_rate_pct,
            "years": years,
            "final_amount": round(final_amount, 2),
            "total_gain": round(final_amount - principal, 2),
        }
`;

const DEFAULT_PARAMS_TEMPLATE = JSON.stringify(
  {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'Input query to send to the webhook',
      },
    },
    required: ['query'],
  },
  null,
  2
);

function buildSampleArgs(
  tool: ToolDefinition | undefined,
  methodOverride?: ToolMethodMeta
): string {
  if (!tool) return '{}';
  const targetName = methodOverride?.name || tool.name;
  const schema = methodOverride?.parameters || tool.parameters;
  const sample: Record<string, unknown> = {};
  for (const [k, prop] of Object.entries(schema?.properties || {})) {
    if (targetName === 'analyze_numeric_series' && k === 'numbers') {
      sample[k] = [12, 18, 25, 31, 44];
    } else if (targetName === 'analyze_numeric_series' && k === 'label') {
      sample[k] = 'latency_ms';
    } else if (targetName === 'calculate_expression' && k === 'expression') {
      sample[k] = '(128 * 4) + sqrt(144)';
    } else if (targetName === 'search_knowledge_base' && k === 'query') {
      sample[k] = 'OpenWebUI Python tools and tenant API';
    } else if (targetName === 'search_knowledge_base' && k === 'topK') {
      sample[k] = 4;
    } else if (targetName === 'get_current_datetime' && k === 'timeZone') {
      sample[k] = 'Asia/Jakarta';
    } else if (targetName === 'format_and_validate_json' && k === 'jsonString') {
      sample[k] = '{"service":"arahint","python_tools":true}';
    } else if (k.toLowerCase() === 'symbol') {
      sample[k] = 'BTCUSDT';
    } else if (k.toLowerCase() === 'timeframe') {
      sample[k] = '4h';
    } else if (prop.type === 'array') {
      sample[k] = [10, 20, 30];
    } else if (prop.type === 'number') {
      sample[k] = 5;
    } else if (prop.type === 'boolean') {
      sample[k] = true;
    } else if (prop.type === 'object') {
      sample[k] = {};
    } else {
      sample[k] = 'sample';
    }
  }
  return JSON.stringify(sample, null, 2);
}

export const ToolsManager: React.FC<ToolsManagerProps> = ({ user, tools, onRefreshTools }) => {
  const isAdmin = user.role === 'admin';
  const [selectedToolId, setSelectedToolId] = useState<string>(tools[0]?.id || '');
  const [selectedMethodName, setSelectedMethodName] = useState<string>(
    () => tools[0]?.availableMethods?.[0]?.name || tools[0]?.pythonEntrypoint || ''
  );
  const [testArgsJson, setTestArgsJson] = useState(() =>
    buildSampleArgs(tools[0], tools[0]?.availableMethods?.[0])
  );
  const [running, setRunning] = useState(false);
  const [lastTrace, setLastTrace] = useState<ToolCallTrace | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Create / Edit Python Tool Modal
  const [showPythonModal, setShowPythonModal] = useState(false);
  const [editingPythonId, setEditingPythonId] = useState<string | null>(null);
  const [pyName, setPyName] = useState('');
  const [pyDescription, setPyDescription] = useState('');
  const [pyCode, setPyCode] = useState(DEFAULT_PYTHON_TEMPLATE);
  const [pyEntrypoint, setPyEntrypoint] = useState('');
  const [pyValvesText, setPyValvesText] = useState('');
  const [pyMethods, setPyMethods] = useState<string[]>([]);
  const [pyInspectInfo, setPyInspectInfo] = useState<{
    entrypoint: string;
    description: string;
    hasValves: boolean;
    paramNames: string[];
  } | null>(null);
  const [inspectingPy, setInspectingPy] = useState(false);
  const [pyModalError, setPyModalError] = useState<string | null>(null);
  const [savingPy, setSavingPy] = useState(false);
  const [importedJsonBundle, setImportedJsonBundle] = useState<
    Array<{ id: string; name: string; content: string; description?: string }>
  >([]);
  const [selectedBundleIndex, setSelectedBundleIndex] = useState(0);
  const pyFileInputRef = useRef<HTMLInputElement>(null);

  // Create Webhook Tool Modal
  const [showWebhookModal, setShowWebhookModal] = useState(false);
  const [webhookModalError, setWebhookModalError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookMethod, setWebhookMethod] = useState<'POST' | 'GET'>('POST');
  const [paramsText, setParamsText] = useState(DEFAULT_PARAMS_TEMPLATE);

  const selectedTool = tools.find((t) => t.id === selectedToolId) || tools[0] || null;
  const selectedToolMethods =
    selectedTool?.kind === 'python' && Array.isArray(selectedTool.availableMethods)
      ? selectedTool.availableMethods
      : [];
  const activeMethod =
    selectedToolMethods.find((m) => m.name === selectedMethodName) || selectedToolMethods[0];

  const handleSelectTool = (tool: ToolDefinition) => {
    const defaultMethod = tool.availableMethods?.[0];
    setSelectedToolId(tool.id);
    setSelectedMethodName(defaultMethod?.name || tool.pythonEntrypoint || '');
    setLastTrace(null);
    setError(null);
    setTestArgsJson(buildSampleArgs(tool, defaultMethod));
  };

  const handleSelectMethod = (methodName: string) => {
    if (!selectedTool) return;
    setSelectedMethodName(methodName);
    setLastTrace(null);
    setError(null);
    const chosen = selectedToolMethods.find((m) => m.name === methodName);
    setTestArgsJson(buildSampleArgs(selectedTool, chosen));
  };

  const handleToggleEnabled = async (tool: ToolDefinition) => {
    if (!isAdmin) return;
    setError(null);
    try {
      await api.updateTool(tool.id, { enabled: !tool.enabled });
      await onRefreshTools();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update tool.');
    }
  };

  const handleDeleteTool = async (toolId: string) => {
    if (!isAdmin) return;
    setError(null);
    try {
      await api.deleteTool(toolId);
      await onRefreshTools();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete tool.');
    }
  };

  const handleRunTool = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTool) return;
    setError(null);
    let parsedArgs: Record<string, unknown>;
    try {
      parsedArgs = JSON.parse(testArgsJson || '{}');
    } catch {
      setError('Arguments must be valid JSON.');
      return;
    }

    setRunning(true);
    try {
      const targetEntrypoint =
        selectedTool.kind === 'python'
          ? activeMethod?.name || selectedMethodName || undefined
          : undefined;
      const { trace } = await api.executeTool(selectedTool.id, parsedArgs, targetEntrypoint);
      setLastTrace(trace);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Execution failed.');
    } finally {
      setRunning(false);
    }
  };

  const runInspectOnCode = async (code: string, overrideEntrypoint?: string, preserveValves = true) => {
    setPyModalError(null);
    setInspectingPy(true);
    try {
      const info = await api.inspectPythonTool({
        pythonCode: code,
        pythonEntrypoint: (overrideEntrypoint ?? '').trim() || undefined,
      });
      setPyMethods(info.availableEntrypoints);
      setPyEntrypoint(info.entrypoint);
      if (info.hasValves && info.defaultValves && Object.keys(info.defaultValves).length > 0) {
        setPyValvesText((prev) => {
          if (preserveValves && prev.trim()) return prev;
          return JSON.stringify(info.defaultValves, null, 2);
        });
      }
      setPyInspectInfo({
        entrypoint: info.entrypoint,
        description: info.description,
        hasValves: info.hasValves,
        paramNames: Object.keys(info.parameters?.properties || {}),
      });
    } catch (err) {
      setPyInspectInfo(null);
      setPyModalError(err instanceof Error ? err.message : 'Failed to parse OpenWebUI script.');
    } finally {
      setInspectingPy(false);
    }
  };

  const openCreatePython = () => {
    setEditingPythonId(null);
    setPyName('');
    setPyDescription('');
    setPyCode(DEFAULT_PYTHON_TEMPLATE);
    setPyEntrypoint('');
    setPyValvesText('');
    setPyMethods([]);
    setPyInspectInfo(null);
    setPyModalError(null);
    setImportedJsonBundle([]);
    setSelectedBundleIndex(0);
    setShowPythonModal(true);
  };

  const openEditPython = (tool: ToolDefinition) => {
    const code = tool.pythonCode || DEFAULT_PYTHON_TEMPLATE;
    setEditingPythonId(tool.id);
    setPyName(tool.name);
    setPyDescription(tool.description);
    setPyCode(code);
    setPyEntrypoint(tool.pythonEntrypoint || '');
    setPyValvesText(
      tool.valves && Object.keys(tool.valves).length > 0
        ? JSON.stringify(tool.valves, null, 2)
        : ''
    );
    setPyMethods(tool.pythonEntrypoint ? [tool.pythonEntrypoint] : []);
    setPyInspectInfo(null);
    setPyModalError(null);
    setImportedJsonBundle([]);
    setSelectedBundleIndex(0);
    setShowPythonModal(true);
    void runInspectOnCode(code, tool.pythonEntrypoint || undefined, true);
  };

  const handleInspectPython = async (overrideEntrypoint?: string) => {
    await runInspectOnCode(pyCode, overrideEntrypoint ?? pyEntrypoint, true);
  };

  const applyImportedJsonEntry = async (
    entry: { id: string; name: string; content: string; description?: string },
    preserveExistingDescription = false
  ) => {
    const candidateId = entry.id.trim().replace(/[^a-zA-Z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
    if (/^[a-zA-Z][a-zA-Z0-9_]{1,48}$/.test(candidateId)) {
      setPyName(candidateId);
    }
    if (entry.description && (!preserveExistingDescription || !pyDescription.trim())) {
      setPyDescription(entry.description.slice(0, 380));
    }
    setPyCode(entry.content);
    await runInspectOnCode(entry.content, undefined, false);
  };

  const handleImportPythonFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPyModalError(null);

    try {
      const raw = await file.text();
      if (file.name.toLowerCase().endsWith('.json')) {
        const parsed = JSON.parse(raw) as unknown;
        const rawEntries = Array.isArray(parsed) ? parsed : [parsed];
        const validEntries = rawEntries
          .filter(
            (item): item is { id?: string; name?: string; content: string; meta?: { description?: string } } =>
              Boolean(item) && typeof item === 'object' && typeof (item as { content?: unknown }).content === 'string'
          )
          .map((obj) => ({
            id: String(obj.id || obj.name || '').trim(),
            name: String(obj.name || obj.id || 'tool').trim(),
            content: obj.content,
            description: obj.meta?.description ? String(obj.meta.description) : undefined,
          }));

        if (validEntries.length === 0) {
          setPyModalError('OpenWebUI JSON export must contain a "content" Python source field.');
          return;
        }

        const currentTarget = pyName.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_');
        let matchedIdx = 0;
        if (currentTarget) {
          const foundIdx = validEntries.findIndex((item) => {
            const normId = item.id.toLowerCase().replace(/[^a-z0-9_]+/g, '_');
            const normName = item.name.toLowerCase().replace(/[^a-z0-9_]+/g, '_');
            return normId === currentTarget || normName === currentTarget;
          });
          if (foundIdx >= 0) matchedIdx = foundIdx;
        }

        setImportedJsonBundle(validEntries.length > 1 ? validEntries : []);
        setSelectedBundleIndex(matchedIdx);
        await applyImportedJsonEntry(validEntries[matchedIdx], true);
        return;
      }

      setImportedJsonBundle([]);
      setSelectedBundleIndex(0);
      setPyCode(raw);
      await runInspectOnCode(raw, undefined, false);
    } catch (err) {
      setPyModalError(err instanceof Error ? err.message : 'Unable to read tool file.');
    }
  };

  const handleSavePythonTool = async (e: React.FormEvent) => {
    e.preventDefault();
    setPyModalError(null);

    let parsedValves: Record<string, unknown> | undefined;
    if (pyValvesText.trim()) {
      try {
        const v = JSON.parse(pyValvesText);
        if (!v || typeof v !== 'object' || Array.isArray(v)) {
          setPyModalError('Valves configuration must be a JSON object (e.g. {"API_KEY": "..."}).');
          return;
        }
        parsedValves = v as Record<string, unknown>;
      } catch {
        setPyModalError('Invalid JSON inside Valves configuration.');
        return;
      }
    }

    setSavingPy(true);
    try {
      let saved: ToolDefinition;
      if (editingPythonId) {
        const res = await api.updateTool(editingPythonId, {
          name: pyName.trim() || undefined,
          description: pyDescription.trim() || undefined,
          pythonCode: pyCode,
          pythonEntrypoint: pyEntrypoint.trim() || undefined,
          valves: parsedValves,
        });
        saved = res.tool;
      } else {
        const res = await api.createPythonTool({
          name: pyName.trim() || undefined,
          description: pyDescription.trim() || undefined,
          pythonCode: pyCode,
          pythonEntrypoint: pyEntrypoint.trim() || undefined,
          valves: parsedValves,
        });
        saved = res.tool;
      }
      await onRefreshTools();
      handleSelectTool(saved);
      setShowPythonModal(false);
    } catch (err) {
      setPyModalError(err instanceof Error ? err.message : 'Failed to save Python tool.');
    } finally {
      setSavingPy(false);
    }
  };

  const handleCreateWebhookTool = async (e: React.FormEvent) => {
    e.preventDefault();
    setWebhookModalError(null);
    let parsedSchema;
    try {
      parsedSchema = JSON.parse(paramsText);
    } catch {
      setWebhookModalError('Parameters schema must be valid JSON.');
      return;
    }
    try {
      const { tool } = await api.createWebhookTool({
        name: name.trim(),
        description: description.trim(),
        webhookUrl: webhookUrl.trim(),
        webhookMethod,
        parameters: parsedSchema,
      });
      await onRefreshTools();
      handleSelectTool(tool);
      setShowWebhookModal(false);
      setName('');
      setDescription('');
      setWebhookUrl('');
      setParamsText(DEFAULT_PARAMS_TEMPLATE);
    } catch (err) {
      setWebhookModalError(err instanceof Error ? err.message : 'Failed to register webhook tool.');
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-white dark:bg-zinc-950 p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-zinc-800">
          <div>
            <h1 className="font-display text-xl font-bold text-slate-900 dark:text-zinc-100">
              Custom Actions &amp; Automation Helpers
            </h1>
            <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
              {tools.filter((t) => t.enabled).length} of {tools.length} actions active · Give AI assistants the ability to run calculations, search data, or trigger external apps.
            </p>
          </div>
          {isAdmin && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={openCreatePython}
                className="flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-2 text-xs font-medium cursor-pointer"
              >
                <Code2 className="w-3.5 h-3.5" />
                <span>New Python Tool</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setWebhookModalError(null);
                  setShowWebhookModal(true);
                }}
                className="flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 hover:bg-slate-50 dark:hover:bg-zinc-900 text-slate-700 dark:text-zinc-200 px-3.5 py-2 text-xs font-medium cursor-pointer"
              >
                <Webhook className="w-3.5 h-3.5" />
                <span>Webhook Tool</span>
              </button>
            </div>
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

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Tools List */}
          <div className="lg:col-span-6 divide-y divide-slate-200/80 dark:divide-zinc-800 rounded-xl border border-slate-200 dark:border-zinc-800 overflow-hidden">
            {tools.map((tool) => {
              const active = selectedTool?.id === tool.id;
              return (
                <div
                  key={tool.id}
                  className={`flex items-start justify-between gap-3 p-4 transition-colors ${
                    active
                      ? 'bg-blue-50/60 dark:bg-blue-950/25'
                      : 'bg-white dark:bg-zinc-950 hover:bg-slate-50 dark:hover:bg-zinc-900/60'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectTool(tool)}
                    className="flex-1 text-left min-w-0 cursor-pointer"
                  >
                    <p className="font-mono text-xs font-semibold text-slate-900 dark:text-zinc-100 truncate">
                      {tool.name}
                    </p>
                    <p className="mt-1 text-xs text-slate-600 dark:text-zinc-400 leading-relaxed">
                      {tool.description}
                    </p>
                    <p className="mt-1.5 text-[11px] text-slate-500 dark:text-zinc-500">
                      {tool.kind === 'python'
                        ? tool.availableMethods && tool.availableMethods.length > 1
                          ? `Python 3 · ${tool.availableMethods.length} methods (${tool.availableMethods
                              .map((m) => m.name)
                              .join(', ')})`
                          : `Python 3 (Tools.${tool.pythonEntrypoint || tool.name})`
                        : tool.kind === 'builtin'
                          ? 'Built-in Host Tool'
                          : `Webhook (${tool.webhookMethod})`}{' '}
                      · {tool.enabled ? 'Enabled' : 'Disabled'}
                    </p>
                  </button>
                  {isAdmin && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-zinc-400 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={tool.enabled}
                          onChange={() => void handleToggleEnabled(tool)}
                          aria-label={`Enable ${tool.name}`}
                          className="rounded border-slate-300 text-blue-600"
                        />
                      </label>
                      {tool.kind === 'python' && (
                        <button
                          type="button"
                          onClick={() => openEditPython(tool)}
                          aria-label={`Edit Python tool ${tool.name}`}
                          className="p-1.5 rounded text-slate-400 hover:text-blue-600 cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {tool.kind !== 'builtin' && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteTool(tool.id)}
                          aria-label={`Delete tool ${tool.name}`}
                          className="p-1.5 rounded text-slate-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Interactive Test Runner */}
          <div className="lg:col-span-6">
            {selectedTool ? (
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/60 dark:bg-zinc-900/60 p-5 space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="font-mono text-sm font-semibold text-slate-900 dark:text-zinc-100">
                      Test Sandbox · {selectedTool.name}
                    </h2>
                    <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                      {selectedTool.kind === 'python'
                        ? 'Executes inside an isolated Python 3 process on the host server with stripped secrets and restricted stdlib.'
                        : 'Execute this tool directly on the Express host server to verify JSON schema parameters and output.'}
                    </p>
                  </div>
                </div>

                {selectedTool.kind === 'python' && selectedTool.pythonCode && (
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <p className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                        Python Source (OpenWebUI class Tools)
                      </p>
                      <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-zinc-500">
                        {selectedTool.pythonCode.split('\n').length} lines · {selectedTool.pythonCode.length.toLocaleString()} chars
                      </span>
                    </div>
                    <pre className="p-3 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-950 text-slate-100 overflow-x-auto max-h-48 text-[11px] font-mono leading-relaxed">
                      {selectedTool.pythonCode}
                    </pre>
                  </div>
                )}

                <form onSubmit={handleRunTool} className="space-y-3">
                  {selectedTool.kind === 'python' && selectedToolMethods.length > 1 && (
                    <div>
                      <label
                        htmlFor="tool-test-method"
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                      >
                        Method in class Tools ({selectedToolMethods.length} methods exposed to AI models)
                      </label>
                      <select
                        id="tool-test-method"
                        value={activeMethod?.name || selectedMethodName}
                        onChange={(e) => handleSelectMethod(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
                      >
                        {selectedToolMethods.map((m) => (
                          <option key={m.name} value={m.name}>
                            {m.name}()
                          </option>
                        ))}
                      </select>
                      {activeMethod?.description && (
                        <p className="mt-1 text-[11px] text-slate-500 dark:text-zinc-400">
                          {activeMethod.description}
                        </p>
                      )}
                    </div>
                  )}
                  <div>
                    <label
                      htmlFor="tool-args-json"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                    >
                      JSON Arguments
                    </label>
                    <textarea
                      id="tool-args-json"
                      rows={5}
                      value={testArgsJson}
                      onChange={(e) => setTestArgsJson(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 p-3 text-xs font-mono text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={running}
                    className="flex items-center gap-2 rounded-lg bg-slate-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90 disabled:opacity-50 px-4 py-2 text-xs font-medium cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>{running ? 'Running...' : 'Execute Tool'}</span>
                  </button>
                </form>

                {lastTrace && (() => {
                  const traceVisuals = extractToolVisualOutputs(lastTrace.result, lastTrace.name);
                  const summarized =
                    traceVisuals.length > 0
                      ? summarizeToolResultForJson(lastTrace.result)
                      : lastTrace.result;
                  return (
                    <div className="pt-3 border-t border-slate-200 dark:border-zinc-800 space-y-2.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-800 dark:text-zinc-200">
                          Execution Result ({lastTrace.status})
                        </span>
                        <span className="font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                          {lastTrace.durationMs}ms
                        </span>
                      </div>
                      {traceVisuals.length > 0 && (
                        <ToolVisualEmbed visuals={traceVisuals} compact />
                      )}
                      <pre className="p-3 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 overflow-x-auto text-xs font-mono text-slate-800 dark:text-zinc-200">
                        {JSON.stringify(summarized, null, 2)}
                      </pre>
                    {lastTrace.status === 'error' && selectedTool.kind === 'python' && isAdmin && (
                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="text-[11px] text-amber-700 dark:text-amber-400">
                          Need to inspect syntax, entrypoint, or re-upload the full script?
                        </span>
                        <button
                          type="button"
                          onClick={() => openEditPython(selectedTool)}
                          className="shrink-0 inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>Edit &amp; Re-validate Script</span>
                        </button>
                      </div>
                    )}
                    </div>
                  );
                })()}
              </div>
            ) : (
              <p className="text-xs text-slate-500">Select a tool to test it.</p>
            )}
          </div>
        </div>
      </div>

      {/* Create / Edit OpenWebUI Python Tool Modal */}
      {showPythonModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="python-tool-modal-title"
        >
          <div className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl my-8">
            <div className="flex items-center justify-between">
              <h2
                id="python-tool-modal-title"
                className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100"
              >
                {editingPythonId ? 'Edit OpenWebUI Python Tool' : 'Author OpenWebUI Python Tool'}
              </h2>
              <button
                type="button"
                onClick={() => setShowPythonModal(false)}
                aria-label="Close modal"
                className="p-1.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
              Paste or upload any OpenWebUI Python <code className="font-mono">class Tools:</code> script
              (supports <code className="font-mono">Valves</code>, <code className="font-mono">pydantic</code>,{' '}
              <code className="font-mono">fastapi.responses</code>, <code className="font-mono">plotly</code>,{' '}
              <code className="font-mono">dnspython</code>, <code className="font-mono">yfinance</code>,{' '}
              <code className="font-mono">async def</code>,{' '}
              <code className="font-mono">requests</code>/<code className="font-mono">httpx</code>/<code className="font-mono">aiohttp</code>/<code className="font-mono">curl_cffi</code>, and{' '}
              <code className="font-mono">__user__</code>/<code className="font-mono">__event_emitter__</code>).
            </p>

            {pyModalError && (
              <div
                role="alert"
                className="mt-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2 text-xs text-red-700 dark:text-red-300"
              >
                {pyModalError}
              </div>
            )}

            <form onSubmit={handleSavePythonTool} className="mt-4 space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="py-tool-name"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Tool Identifier (optional — auto-detected)
                  </label>
                  <input
                    id="py-tool-name"
                    type="text"
                    value={pyName}
                    onChange={(e) => setPyName(e.target.value)}
                    placeholder="compute_compound_growth"
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs font-mono"
                  />
                </div>
                <div>
                  <label
                    htmlFor="py-tool-desc"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Description Override (optional)
                  </label>
                  <input
                    id="py-tool-desc"
                    type="text"
                    value={pyDescription}
                    onChange={(e) => setPyDescription(e.target.value)}
                    placeholder="Auto-extracted from Python docstring"
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                  />
                </div>
              </div>

              {importedJsonBundle.length > 1 && (
                <div>
                  <label
                    htmlFor="py-bundle-tool"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Uploaded OpenWebUI JSON Bundle ({importedJsonBundle.length} tools found)
                  </label>
                  <select
                    id="py-bundle-tool"
                    value={selectedBundleIndex}
                    onChange={(e) => {
                      const idx = Number(e.target.value);
                      const chosen = importedJsonBundle[idx];
                      if (!chosen) return;
                      setSelectedBundleIndex(idx);
                      void applyImportedJsonEntry(chosen, false);
                    }}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs font-mono"
                  >
                    {importedJsonBundle.map((entry, idx) => (
                      <option key={`${entry.id || entry.name}-${idx}`} value={idx}>
                        {entry.id || entry.name} ({entry.content.split('\n').length} lines)
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {pyMethods.length > 1 && (
                <div>
                  <label
                    htmlFor="py-tool-entrypoint"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Default Method Preview ({pyMethods.length} public methods found — all exposed to AI models)
                  </label>
                  <select
                    id="py-tool-entrypoint"
                    value={pyEntrypoint}
                    onChange={(e) => {
                      const next = e.target.value;
                      setPyEntrypoint(next);
                      void handleInspectPython(next);
                    }}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs font-mono"
                  >
                    {pyMethods.map((m) => (
                      <option key={m} value={m}>
                        {m}()
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                  <label
                    htmlFor="py-tool-code"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300"
                  >
                    Python Source Code{' '}
                    <span className="ml-1.5 font-mono text-[11px] font-normal text-slate-400">
                      ({pyCode.split('\n').length} lines · {pyCode.length.toLocaleString()} chars)
                    </span>
                  </label>
                  <div className="flex items-center gap-3">
                    <input
                      ref={pyFileInputRef}
                      type="file"
                      accept=".py,.json"
                      onChange={(e) => void handleImportPythonFile(e)}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => pyFileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                    >
                      <Upload className="w-3 h-3" />
                      <span>Upload .py / .json</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleInspectPython()}
                      disabled={inspectingPy || !pyCode.trim()}
                      className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-50 cursor-pointer"
                    >
                      {inspectingPy ? 'Validating...' : 'Validate & Inspect'}
                    </button>
                  </div>
                </div>
                <textarea
                  id="py-tool-code"
                  rows={12}
                  value={pyCode}
                  onChange={(e) => setPyCode(e.target.value)}
                  required
                  spellCheck={false}
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-slate-950 text-slate-100 p-3.5 text-xs font-mono leading-relaxed focus:outline-none focus:ring-2 focus:ring-blue-600/40"
                />
              </div>

              {(pyInspectInfo?.hasValves || pyValvesText.trim().length > 0) && (
                <div>
                  <label
                    htmlFor="py-tool-valves"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Valves Configuration (JSON — overrides default class Valves values)
                  </label>
                  <textarea
                    id="py-tool-valves"
                    rows={4}
                    value={pyValvesText}
                    onChange={(e) => setPyValvesText(e.target.value)}
                    placeholder='{"API_KEY": "", "DEFAULT_TIMEOUT": 10}'
                    spellCheck={false}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 p-3 text-xs font-mono text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
                  />
                </div>
              )}

              {pyInspectInfo && (
                <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 px-3.5 py-2 text-[11px] text-emerald-800 dark:text-emerald-300 space-y-0.5">
                  <p className="font-medium">
                    Verified OpenWebUI script · Primary:{' '}
                    <code className="font-mono">{pyInspectInfo.entrypoint}()</code>
                    {pyInspectInfo.hasValves ? ' · Valves ready' : ''}
                  </p>
                  {pyMethods.length > 1 && (
                    <p className="text-emerald-700 dark:text-emerald-400">
                      All {pyMethods.length} methods exposed to AI models:{' '}
                      <code className="font-mono">{pyMethods.join(', ')}</code>
                    </p>
                  )}
                  <p className="text-emerald-700 dark:text-emerald-400">
                    Parameters ({pyInspectInfo.entrypoint}):{' '}
                    {pyInspectInfo.paramNames.length > 0
                      ? pyInspectInfo.paramNames.join(', ')
                      : 'none'}
                  </p>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowPythonModal(false)}
                  className="rounded-lg border border-slate-200 dark:border-zinc-700 px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingPy}
                  className="flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{savingPy ? 'Validating...' : 'Save Python Tool'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create Custom Webhook Tool Modal */}
      {showWebhookModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-tool-title"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <h2
                id="create-tool-title"
                className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100"
              >
                Register Custom Webhook Tool
              </h2>
              <button
                type="button"
                onClick={() => setShowWebhookModal(false)}
                aria-label="Close modal"
                className="p-1.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {webhookModalError && (
              <div
                role="alert"
                className="mt-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2 text-xs text-red-700 dark:text-red-300"
              >
                {webhookModalError}
              </div>
            )}

            <form onSubmit={handleCreateWebhookTool} className="mt-4 space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="tool-name"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Function Name
                  </label>
                  <input
                    id="tool-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="lookup_inventory"
                    required
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs font-mono"
                  />
                </div>
                <div>
                  <label
                    htmlFor="tool-method"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    HTTP Method
                  </label>
                  <select
                    id="tool-method"
                    value={webhookMethod}
                    onChange={(e) => setWebhookMethod(e.target.value as 'POST' | 'GET')}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                  >
                    <option value="POST">POST</option>
                    <option value="GET">GET</option>
                  </select>
                </div>
              </div>

              <div>
                <label
                  htmlFor="tool-desc"
                  className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                >
                  Description
                </label>
                <input
                  id="tool-desc"
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Query external REST webhook for structured records"
                  required
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                />
              </div>

              <div>
                <label
                  htmlFor="tool-url"
                  className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                >
                  Webhook Endpoint URL (SSRF-validated)
                </label>
                <input
                  id="tool-url"
                  type="url"
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  placeholder="https://api.example.com/webhooks/tool"
                  required
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs font-mono"
                />
              </div>

              <div>
                <label
                  htmlFor="tool-schema"
                  className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                >
                  JSON Schema Parameters
                </label>
                <textarea
                  id="tool-schema"
                  rows={6}
                  value={paramsText}
                  onChange={(e) => setParamsText(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 p-3 text-xs font-mono"
                />
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowWebhookModal(false)}
                  className="rounded-lg border border-slate-200 dark:border-zinc-700 px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  Save Tool
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
