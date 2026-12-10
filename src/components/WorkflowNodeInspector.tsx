import React, { useState } from 'react';
import { Check, Copy, Link2, Trash2, Unlink, X } from 'lucide-react';
import type {
  AccessibleModelEntry,
  KnowledgeCollection,
  SkillRecord,
  WorkflowEdge,
  WorkflowEdgeHandle,
  WorkflowNode,
  WorkflowNodeRun,
  WorkflowRecord,
} from '../types';
import { getCatalogEntry } from './workflowNodes';

interface WorkflowNodeInspectorProps {
  workflow: WorkflowRecord;
  node: WorkflowNode;
  allNodes: WorkflowNode[];
  edges: WorkflowEdge[];
  lastNodeRun?: WorkflowNodeRun;
  accessibleModels: AccessibleModelEntry[];
  collections: KnowledgeCollection[];
  skills: SkillRecord[];
  onClose: () => void;
  onUpdateNode: (nodeId: string, patch: Partial<WorkflowNode>) => void;
  onUpdateNodeConfig: (nodeId: string, patch: Record<string, unknown>) => void;
  onUpdateWorkflowMeta: (patch: Partial<{ scheduleMinutes: number; webhookSecret: string }>) => void;
  onAddEdge: (source: string, sourceHandle: WorkflowEdgeHandle, target: string) => void;
  onRemoveEdge: (edgeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
}

export const WorkflowNodeInspector: React.FC<WorkflowNodeInspectorProps> = ({
  workflow,
  node,
  allNodes,
  edges,
  lastNodeRun,
  accessibleModels,
  collections,
  skills,
  onClose,
  onUpdateNode,
  onUpdateNodeConfig,
  onUpdateWorkflowMeta,
  onAddEdge,
  onRemoveEdge,
  onDeleteNode,
}) => {
  const [tab, setTab] = useState<'params' | 'io'>('params');
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [connectHandle, setConnectHandle] = useState<WorkflowEdgeHandle>(
    getCatalogEntry(node.type).outputHandles[0]?.id || 'main'
  );
  const [connectTargetId, setConnectTargetId] = useState('');

  const catalog = getCatalogEntry(node.type);
  const outgoingEdges = edges.filter((e) => e.source === node.id);
  const connectableTargets = allNodes.filter((n) => n.id !== node.id);

  const webhookUrl = `${window.location.origin}/api/webhooks/${workflow.webhookSlug}`;

  const copyWebhook = async () => {
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopiedWebhook(true);
      setTimeout(() => setCopiedWebhook(false), 1800);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const fieldsAsJsonString = (() => {
    const raw = node.config.fields;
    if (typeof raw === 'string') return raw;
    if (raw && typeof raw === 'object') return JSON.stringify(raw, null, 2);
    return '{}';
  })();

  const samplePayloadAsJsonString = (() => {
    const raw = node.config.samplePayload;
    if (typeof raw === 'string') return raw;
    if (raw && typeof raw === 'object') return JSON.stringify(raw, null, 2);
    return '{}';
  })();

  const toggleIdInArray = (key: 'collectionIds' | 'skillIds', id: string) => {
    const cur = Array.isArray(node.config[key]) ? (node.config[key] as string[]) : [];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    onUpdateNodeConfig(node.id, { [key]: next });
  };

  return (
    <aside
      aria-label="Node inspector"
      className="w-[344px] shrink-0 border-l border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 flex flex-col overflow-hidden"
    >
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className={`text-[11px] font-medium ${catalog.accentText}`}>{catalog.category}</p>
          <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-zinc-100 truncate">
            {node.label}
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close node inspector"
          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Sub-tabs */}
      <div className="flex border-b border-slate-200 dark:border-zinc-800 px-3 text-xs">
        <button
          type="button"
          onClick={() => setTab('params')}
          className={`px-3 py-2 font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
            tab === 'params'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400'
              : 'border-transparent text-slate-500 hover:text-slate-900 dark:text-zinc-400'
          }`}
        >
          Parameters
        </button>
        <button
          type="button"
          onClick={() => setTab('io')}
          className={`px-3 py-2 font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
            tab === 'io'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400'
              : 'border-transparent text-slate-500 hover:text-slate-900 dark:text-zinc-400'
          }`}
        >
          Input / Output
          {lastNodeRun ? ` · ${lastNodeRun.status}` : ''}
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
        {tab === 'params' ? (
          <>
            {/* Common Node Label */}
            <div>
              <label
                htmlFor="wf-node-label"
                className="block text-[11px] font-medium text-slate-700 dark:text-zinc-300 mb-1"
              >
                Node Name
              </label>
              <input
                id="wf-node-label"
                type="text"
                value={node.label}
                onChange={(e) => onUpdateNode(node.id, { label: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-zinc-100"
              />
            </div>

            {/* Trigger: Webhook */}
            {node.type === 'webhook_trigger' && (
              <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 dark:text-zinc-300 mb-1">
                    Live Webhook Endpoint (POST / GET)
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      readOnly
                      value={webhookUrl}
                      aria-label="Webhook URL"
                      className="flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-700 dark:text-zinc-300"
                    />
                    <button
                      type="button"
                      onClick={() => void copyWebhook()}
                      aria-label="Copy webhook URL"
                      className="rounded-lg border border-slate-200 dark:border-zinc-700 px-2.5 py-1.5 text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                    >
                      {copiedWebhook ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Set workflow to Active to receive live external webhooks.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="wf-webhook-secret"
                    className="block text-[11px] font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Optional Secret Header (x-arahint-webhook-secret)
                  </label>
                  <input
                    id="wf-webhook-secret"
                    type="text"
                    value={workflow.webhookSecret}
                    onChange={(e) => onUpdateWorkflowMeta({ webhookSecret: e.target.value })}
                    placeholder="Leave empty for public webhook"
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
              </div>
            )}

            {/* Trigger: Schedule */}
            {node.type === 'schedule_trigger' && (
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <label
                  htmlFor="wf-schedule-interval"
                  className="block text-[11px] font-medium text-slate-700 dark:text-zinc-300"
                >
                  Host Auto-Run Interval
                </label>
                <select
                  id="wf-schedule-interval"
                  value={String(workflow.scheduleMinutes || Number(node.config.intervalMinutes || 60))}
                  onChange={(e) => {
                    const mins = Number(e.target.value);
                    onUpdateNodeConfig(node.id, { intervalMinutes: mins });
                    onUpdateWorkflowMeta({ scheduleMinutes: mins });
                  }}
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs"
                >
                  <option value="0">Disabled (Manual only)</option>
                  <option value="1">Every 1 minute</option>
                  <option value="5">Every 5 minutes</option>
                  <option value="15">Every 15 minutes</option>
                  <option value="60">Every 1 hour</option>
                  <option value="360">Every 6 hours</option>
                  <option value="1440">Every 24 hours (Daily)</option>
                </select>
                <p className="text-[11px] text-slate-500">
                  Runs automatically on the host server whenever the workflow is Active.
                </p>
              </div>
            )}

            {/* Trigger: Sample JSON Payload */}
            {catalog.isTrigger && (
              <div>
                <label
                  htmlFor="wf-sample-payload"
                  className="block text-[11px] font-medium text-slate-700 dark:text-zinc-300 mb-1"
                >
                  Default Test Payload (JSON)
                </label>
                <textarea
                  id="wf-sample-payload"
                  rows={5}
                  value={samplePayloadAsJsonString}
                  onChange={(e) => {
                    const txt = e.target.value;
                    try {
                      onUpdateNodeConfig(node.id, { samplePayload: JSON.parse(txt) });
                    } catch {
                      onUpdateNodeConfig(node.id, { samplePayload: txt });
                    }
                  }}
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 font-mono text-[11px]"
                />
              </div>
            )}

            {/* Node: AI Agent */}
            {node.type === 'ai_agent' && (
              <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <div>
                  <label
                    htmlFor="wf-ai-model"
                    className="block text-[11px] font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Model / Profile / Python Pipe
                  </label>
                  <select
                    id="wf-ai-model"
                    value={String(node.config.modelId || 'pipe:host-python-pipe')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { modelId: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs"
                  >
                    {accessibleModels.map((m) => (
                      <option key={`${m.providerId}::${m.id}`} value={m.id}>
                        {m.name} ({m.providerName})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="wf-ai-sys"
                    className="block text-[11px] font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    System Prompt
                  </label>
                  <textarea
                    id="wf-ai-sys"
                    rows={2}
                    value={String(node.config.systemPrompt || '')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { systemPrompt: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 text-xs"
                  />
                </div>

                <div>
                  <label
                    htmlFor="wf-ai-prompt"
                    className="block text-[11px] font-medium text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Prompt Template (supports &#123;&#123;$json.field&#125;&#125;)
                  </label>
                  <textarea
                    id="wf-ai-prompt"
                    rows={4}
                    value={String(node.config.promptTemplate || '')}
                    onChange={(e) =>
                      onUpdateNodeConfig(node.id, { promptTemplate: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 font-mono text-[11px]"
                  />
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label htmlFor="wf-ai-temp" className="block text-[11px] font-medium mb-1">
                      Temp
                    </label>
                    <input
                      id="wf-ai-temp"
                      type="number"
                      step="0.1"
                      min="0"
                      max="2"
                      value={String(node.config.temperature ?? 0.4)}
                      onChange={(e) =>
                        onUpdateNodeConfig(node.id, { temperature: Number(e.target.value) })
                      }
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1 font-mono text-[11px]"
                    />
                  </div>
                  <div>
                    <label htmlFor="wf-ai-max" className="block text-[11px] font-medium mb-1">
                      Max Tok
                    </label>
                    <input
                      id="wf-ai-max"
                      type="number"
                      step="128"
                      value={String(node.config.maxTokens ?? 1024)}
                      onChange={(e) =>
                        onUpdateNodeConfig(node.id, { maxTokens: Number(e.target.value) })
                      }
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1 font-mono text-[11px]"
                    />
                  </div>
                  <div>
                    <label htmlFor="wf-ai-reason" className="block text-[11px] font-medium mb-1">
                      Reasoning
                    </label>
                    <select
                      id="wf-ai-reason"
                      value={String(node.config.reasoningEffort || 'off')}
                      onChange={(e) =>
                        onUpdateNodeConfig(node.id, { reasoningEffort: e.target.value })
                      }
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-1.5 py-1 text-[11px]"
                    >
                      <option value="off">Off</option>
                      <option value="low">Low</option>
                      <option value="medium">Medium</option>
                      <option value="high">High</option>
                    </select>
                  </div>
                </div>

                {skills.length > 0 && (
                  <div>
                    <p className="text-[11px] font-medium text-slate-700 dark:text-zinc-300 mb-1">
                      Attach Skills
                    </p>
                    <div className="space-y-1 max-h-24 overflow-y-auto rounded-lg border border-slate-200 dark:border-zinc-800 p-2">
                      {skills.map((sk) => {
                        const active = Array.isArray(node.config.skillIds)
                          ? (node.config.skillIds as string[]).includes(sk.id)
                          : false;
                        return (
                          <label key={sk.id} className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={active}
                              onChange={() => toggleIdInArray('skillIds', sk.id)}
                              className="rounded border-slate-300 text-blue-600"
                            />
                            <span className="truncate">{sk.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Node: RAG Search */}
            {node.type === 'rag_search' && (
              <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <div>
                  <label htmlFor="wf-rag-q" className="block text-[11px] font-medium mb-1">
                    Search Query Expression
                  </label>
                  <input
                    id="wf-rag-q"
                    type="text"
                    value={String(node.config.queryExpression || '{{$json.query}}')}
                    onChange={(e) =>
                      onUpdateNodeConfig(node.id, { queryExpression: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label htmlFor="wf-rag-k" className="block text-[11px] font-medium mb-1">
                    Top-K Excerpts
                  </label>
                  <input
                    id="wf-rag-k"
                    type="number"
                    min={1}
                    max={10}
                    value={String(node.config.topK ?? 4)}
                    onChange={(e) => onUpdateNodeConfig(node.id, { topK: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
                {collections.length > 0 && (
                  <div>
                    <p className="text-[11px] font-medium mb-1">
                      Collections (empty = search all)
                    </p>
                    <div className="space-y-1 max-h-28 overflow-y-auto rounded-lg border border-slate-200 dark:border-zinc-800 p-2">
                      {collections.map((c) => {
                        const checked = Array.isArray(node.config.collectionIds)
                          ? (node.config.collectionIds as string[]).includes(c.id)
                          : false;
                        return (
                          <label key={c.id} className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleIdInArray('collectionIds', c.id)}
                              className="rounded border-slate-300 text-blue-600"
                            />
                            <span className="truncate">{c.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Node: PII & Guardrail */}
            {node.type === 'pii_guardrail' && (
              <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <div>
                  <label htmlFor="wf-pii-expr" className="block text-[11px] font-medium mb-1">
                    Text Expression
                  </label>
                  <input
                    id="wf-pii-expr"
                    type="text"
                    value={String(node.config.textExpression || '{{$json.message}}')}
                    onChange={(e) =>
                      onUpdateNodeConfig(node.id, { textExpression: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label htmlFor="wf-pii-dir" className="block text-[11px] font-medium mb-1">
                    Policy Direction
                  </label>
                  <select
                    id="wf-pii-dir"
                    value={String(node.config.direction || 'input')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { direction: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs"
                  >
                    <option value="input">Input Policies</option>
                    <option value="output">Output Policies</option>
                  </select>
                </div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(node.config.blockOnViolation)}
                    onChange={(e) =>
                      onUpdateNodeConfig(node.id, { blockOnViolation: e.target.checked })
                    }
                    className="rounded border-slate-300 text-blue-600"
                  />
                  <span>Halt workflow if Guardrail blocks</span>
                </label>
              </div>
            )}

            {/* Node: Classifier */}
            {node.type === 'ai_classifier' && (
              <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <div>
                  <label htmlFor="wf-cls-text" className="block text-[11px] font-medium mb-1">
                    Text Expression
                  </label>
                  <input
                    id="wf-cls-text"
                    type="text"
                    value={String(node.config.textExpression || '{{$json.message}}')}
                    onChange={(e) =>
                      onUpdateNodeConfig(node.id, { textExpression: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label htmlFor="wf-cls-cats" className="block text-[11px] font-medium mb-1">
                    Categories (comma-separated)
                  </label>
                  <input
                    id="wf-cls-cats"
                    type="text"
                    value={String(node.config.categories || 'urgent, billing, technical, general')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { categories: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
              </div>
            )}

            {/* Node: IF Condition */}
            {node.type === 'if_condition' && (
              <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <div>
                  <label htmlFor="wf-if-left" className="block text-[11px] font-medium mb-1">
                    Value 1 (Expression)
                  </label>
                  <input
                    id="wf-if-left"
                    type="text"
                    value={String(node.config.leftValue || '')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { leftValue: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label htmlFor="wf-if-op" className="block text-[11px] font-medium mb-1">
                    Operator
                  </label>
                  <select
                    id="wf-if-op"
                    value={String(node.config.operator || 'equals')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { operator: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs"
                  >
                    <option value="equals">Equals</option>
                    <option value="not_equals">Not Equals</option>
                    <option value="contains">Contains</option>
                    <option value="not_contains">Does Not Contain</option>
                    <option value="greater_than">Greater Than</option>
                    <option value="less_than">Less Than</option>
                    <option value="regex">Matches RegExp</option>
                    <option value="exists">Exists (Not Empty)</option>
                    <option value="is_empty">Is Empty</option>
                    <option value="is_true">Is True</option>
                    <option value="is_false">Is False</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="wf-if-right" className="block text-[11px] font-medium mb-1">
                    Value 2
                  </label>
                  <input
                    id="wf-if-right"
                    type="text"
                    value={String(node.config.rightValue ?? '')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { rightValue: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
              </div>
            )}

            {/* Node: Switch Router */}
            {node.type === 'switch_router' && (
              <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <div>
                  <label htmlFor="wf-sw-field" className="block text-[11px] font-medium mb-1">
                    Match Field Expression
                  </label>
                  <input
                    id="wf-sw-field"
                    type="text"
                    value={String(node.config.fieldExpression || '{{$json.classification}}')}
                    onChange={(e) =>
                      onUpdateNodeConfig(node.id, { fieldExpression: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label htmlFor="wf-sw-c0" className="block text-[11px] font-medium mb-1">
                    Case A Value (branch_0)
                  </label>
                  <input
                    id="wf-sw-c0"
                    type="text"
                    value={String(node.config.case0Value || '')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { case0Value: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label htmlFor="wf-sw-c1" className="block text-[11px] font-medium mb-1">
                    Case B Value (branch_1)
                  </label>
                  <input
                    id="wf-sw-c1"
                    type="text"
                    value={String(node.config.case1Value || '')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { case1Value: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
              </div>
            )}

            {/* Node: Merge / Delay */}
            {node.type === 'merge_delay' && (
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <label htmlFor="wf-delay-ms" className="block text-[11px] font-medium">
                  Delay Duration (ms, max 3000)
                </label>
                <input
                  id="wf-delay-ms"
                  type="number"
                  min={0}
                  max={3000}
                  step={100}
                  value={String(node.config.delayMs ?? 0)}
                  onChange={(e) => onUpdateNodeConfig(node.id, { delayMs: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                />
              </div>
            )}

            {/* Node: Set Fields */}
            {node.type === 'set_fields' && (
              <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={node.config.keepExisting !== false}
                    onChange={(e) =>
                      onUpdateNodeConfig(node.id, { keepExisting: e.target.checked })
                    }
                    className="rounded border-slate-300 text-blue-600"
                  />
                  <span>Keep existing input fields</span>
                </label>
                <div>
                  <label htmlFor="wf-set-fields" className="block text-[11px] font-medium mb-1">
                    Fields JSON (supports &#123;&#123;$json.field&#125;&#125;)
                  </label>
                  <textarea
                    id="wf-set-fields"
                    rows={6}
                    value={fieldsAsJsonString}
                    onChange={(e) => {
                      const raw = e.target.value;
                      try {
                        onUpdateNodeConfig(node.id, { fields: JSON.parse(raw) });
                      } catch {
                        onUpdateNodeConfig(node.id, { fields: raw });
                      }
                    }}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 font-mono text-[11px]"
                  />
                </div>
              </div>
            )}

            {/* Node: Python 3 Code */}
            {node.type === 'python_code' && (
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <label htmlFor="wf-py-code" className="block text-[11px] font-medium">
                  Python 3 Script (reads <code>data</code>, assigns <code>result = &#123;...&#125;</code>)
                </label>
                <textarea
                  id="wf-py-code"
                  rows={10}
                  value={String(node.config.pythonCode || '')}
                  onChange={(e) => onUpdateNodeConfig(node.id, { pythonCode: e.target.value })}
                  spellCheck={false}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 text-slate-100 p-2.5 font-mono text-[11px] leading-relaxed"
                />
              </div>
            )}

            {/* Node: HTTP Request */}
            {node.type === 'http_request' && (
              <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label htmlFor="wf-http-m" className="block text-[11px] font-medium mb-1">
                      Method
                    </label>
                    <select
                      id="wf-http-m"
                      value={String(node.config.method || 'POST')}
                      onChange={(e) => onUpdateNodeConfig(node.id, { method: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1.5 text-xs"
                    >
                      <option value="GET">GET</option>
                      <option value="POST">POST</option>
                      <option value="PUT">PUT</option>
                      <option value="PATCH">PATCH</option>
                      <option value="DELETE">DELETE</option>
                    </select>
                  </div>
                  <div className="col-span-2">
                    <label htmlFor="wf-http-url" className="block text-[11px] font-medium mb-1">
                      URL
                    </label>
                    <input
                      id="wf-http-url"
                      type="text"
                      value={String(node.config.url || '')}
                      onChange={(e) => onUpdateNodeConfig(node.id, { url: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="wf-http-hdr" className="block text-[11px] font-medium mb-1">
                    Headers JSON
                  </label>
                  <textarea
                    id="wf-http-hdr"
                    rows={2}
                    value={String(node.config.headersJson || '{}')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { headersJson: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label htmlFor="wf-http-body" className="block text-[11px] font-medium mb-1">
                    Body JSON
                  </label>
                  <textarea
                    id="wf-http-body"
                    rows={4}
                    value={String(node.config.bodyJson || '{}')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { bodyJson: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 font-mono text-[11px]"
                  />
                </div>
              </div>
            )}

            {/* Node: Query Data Source (Read-Only) */}
            {node.type === 'data_source_query' && (
              <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <div>
                  <label htmlFor="wf-ds-mode" className="block text-[11px] font-medium mb-1">
                    Query Mode (Strict Read-Only)
                  </label>
                  <select
                    id="wf-ds-mode"
                    value={String(node.config.mode || 'smart_intent')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { mode: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs"
                  >
                    <option value="smart_intent">Smart Intent Router (Auto DB + API)</option>
                    <option value="source_query">Direct Connector Query (SQL / PromQL / NoSQL / API)</option>
                  </select>
                </div>
                {String(node.config.mode || 'smart_intent') === 'smart_intent' ? (
                  <div>
                    <label htmlFor="wf-ds-q" className="block text-[11px] font-medium mb-1">
                      Business Question Expression
                    </label>
                    <input
                      id="wf-ds-q"
                      type="text"
                      value={String(node.config.question || '{{$json.question}}')}
                      onChange={(e) => onUpdateNodeConfig(node.id, { question: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                    />
                  </div>
                ) : (
                  <>
                    <div>
                      <label htmlFor="wf-ds-id" className="block text-[11px] font-medium mb-1">
                        Data Source ID (empty = first enabled)
                      </label>
                      <input
                        id="wf-ds-id"
                        type="text"
                        value={String(node.config.sourceId || '')}
                        onChange={(e) => onUpdateNodeConfig(node.id, { sourceId: e.target.value })}
                        placeholder="ds_arahint_prometheus or ds_sample_sales_db"
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                      />
                    </div>
                    <div>
                      <label htmlFor="wf-ds-sql" className="block text-[11px] font-medium mb-1">
                        Read-Only Query / PromQL / Command
                      </label>
                      <textarea
                        id="wf-ds-sql"
                        rows={4}
                        value={String(node.config.query || '')}
                        onChange={(e) => onUpdateNodeConfig(node.id, { query: e.target.value })}
                        placeholder="SELECT ... or arahint_http_requests_total"
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 font-mono text-[11px]"
                      />
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Node: Telegram Bot (Group + Chart Photo Support) */}
            {node.type === 'telegram_send' && (
              <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <div className="rounded-lg border border-sky-200 dark:border-sky-900/60 bg-sky-50/70 dark:bg-sky-950/30 p-2.5 text-[11px] text-sky-900 dark:text-sky-200 leading-relaxed">
                  Group tip: Use negative Group/Supergroup ID (e.g. <code>-100...</code>), disable Privacy Mode via <code>@BotFather → /setprivacy → Disable</code> (or promote Bot as Group Admin). Add a Chart Image URL below to send photo + caption via <code>sendPhoto</code>.
                </div>
                <div>
                  <label htmlFor="wf-tg-token" className="block text-[11px] font-medium mb-1">
                    Bot Token (leave blank for Dry-Run preview)
                  </label>
                  <input
                    id="wf-tg-token"
                    type="password"
                    value={String(node.config.botToken || '')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { botToken: e.target.value })}
                    placeholder="123456:ABC-DEF..."
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="wf-tg-chat" className="block text-[11px] font-medium mb-1">
                      Chat / Group ID
                    </label>
                    <input
                      id="wf-tg-chat"
                      type="text"
                      value={String(node.config.chatId || '')}
                      onChange={(e) => onUpdateNodeConfig(node.id, { chatId: e.target.value })}
                      placeholder="-1001234567890"
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1.5 font-mono text-[11px]"
                    />
                  </div>
                  <div>
                    <label htmlFor="wf-tg-thread" className="block text-[11px] font-medium mb-1">
                      Topic Thread ID
                    </label>
                    <input
                      id="wf-tg-thread"
                      type="text"
                      value={String(node.config.messageThreadId || '')}
                      onChange={(e) =>
                        onUpdateNodeConfig(node.id, { messageThreadId: e.target.value })
                      }
                      placeholder="Optional"
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1.5 font-mono text-[11px]"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="wf-tg-photo" className="block text-[11px] font-medium mb-1">
                    Chart / Image URL (optional → uses sendPhoto)
                  </label>
                  <input
                    id="wf-tg-photo"
                    type="text"
                    value={String(node.config.photoUrl || '')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { photoUrl: e.target.value })}
                    placeholder="https://.../chart-1h.png or {{$json.chartUrl}}"
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label htmlFor="wf-tg-msg" className="block text-[11px] font-medium mb-1">
                    Message / Caption Template
                  </label>
                  <textarea
                    id="wf-tg-msg"
                    rows={4}
                    value={String(node.config.messageTemplate || '')}
                    onChange={(e) =>
                      onUpdateNodeConfig(node.id, { messageTemplate: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 font-mono text-[11px]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="wf-tg-btntxt" className="block text-[11px] font-medium mb-1">
                      Button Label
                    </label>
                    <input
                      id="wf-tg-btntxt"
                      type="text"
                      value={String(node.config.buttonText || '')}
                      onChange={(e) => onUpdateNodeConfig(node.id, { buttonText: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1.5 text-[11px]"
                    />
                  </div>
                  <div>
                    <label htmlFor="wf-tg-btnurl" className="block text-[11px] font-medium mb-1">
                      Button URL
                    </label>
                    <input
                      id="wf-tg-btnurl"
                      type="text"
                      value={String(node.config.buttonUrl || '')}
                      onChange={(e) => onUpdateNodeConfig(node.id, { buttonUrl: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1.5 font-mono text-[11px]"
                    />
                  </div>
                </div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={node.config.dryRun === true}
                    onChange={(e) => onUpdateNodeConfig(node.id, { dryRun: e.target.checked })}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  <span>Dry-run preview (skip live network call)</span>
                </label>
              </div>
            )}

            {/* Node: Slack Alert */}
            {node.type === 'slack_notify' && (
              <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <div>
                  <label htmlFor="wf-sl-url" className="block text-[11px] font-medium mb-1">
                    Slack Incoming Webhook URL
                  </label>
                  <input
                    id="wf-sl-url"
                    type="password"
                    value={String(node.config.webhookUrl || '')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { webhookUrl: e.target.value })}
                    placeholder="https://hooks.slack.com/services/..."
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label htmlFor="wf-sl-ch" className="block text-[11px] font-medium mb-1">
                    Channel Label
                  </label>
                  <input
                    id="wf-sl-ch"
                    type="text"
                    value={String(node.config.channel || '#ops-alerts')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { channel: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label htmlFor="wf-sl-msg" className="block text-[11px] font-medium mb-1">
                    Message Template
                  </label>
                  <textarea
                    id="wf-sl-msg"
                    rows={4}
                    value={String(node.config.messageTemplate || '')}
                    onChange={(e) =>
                      onUpdateNodeConfig(node.id, { messageTemplate: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 font-mono text-[11px]"
                  />
                </div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={node.config.dryRun === true}
                    onChange={(e) => onUpdateNodeConfig(node.id, { dryRun: e.target.checked })}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  <span>Dry-run preview</span>
                </label>
              </div>
            )}

            {/* Node: Discord Webhook */}
            {node.type === 'discord_webhook' && (
              <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <div>
                  <label htmlFor="wf-dc-url" className="block text-[11px] font-medium mb-1">
                    Discord Webhook URL
                  </label>
                  <input
                    id="wf-dc-url"
                    type="password"
                    value={String(node.config.webhookUrl || '')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { webhookUrl: e.target.value })}
                    placeholder="https://discord.com/api/webhooks/..."
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label htmlFor="wf-dc-title" className="block text-[11px] font-medium mb-1">
                    Embed Title
                  </label>
                  <input
                    id="wf-dc-title"
                    type="text"
                    value={String(node.config.embedTitle || 'Arahint Live Signal')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { embedTitle: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="wf-dc-msg" className="block text-[11px] font-medium mb-1">
                    Description Template
                  </label>
                  <textarea
                    id="wf-dc-msg"
                    rows={4}
                    value={String(node.config.messageTemplate || '')}
                    onChange={(e) =>
                      onUpdateNodeConfig(node.id, { messageTemplate: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 font-mono text-[11px]"
                  />
                </div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={node.config.dryRun === true}
                    onChange={(e) => onUpdateNodeConfig(node.id, { dryRun: e.target.checked })}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  <span>Dry-run preview</span>
                </label>
              </div>
            )}

            {/* Node: S3 / MinIO Data Lake */}
            {node.type === 's3_storage' && (
              <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <div>
                  <label htmlFor="wf-s3-id" className="block text-[11px] font-medium mb-1">
                    S3 Data Lake Connector ID
                  </label>
                  <input
                    id="wf-s3-id"
                    type="text"
                    value={String(node.config.sourceId || '')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { sourceId: e.target.value })}
                    placeholder="ds_..."
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label htmlFor="wf-s3-prefix" className="block text-[11px] font-medium mb-1">
                    Object Key or Prefix (Read-Only)
                  </label>
                  <input
                    id="wf-s3-prefix"
                    type="text"
                    value={String(node.config.prefixOrKey || '')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { prefixOrKey: e.target.value })}
                    placeholder="reports/weekly.json"
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
              </div>
            )}

            {/* Node: GitHub / Jira Issue */}
            {node.type === 'github_jira_issue' && (
              <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <div>
                  <label htmlFor="wf-gh-prov" className="block text-[11px] font-medium mb-1">
                    Tracker Provider
                  </label>
                  <select
                    id="wf-gh-prov"
                    value={String(node.config.provider || 'github')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { provider: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs"
                  >
                    <option value="github">GitHub Issues API</option>
                    <option value="jira">Jira Cloud REST API</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="wf-gh-url" className="block text-[11px] font-medium mb-1">
                    API Endpoint URL
                  </label>
                  <input
                    id="wf-gh-url"
                    type="text"
                    value={String(node.config.endpointUrl || '')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { endpointUrl: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label htmlFor="wf-gh-tok" className="block text-[11px] font-medium mb-1">
                    PAT / Bearer Token
                  </label>
                  <input
                    id="wf-gh-tok"
                    type="password"
                    value={String(node.config.authToken || '')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { authToken: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label htmlFor="wf-gh-title" className="block text-[11px] font-medium mb-1">
                    Issue Title
                  </label>
                  <input
                    id="wf-gh-title"
                    type="text"
                    value={String(node.config.issueTitle || '')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { issueTitle: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label htmlFor="wf-gh-body" className="block text-[11px] font-medium mb-1">
                    Issue Body
                  </label>
                  <textarea
                    id="wf-gh-body"
                    rows={3}
                    value={String(node.config.issueBody || '')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { issueBody: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 font-mono text-[11px]"
                  />
                </div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={node.config.dryRun === true}
                    onChange={(e) => onUpdateNodeConfig(node.id, { dryRun: e.target.checked })}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  <span>Dry-run preview</span>
                </label>
              </div>
            )}

            {/* Node: Respond JSON */}
            {node.type === 'respond_output' && (
              <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <div>
                  <label htmlFor="wf-resp-code" className="block text-[11px] font-medium mb-1">
                    HTTP Status Code
                  </label>
                  <input
                    id="wf-resp-code"
                    type="number"
                    min={200}
                    max={599}
                    value={String(node.config.statusCode ?? 200)}
                    onChange={(e) =>
                      onUpdateNodeConfig(node.id, { statusCode: Number(e.target.value) })
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label htmlFor="wf-resp-json" className="block text-[11px] font-medium mb-1">
                    Response Body Template (JSON)
                  </label>
                  <textarea
                    id="wf-resp-json"
                    rows={6}
                    value={String(node.config.responseJson || '')}
                    onChange={(e) => onUpdateNodeConfig(node.id, { responseJson: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 font-mono text-[11px]"
                  />
                </div>
              </div>
            )}

            {/* Node Connections Editor */}
            <div className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-zinc-800">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-800 dark:text-zinc-200">
                <Link2 className="w-3.5 h-3.5 text-slate-400" />
                <span>Outgoing Connections ({outgoingEdges.length})</span>
              </div>

              {outgoingEdges.length > 0 && (
                <div className="space-y-1.5">
                  {outgoingEdges.map((edge) => {
                    const targetNode = allNodes.find((n) => n.id === edge.target);
                    return (
                      <div
                        key={edge.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-zinc-800 px-2.5 py-1.5 text-[11px]"
                      >
                        <span className="truncate">
                          <span className="font-mono text-blue-600 dark:text-blue-400">
                            {edge.sourceHandle}
                          </span>{' '}
                          → {targetNode?.label || edge.target}
                        </span>
                        <button
                          type="button"
                          onClick={() => onRemoveEdge(edge.id)}
                          aria-label={`Disconnect ${targetNode?.label || edge.target}`}
                          className="text-slate-400 hover:text-red-600 cursor-pointer"
                        >
                          <Unlink className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {connectableTargets.length > 0 && (
                <div className="flex items-center gap-1.5">
                  {catalog.outputHandles.length > 1 && (
                    <select
                      aria-label="Output handle"
                      value={connectHandle}
                      onChange={(e) => setConnectHandle(e.target.value as WorkflowEdgeHandle)}
                      className="rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1.5 text-[11px]"
                    >
                      {catalog.outputHandles.map((h) => (
                        <option key={h.id} value={h.id}>
                          {h.label}
                        </option>
                      ))}
                    </select>
                  )}
                  <select
                    aria-label="Connect to target node"
                    value={connectTargetId}
                    onChange={(e) => setConnectTargetId(e.target.value)}
                    className="flex-1 min-w-0 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1.5 text-[11px]"
                  >
                    <option value="">Connect to node...</option>
                    {connectableTargets.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!connectTargetId}
                    onClick={() => {
                      if (!connectTargetId) return;
                      onAddEdge(
                        node.id,
                        catalog.outputHandles.length > 1 ? connectHandle : 'main',
                        connectTargetId
                      );
                      setConnectTargetId('');
                    }}
                    className="rounded-lg bg-slate-900 dark:bg-zinc-100 text-white dark:text-zinc-900 disabled:opacity-40 px-2.5 py-1.5 text-[11px] font-medium cursor-pointer"
                  >
                    Wire
                  </button>
                </div>
              )}
            </div>

            {/* Execution Options & Delete */}
            <div className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-zinc-800">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(node.disabled)}
                  onChange={(e) => onUpdateNode(node.id, { disabled: e.target.checked })}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Disable node (skip during run)</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(node.config.continueOnFail)}
                  onChange={(e) =>
                    onUpdateNodeConfig(node.id, { continueOnFail: e.target.checked })
                  }
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Continue workflow on error</span>
              </label>

              <button
                type="button"
                onClick={() => onDeleteNode(node.id)}
                className="w-full flex items-center justify-center gap-1.5 rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 py-2 text-xs font-medium cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete Node</span>
              </button>
            </div>
          </>
        ) : (
          <div className="space-y-4">
            {!lastNodeRun ? (
              <p className="text-slate-500 dark:text-zinc-400 leading-relaxed">
                Run this workflow to inspect the live JSON input and output passed through{' '}
                <strong>{node.label}</strong>.
              </p>
            ) : (
              <>
                <div className="flex items-center justify-between text-[11px] font-mono">
                  <span
                    className={
                      lastNodeRun.status === 'success'
                        ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                        : lastNodeRun.status === 'error'
                          ? 'text-red-600 dark:text-red-400 font-semibold'
                          : 'text-slate-500'
                    }
                  >
                    Status: {lastNodeRun.status.toUpperCase()}
                    {lastNodeRun.branch ? ` (${lastNodeRun.branch})` : ''}
                  </span>
                  <span className="tabular-nums text-slate-500">{lastNodeRun.durationMs}ms</span>
                </div>

                {lastNodeRun.error && (
                  <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-2.5 text-red-700 dark:text-red-300 font-mono text-[11px]">
                    {lastNodeRun.error}
                  </div>
                )}

                <div>
                  <p className="text-[11px] font-semibold text-slate-700 dark:text-zinc-300 mb-1">
                    Input JSON
                  </p>
                  <pre className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 p-2.5 font-mono text-[11px] overflow-x-auto max-h-52">
                    {JSON.stringify(lastNodeRun.input, null, 2)}
                  </pre>
                </div>

                <div>
                  <p className="text-[11px] font-semibold text-slate-700 dark:text-zinc-300 mb-1">
                    Output JSON
                  </p>
                  <pre className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 p-2.5 font-mono text-[11px] overflow-x-auto max-h-64">
                    {JSON.stringify(lastNodeRun.output, null, 2)}
                  </pre>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
