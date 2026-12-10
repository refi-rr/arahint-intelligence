import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Lock,
  Play,
  Send,
  SlidersHorizontal,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import { api } from '../services/api';
import type {
  AccessibleModelEntry,
  ChatConversation,
  ChatMessage,
  FunctionRecord,
  KnowledgeCollection,
  ModelParameters,
  RagCitation,
  ReasoningEffort,
  SkillRecord,
  ToolCallTrace,
  ToolDefinition,
} from '../types';

interface ChatWorkspaceProps {
  chat: ChatConversation | null;
  messages: ChatMessage[];
  accessibleModels: AccessibleModelEntry[];
  collections: KnowledgeCollection[];
  tools: ToolDefinition[];
  skills: SkillRecord[];
  actionFunctions: FunctionRecord[];
  onChatUpdated: (chat: ChatConversation) => void;
  onMessagesChange: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  onCreateChatFirst: () => Promise<ChatConversation>;
}

const STARTER_PROMPTS = [
  {
    title: 'Query host deployment docs (RAG)',
    prompt:
      'Summarize how Arahint Intelligence (AI) handles Admin-controlled model ACLs, Python tools, and tenant provisioning based on the knowledge base.',
  },
  {
    title: 'Run Python 3 analytics tool',
    prompt:
      'Use the analyze_numeric_series Python tool on [12, 18, 25, 31, 44] with label "api_latency_ms" and explain the summary statistics.',
  },
  {
    title: 'Design an Express + React feature',
    prompt:
      'Draft a clean Express middleware pattern in TypeScript for rate-limiting per-user Bearer API tokens with sliding window counters.',
  },
];

export const ChatWorkspace: React.FC<ChatWorkspaceProps> = ({
  chat,
  messages,
  accessibleModels,
  collections,
  tools,
  skills,
  actionFunctions,
  onChatUpdated,
  onMessagesChange,
  onCreateChatFirst,
}) => {
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [streamingReasoning, setStreamingReasoning] = useState('');
  const [streamingCitations, setStreamingCitations] = useState<RagCitation[]>([]);
  const [streamingTools, setStreamingTools] = useState<ToolCallTrace[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Pickers & Modals
  const [showRagPicker, setShowRagPicker] = useState(false);
  const [showToolsPicker, setShowToolsPicker] = useState(false);
  const [showSkillsPicker, setShowSkillsPicker] = useState(false);
  const [showParamsModal, setShowParamsModal] = useState(false);

  // Parameters + System Prompt Draft
  const [systemDraft, setSystemDraft] = useState('');
  const [tempDraft, setTempDraft] = useState('');
  const [topPDraft, setTopPDraft] = useState('');
  const [topKDraft, setTopKDraft] = useState('');
  const [maxTokensDraft, setMaxTokensDraft] = useState('');
  const [reasoningDraft, setReasoningDraft] = useState<'' | ReasoningEffort>('');
  const [thinkingBudgetDraft, setThinkingBudgetDraft] = useState('');
  const [presenceDraft, setPresenceDraft] = useState('');
  const [frequencyDraft, setFrequencyDraft] = useState('');
  const [seedDraft, setSeedDraft] = useState('');
  const [stopDraft, setStopDraft] = useState('');
  const [customJsonDraft, setCustomJsonDraft] = useState('');
  const [paramsError, setParamsError] = useState<string | null>(null);

  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});
  const [expandedCitations, setExpandedCitations] = useState<Record<string, boolean>>({});
  const [expandedReasoning, setExpandedReasoning] = useState<Record<string, boolean>>({});

  // Action Function results keyed by `${messageId}::${fnId}`
  const [actionRunningKey, setActionRunningKey] = useState<string | null>(null);
  const [actionResults, setActionResults] = useState<
    Record<string, { fnName: string; output: unknown; durationMs: number; error?: string }>
  >({});

  const bottomRef = useRef<HTMLDivElement>(null);

  const profileModels = useMemo(
    () => accessibleModels.filter((m) => m.isProfile),
    [accessibleModels]
  );
  const pipeModels = useMemo(
    () => accessibleModels.filter((m) => m.isPipeFunction),
    [accessibleModels]
  );
  const baseModels = useMemo(
    () => accessibleModels.filter((m) => !m.isProfile && !m.isPipeFunction),
    [accessibleModels]
  );

  const modelOptionValue = (m: AccessibleModelEntry) => `${m.providerId}::${m.id}`;

  const selectedModelEntry = useMemo(() => {
    if (chat) {
      const exactPair = accessibleModels.find(
        (m) => m.id === chat.modelId && m.providerId === chat.providerId
      );
      if (exactPair) return exactPair;
      const exactId = accessibleModels.find((m) => m.id === chat.modelId);
      if (exactId) return exactId;
    }
    return accessibleModels[0] || null;
  }, [chat, accessibleModels]);

  const activeCollectionIds = chat?.collectionIds || selectedModelEntry?.knowledgeIds || [];
  const activeToolIds = chat?.toolIds || selectedModelEntry?.toolIds || [];
  const activeSkillIds = chat?.skillIds || selectedModelEntry?.skillIds || [];
  const activeModelParams = chat?.modelParams || selectedModelEntry?.modelParams || {};
  const enabledTools = useMemo(() => tools.filter((t) => t.enabled), [tools]);
  const enabledSkills = useMemo(() => skills.filter((s) => s.enabled), [skills]);

  const activeParamCount = useMemo(() => {
    let count = 0;
    const mp = activeModelParams;
    if (typeof mp.temperature === 'number') count++;
    if (typeof mp.topP === 'number') count++;
    if (typeof mp.topK === 'number') count++;
    if (typeof mp.maxTokens === 'number') count++;
    if (mp.reasoningEffort) count++;
    if (typeof mp.thinkingBudget === 'number') count++;
    if (typeof mp.presencePenalty === 'number') count++;
    if (typeof mp.frequencyPenalty === 'number') count++;
    if (typeof mp.seed === 'number') count++;
    if (mp.stopSequences && mp.stopSequences.length > 0) count++;
    if (mp.customParams && Object.keys(mp.customParams).length > 0) count++;
    return count;
  }, [activeModelParams]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, streamingContent, streamingTools.length]);

  useEffect(() => {
    const mp = chat?.modelParams || {};
    setSystemDraft(chat?.systemPrompt || '');
    setTempDraft(typeof mp.temperature === 'number' ? String(mp.temperature) : '');
    setTopPDraft(typeof mp.topP === 'number' ? String(mp.topP) : '');
    setTopKDraft(typeof mp.topK === 'number' ? String(mp.topK) : '');
    setMaxTokensDraft(typeof mp.maxTokens === 'number' ? String(mp.maxTokens) : '');
    setReasoningDraft(mp.reasoningEffort || '');
    setThinkingBudgetDraft(typeof mp.thinkingBudget === 'number' ? String(mp.thinkingBudget) : '');
    setPresenceDraft(typeof mp.presencePenalty === 'number' ? String(mp.presencePenalty) : '');
    setFrequencyDraft(typeof mp.frequencyPenalty === 'number' ? String(mp.frequencyPenalty) : '');
    setSeedDraft(typeof mp.seed === 'number' ? String(mp.seed) : '');
    setStopDraft((mp.stopSequences || []).join(', '));
    setCustomJsonDraft(
      mp.customParams && Object.keys(mp.customParams).length > 0
        ? JSON.stringify(mp.customParams, null, 2)
        : ''
    );
    setParamsError(null);
  }, [chat?.id, chat?.systemPrompt, chat?.modelParams]);

  const handleModelChange = async (compositeVal: string) => {
    const entry = accessibleModels.find((m) => modelOptionValue(m) === compositeVal);
    if (!entry) return;
    const target = chat || (await onCreateChatFirst());
    const patch: Partial<{
      providerId: string;
      modelId: string;
      collectionIds: string[];
      toolIds: string[];
      skillIds: string[];
      modelParams: ModelParameters;
    }> = {
      providerId: entry.providerId,
      modelId: entry.id,
    };
    if (entry.isProfile) {
      patch.collectionIds = entry.knowledgeIds;
      patch.toolIds = entry.toolIds;
      if (entry.skillIds) patch.skillIds = entry.skillIds;
      if (entry.modelParams) patch.modelParams = entry.modelParams;
    }
    const { chat: updated } = await api.updateChat(target.id, patch);
    onChatUpdated(updated);
  };

  const toggleCollection = async (colId: string) => {
    const target = chat || (await onCreateChatFirst());
    const next = target.collectionIds.includes(colId)
      ? target.collectionIds.filter((id) => id !== colId)
      : [...target.collectionIds, colId];
    const { chat: updated } = await api.updateChat(target.id, { collectionIds: next });
    onChatUpdated(updated);
  };

  const toggleTool = async (toolId: string) => {
    const target = chat || (await onCreateChatFirst());
    const next = target.toolIds.includes(toolId)
      ? target.toolIds.filter((id) => id !== toolId)
      : [...target.toolIds, toolId];
    const { chat: updated } = await api.updateChat(target.id, { toolIds: next });
    onChatUpdated(updated);
  };

  const toggleSkill = async (skillId: string) => {
    const target = chat || (await onCreateChatFirst());
    const current = target.skillIds || [];
    const next = current.includes(skillId)
      ? current.filter((id) => id !== skillId)
      : [...current, skillId];
    const { chat: updated } = await api.updateChat(target.id, { skillIds: next });
    onChatUpdated(updated);
  };

  const saveParamsAndSystem = async () => {
    setParamsError(null);
    const nextParams: ModelParameters = {};
    if (tempDraft.trim() !== '') nextParams.temperature = Number(tempDraft);
    if (topPDraft.trim() !== '') nextParams.topP = Number(topPDraft);
    if (topKDraft.trim() !== '') nextParams.topK = Math.round(Number(topKDraft));
    if (maxTokensDraft.trim() !== '') nextParams.maxTokens = Math.round(Number(maxTokensDraft));
    if (reasoningDraft) nextParams.reasoningEffort = reasoningDraft;
    if (thinkingBudgetDraft.trim() !== '') {
      nextParams.thinkingBudget = Math.round(Number(thinkingBudgetDraft));
    }
    if (presenceDraft.trim() !== '') nextParams.presencePenalty = Number(presenceDraft);
    if (frequencyDraft.trim() !== '') nextParams.frequencyPenalty = Number(frequencyDraft);
    if (seedDraft.trim() !== '') nextParams.seed = Math.round(Number(seedDraft));
    if (stopDraft.trim() !== '') {
      nextParams.stopSequences = stopDraft
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 8);
    }
    if (customJsonDraft.trim() !== '') {
      try {
        const parsed = JSON.parse(customJsonDraft);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          setParamsError('Custom Parameters must be a JSON object (e.g. {"min_p": 0.05}).');
          return;
        }
        nextParams.customParams = parsed as Record<string, unknown>;
      } catch {
        setParamsError('Invalid JSON in Custom Parameters.');
        return;
      }
    }

    try {
      const target = chat || (await onCreateChatFirst());
      const { chat: updated } = await api.updateChat(target.id, {
        systemPrompt: systemDraft,
        modelParams: nextParams,
      });
      onChatUpdated(updated);
      setShowParamsModal(false);
    } catch (err) {
      setParamsError(err instanceof Error ? err.message : 'Unable to save parameters.');
    }
  };

  const resetParamsDraft = () => {
    setTempDraft('');
    setTopPDraft('');
    setTopKDraft('');
    setMaxTokensDraft('');
    setReasoningDraft('');
    setThinkingBudgetDraft('');
    setPresenceDraft('');
    setFrequencyDraft('');
    setSeedDraft('');
    setStopDraft('');
    setCustomJsonDraft('');
    setParamsError(null);
  };

  const handleRunMessageAction = async (msg: ChatMessage, fn: FunctionRecord) => {
    const key = `${msg.id}::${fn.id}`;
    setActionRunningKey(key);
    try {
      const res = await api.runActionFunction(fn.id, {
        content: msg.content,
        modelId: msg.modelId || chat?.modelId,
        chatId: chat?.id,
        messageId: msg.id,
      });
      setActionResults((prev) => ({
        ...prev,
        [msg.id]: {
          fnName: res.functionName,
          output: res.result,
          durationMs: res.durationMs,
        },
      }));
    } catch (err) {
      setActionResults((prev) => ({
        ...prev,
        [msg.id]: {
          fnName: fn.name,
          output: null,
          durationMs: 0,
          error: err instanceof Error ? err.message : 'Action failed.',
        },
      }));
    } finally {
      setActionRunningKey(null);
    }
  };

  const handleCopy = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore
    }
  };

  const exportMarkdown = () => {
    if (!chat || messages.length === 0) return;
    const lines = [
      `# ${chat.title}`,
      `Model: ${chat.modelId}`,
      '',
      ...messages.map((m) => `## ${m.role === 'user' ? 'User' : 'Assistant'}\n\n${m.content}\n`),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${chat.title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40) || 'chat'}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const sendMessage = async (overridePrompt?: string) => {
    const text = (overridePrompt ?? input).trim();
    if (!text || streaming || accessibleModels.length === 0) return;

    setError(null);
    setInput('');
    setStreaming(true);
    setStreamingContent('');
    setStreamingReasoning('');
    setStreamingCitations([]);
    setStreamingTools([]);

    try {
      const targetChat = chat || (await onCreateChatFirst());
      let accumulated = '';
      const liveCitations: RagCitation[] = [];
      const liveTools: ToolCallTrace[] = [];

      const activeModel = selectedModelEntry?.id || targetChat.modelId;
      const activeProvider = selectedModelEntry?.providerId || targetChat.providerId;

      await api.streamCompletion(
        targetChat.id,
        {
          message: text,
          modelId: activeModel,
          providerId: activeProvider,
          collectionIds: targetChat.collectionIds,
          toolIds: targetChat.toolIds,
          skillIds: targetChat.skillIds || [],
          modelParams: targetChat.modelParams || {},
          systemPrompt: targetChat.systemPrompt,
        },
        {
          onUserMessage: (userMsg, updatedTitle) => {
            onMessagesChange((prev) => [...prev, userMsg]);
            if (updatedTitle && updatedTitle !== targetChat.title) {
              onChatUpdated({ ...targetChat, title: updatedTitle });
            }
          },
          onCitations: (cits) => {
            liveCitations.push(...cits);
            setStreamingCitations([...liveCitations]);
          },
          onToolCall: (trace) => {
            liveTools.push(trace);
            setStreamingTools([...liveTools]);
          },
          onReasoning: (r) => {
            setStreamingReasoning(r);
          },
          onDelta: (delta) => {
            accumulated += delta;
            setStreamingContent(accumulated);
          },
          onDone: (assistantMsg) => {
            onMessagesChange((prev) => [...prev, assistantMsg]);
            setStreamingContent('');
            setStreamingReasoning('');
            setStreamingCitations([]);
            setStreamingTools([]);
          },
          onError: (errMsg) => {
            setError(errMsg);
          },
        }
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete request.');
    } finally {
      setStreaming(false);
    }
  };

  const renderReasoningBlock = (reasoning: string, key: string) => {
    if (!reasoning.trim()) return null;
    const isOpen = Boolean(expandedReasoning[key]);
    return (
      <div className="mb-3 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-zinc-900/70 text-xs">
        <button
          type="button"
          onClick={() => setExpandedReasoning((p) => ({ ...p, [key]: !p[key] }))}
          className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800/70 rounded-lg cursor-pointer"
        >
          <span className="flex items-center gap-2 font-medium">
            {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            <Brain className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>Reasoning Process</span>
          </span>
          <span className="font-mono text-[11px] text-slate-400">
            {reasoning.length} chars
          </span>
        </button>
        {isOpen && (
          <div className="px-3 pb-3 pt-1 border-t border-slate-200/80 dark:border-zinc-800 text-slate-600 dark:text-zinc-400 whitespace-pre-wrap leading-relaxed font-mono text-[11px] max-h-64 overflow-y-auto">
            {reasoning}
          </div>
        )}
      </div>
    );
  };

  const renderToolTraces = (traces: ToolCallTrace[], prefixKey: string) => {
    if (!traces || traces.length === 0) return null;
    return (
      <div className="mb-3 space-y-1.5">
        {traces.map((trace, i) => {
          const key = `${prefixKey}-${trace.id}-${i}`;
          const expanded = Boolean(expandedTraces[key]);
          return (
            <div
              key={key}
              className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900/80 text-xs"
            >
              <button
                type="button"
                onClick={() => setExpandedTraces((p) => ({ ...p, [key]: !p[key] }))}
                className="w-full flex items-center justify-between gap-3 px-3 py-2 text-left cursor-pointer hover:bg-slate-100 dark:hover:bg-zinc-800/70 rounded-lg"
              >
                <span className="flex items-center gap-2 font-mono text-slate-800 dark:text-zinc-200 truncate">
                  {expanded ? (
                    <ChevronDown className="w-3.5 h-3.5 shrink-0 text-slate-500" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 shrink-0 text-slate-500" />
                  )}
                  <Wrench className="w-3.5 h-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                  <span className="truncate">{trace.name}</span>
                </span>
                <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-zinc-400 shrink-0">
                  {trace.status === 'success' ? 'Completed' : 'Error'} · {trace.durationMs}ms
                </span>
              </button>
              {expanded && (
                <div className="px-3 pb-3 pt-1 border-t border-slate-200/80 dark:border-zinc-800 grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <p className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 mb-1">
                      Arguments
                    </p>
                    <pre className="p-2 rounded bg-white dark:bg-zinc-950 border border-slate-200/70 dark:border-zinc-800 overflow-x-auto text-[11px] font-mono text-slate-800 dark:text-zinc-200">
                      {JSON.stringify(trace.args, null, 2)}
                    </pre>
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 mb-1">
                      Output
                    </p>
                    <pre className="p-2 rounded bg-white dark:bg-zinc-950 border border-slate-200/70 dark:border-zinc-800 overflow-x-auto text-[11px] font-mono text-slate-800 dark:text-zinc-200">
                      {JSON.stringify(trace.result, null, 2)}
                    </pre>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  const renderCitations = (citations: RagCitation[], msgKey: string) => {
    if (!citations || citations.length === 0) return null;
    const isOpen = Boolean(expandedCitations[msgKey]);
    return (
      <div className="mt-3 pt-2.5 border-t border-slate-200/80 dark:border-zinc-800">
        <button
          type="button"
          onClick={() => setExpandedCitations((p) => ({ ...p, [msgKey]: !p[msgKey] }))}
          className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100 cursor-pointer"
        >
          {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          <BookOpen className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
          <span>
            {citations.length} knowledge {citations.length === 1 ? 'source' : 'sources'} retrieved
          </span>
        </button>
        {isOpen && (
          <div className="mt-2 space-y-2">
            {citations.map((cit, idx) => (
              <div
                key={`${cit.chunkId}-${idx}`}
                className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900/70 p-3 text-xs"
              >
                <div className="flex items-center justify-between gap-2 text-slate-700 dark:text-zinc-300 font-medium">
                  <span className="truncate">
                    [Source {idx + 1}] {cit.documentName} · {cit.collectionName}
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-zinc-400 shrink-0">
                    Chunk #{cit.chunkIndex + 1} · Score {(cit.score * 100).toFixed(0)}%
                  </span>
                </div>
                <p className="mt-1.5 text-slate-600 dark:text-zinc-400 leading-relaxed whitespace-pre-wrap">
                  {cit.excerpt}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-white dark:bg-zinc-950">
      {/* Contextual Chat Controls Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 sm:px-6 py-2.5 border-b border-slate-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-950">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <label htmlFor="chat-model-select" className="sr-only">
            Select AI Model
          </label>
          <select
            id="chat-model-select"
            value={selectedModelEntry ? modelOptionValue(selectedModelEntry) : ''}
            onChange={(e) => void handleModelChange(e.target.value)}
            disabled={accessibleModels.length === 0}
            className="max-w-[190px] sm:max-w-[270px] truncate rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 px-3 py-1.5 text-xs font-medium text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 cursor-pointer disabled:opacity-60"
          >
            {accessibleModels.length === 0 ? (
              <option value="">No authorized models</option>
            ) : (
              <>
                {profileModels.length > 0 && (
                  <optgroup label="Mapped Model Profiles (Knowledge + Tools + Skills)">
                    {profileModels.map((m) => (
                      <option key={`profile::${m.id}`} value={modelOptionValue(m)}>
                        {m.name} ({m.id})
                      </option>
                    ))}
                  </optgroup>
                )}
                {pipeModels.length > 0 && (
                  <optgroup label="OpenWebUI Python Pipe Functions">
                    {pipeModels.map((m) => (
                      <option key={`pipe::${m.id}`} value={modelOptionValue(m)}>
                        {m.name}
                      </option>
                    ))}
                  </optgroup>
                )}
                {baseModels.length > 0 && (
                  <optgroup label="Authorized Base Models">
                    {baseModels.map((m) => (
                      <option key={`base::${m.providerId}::${m.id}`} value={modelOptionValue(m)}>
                        {m.id} · {m.providerName}
                      </option>
                    ))}
                  </optgroup>
                )}
              </>
            )}
          </select>

          {/* Skills Selector */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setShowSkillsPicker((v) => !v);
                setShowRagPicker(false);
                setShowToolsPicker(false);
              }}
              aria-expanded={showSkillsPicker}
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                activeSkillIds.length > 0
                  ? 'border-blue-300 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-900'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>Skills</span>
              {activeSkillIds.length > 0 && (
                <span className="font-mono tabular-nums">({activeSkillIds.length})</span>
              )}
            </button>

            {showSkillsPicker && (
              <div className="absolute left-0 mt-1.5 w-72 z-30 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3 shadow-lg">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                    Attach Workspace Skills
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowSkillsPicker(false)}
                    aria-label="Close skills picker"
                    className="p-1 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                {enabledSkills.length === 0 ? (
                  <p className="text-xs text-slate-500 py-2">No enabled skills available.</p>
                ) : (
                  <div className="space-y-1 max-h-56 overflow-y-auto">
                    {enabledSkills.map((sk) => {
                      const checked = activeSkillIds.includes(sk.id);
                      return (
                        <label
                          key={sk.id}
                          className="flex items-start gap-2.5 rounded-lg px-2 py-1.5 hover:bg-slate-50 dark:hover:bg-zinc-800/70 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => void toggleSkill(sk.id)}
                            className="mt-0.5 rounded border-slate-300 text-blue-600"
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-slate-900 dark:text-zinc-100 truncate">
                              {sk.name}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-zinc-400 line-clamp-2">
                              {sk.description}
                            </p>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* RAG Knowledge Selector */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setShowRagPicker((v) => !v);
                setShowToolsPicker(false);
                setShowSkillsPicker(false);
              }}
              aria-expanded={showRagPicker}
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                activeCollectionIds.length > 0
                  ? 'border-blue-300 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-900'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5 shrink-0" />
              <span>Knowledge</span>
              {activeCollectionIds.length > 0 && (
                <span className="font-mono tabular-nums">({activeCollectionIds.length})</span>
              )}
            </button>

            {showRagPicker && (
              <div className="absolute left-0 mt-1.5 w-72 z-30 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3 shadow-lg">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                    Attach RAG Collections
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowRagPicker(false)}
                    aria-label="Close knowledge picker"
                    className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                {collections.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-zinc-400 py-2">
                    No collections yet. Create one in Knowledge Base.
                  </p>
                ) : (
                  <div className="space-y-1 max-h-56 overflow-y-auto">
                    {collections.map((col) => {
                      const checked = activeCollectionIds.includes(col.id);
                      return (
                        <label
                          key={col.id}
                          className="flex items-start gap-2.5 rounded-lg px-2 py-1.5 hover:bg-slate-50 dark:hover:bg-zinc-800/70 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => void toggleCollection(col.id)}
                            className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-slate-900 dark:text-zinc-100 truncate">
                              {col.name}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-zinc-400 tabular-nums">
                              {col.documentCount} docs · {col.chunkCount} chunks
                            </p>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Active Tools Selector */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setShowToolsPicker((v) => !v);
                setShowRagPicker(false);
                setShowSkillsPicker(false);
              }}
              aria-expanded={showToolsPicker}
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                activeToolIds.length > 0
                  ? 'border-blue-300 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-900'
              }`}
            >
              <Wrench className="w-3.5 h-3.5 shrink-0" />
              <span>Tools</span>
              {activeToolIds.length > 0 && (
                <span className="font-mono tabular-nums">({activeToolIds.length})</span>
              )}
            </button>

            {showToolsPicker && (
              <div className="absolute left-0 mt-1.5 w-72 z-30 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3 shadow-lg">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                    Enable Tool Calling
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowToolsPicker(false)}
                    aria-label="Close tools picker"
                    className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="space-y-1 max-h-56 overflow-y-auto">
                  {enabledTools.map((tool) => {
                    const checked = activeToolIds.includes(tool.id);
                    return (
                      <label
                        key={tool.id}
                        className="flex items-start gap-2.5 rounded-lg px-2 py-1.5 hover:bg-slate-50 dark:hover:bg-zinc-800/70 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => void toggleTool(tool.id)}
                          className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-mono font-medium text-slate-900 dark:text-zinc-100 truncate">
                            {tool.name}
                            {tool.kind === 'python' && (
                              <span className="text-blue-600 dark:text-blue-400 ml-1">[py]</span>
                            )}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-zinc-400 line-clamp-2">
                            {tool.description}
                          </p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowParamsModal(true)}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer ${
              activeParamCount > 0 || Boolean(chat?.systemPrompt)
                ? 'border-blue-300 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                : 'border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-900'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Parameters</span>
            {activeParamCount > 0 && (
              <span className="font-mono tabular-nums">({activeParamCount})</span>
            )}
          </button>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={exportMarkdown}
              aria-label="Export conversation as Markdown"
              className="flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-900 whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Export</span>
            </button>
          )}
        </div>
      </div>

      {/* Messages Viewport */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
        <div className="max-w-3xl mx-auto">
          {accessibleModels.length === 0 ? (
            <div className="py-16 text-center space-y-3">
              <Lock className="w-7 h-7 mx-auto text-slate-400" />
              <h1 className="font-display text-xl font-bold text-slate-900 dark:text-zinc-100">
                No AI models assigned to your account
              </h1>
              <p className="text-xs text-slate-500 dark:text-zinc-400 max-w-md mx-auto leading-relaxed">
                Model access is configured per user by your Host Administrator. Contact your admin
                to grant access to a base model or mapped workspace profile.
              </p>
            </div>
          ) : messages.length === 0 && !streaming ? (
            <div className="py-10 sm:py-16 space-y-8">
              <div className="space-y-2.5 text-center">
                <p className="text-xs font-semibold text-blue-600 dark:text-blue-400">
                  Arahint Intelligence (AI)
                </p>
                <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-950 dark:text-zinc-50 [text-wrap:balance]">
                  Intelligence, directed.
                </h1>
                <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400">
                  Think deeper. Automate everything. · {selectedModelEntry?.name || 'Model'}
                  {selectedModelEntry?.isProfile ? ` (${selectedModelEntry.baseModelId})` : ''} ·{' '}
                  {activeSkillIds.length} skills · {activeCollectionIds.length} RAG ·{' '}
                  {activeToolIds.length} tools
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {STARTER_PROMPTS.map((item) => (
                  <button
                    key={item.title}
                    type="button"
                    onClick={() => void sendMessage(item.prompt)}
                    className="text-left rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/60 hover:bg-slate-100/80 dark:hover:bg-zinc-800/80 p-4 transition-colors cursor-pointer"
                  >
                    <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                      {item.title}
                    </p>
                    <p className="mt-1.5 text-xs text-slate-600 dark:text-zinc-400 line-clamp-3 leading-relaxed">
                      {item.prompt}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              {messages.map((msg) => {
                const isUser = msg.role === 'user';
                const actionRes = actionResults[msg.id];
                return (
                  <article
                    key={msg.id}
                    className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                  >
                    {isUser ? (
                      <div className="max-w-[85%] rounded-2xl bg-slate-100 dark:bg-zinc-800/90 px-4 py-3 text-sm leading-relaxed text-slate-900 dark:text-zinc-100 whitespace-pre-wrap">
                        {msg.content}
                      </div>
                    ) : (
                      <div className="w-full space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-zinc-400 mb-1.5">
                          <span className="font-medium text-slate-700 dark:text-zinc-300">
                            {msg.modelId || chat?.modelId || 'Assistant'}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleCopy(msg.content, msg.id)}
                            aria-label="Copy response"
                            className="flex items-center gap-1 hover:text-slate-900 dark:hover:text-zinc-100 cursor-pointer"
                          >
                            {copiedId === msg.id ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                        </div>

                        {msg.reasoning && renderReasoningBlock(msg.reasoning, msg.id)}
                        {msg.toolCalls && renderToolTraces(msg.toolCalls, msg.id)}

                        <div className="chat-markdown text-sm text-slate-900 dark:text-zinc-100">
                          <ReactMarkdown
                            remarkPlugins={[remarkGfm]}
                            components={{
                              pre: ({ children }) => (
                                <pre className="my-3 overflow-x-auto rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-950 text-slate-100 p-3.5 text-xs font-mono leading-relaxed">
                                  {children}
                                </pre>
                              ),
                              code: ({ className, children, ...props }) => {
                                const isBlock = Boolean(className);
                                return isBlock ? (
                                  <code className={className} {...props}>
                                    {children}
                                  </code>
                                ) : (
                                  <code
                                    className="rounded bg-slate-100 dark:bg-zinc-800 px-1.5 py-0.5 text-[13px] font-mono text-slate-800 dark:text-zinc-200"
                                    {...props}
                                  >
                                    {children}
                                  </code>
                                );
                              },
                            }}
                          >
                            {msg.content}
                          </ReactMarkdown>
                        </div>

                        {msg.citations && renderCitations(msg.citations, msg.id)}

                        {/* Subtle Governance Meta + Interactive Python Action Buttons */}
                        {(msg.governanceMeta || actionFunctions.length > 0) && (
                          <div className="pt-2 mt-2 border-t border-slate-100 dark:border-zinc-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-zinc-400">
                            <div className="flex flex-wrap items-center gap-3 font-mono">
                              {typeof msg.governanceMeta?.totalTokens === 'number' && (
                                <span>{msg.governanceMeta.totalTokens.toLocaleString()} tok</span>
                              )}
                              {typeof msg.governanceMeta?.piiMaskedCount === 'number' &&
                                msg.governanceMeta.piiMaskedCount > 0 && (
                                  <span className="text-amber-600 dark:text-amber-400">
                                    {msg.governanceMeta.piiMaskedCount} PII masked
                                  </span>
                                )}
                              {msg.governanceMeta?.appliedSkills &&
                                msg.governanceMeta.appliedSkills.length > 0 && (
                                  <span>
                                    Skills: {msg.governanceMeta.appliedSkills.join(', ')}
                                  </span>
                                )}
                            </div>

                            {actionFunctions.length > 0 && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                {actionFunctions.map((fn) => {
                                  const key = `${msg.id}::${fn.id}`;
                                  const isRunning = actionRunningKey === key;
                                  return (
                                    <button
                                      key={fn.id}
                                      type="button"
                                      disabled={Boolean(actionRunningKey)}
                                      onClick={() => void handleRunMessageAction(msg, fn)}
                                      className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-zinc-700 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
                                    >
                                      <Play className="w-2.5 h-2.5 text-blue-600 dark:text-blue-400" />
                                      <span>{isRunning ? 'Running...' : fn.name}</span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}

                        {actionRes && (
                          <div className="mt-2 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 p-3 text-xs space-y-1">
                            <div className="flex items-center justify-between text-[11px] text-slate-500">
                              <span className="font-semibold text-slate-800 dark:text-zinc-200">
                                Action Output: {actionRes.fnName}
                              </span>
                              <span className="font-mono">{actionRes.durationMs}ms</span>
                            </div>
                            {actionRes.error ? (
                              <p className="text-red-600 dark:text-red-400">{actionRes.error}</p>
                            ) : (
                              <pre className="font-mono text-[11px] text-slate-800 dark:text-zinc-200 overflow-x-auto whitespace-pre-wrap">
                                {typeof actionRes.output === 'string'
                                  ? actionRes.output
                                  : JSON.stringify(actionRes.output, null, 2)}
                              </pre>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}

              {streaming && (
                <article className="w-full space-y-2">
                  <div className="text-xs font-medium text-slate-600 dark:text-zinc-400">
                    {selectedModelEntry?.id || 'Assistant'} · Generating...
                  </div>
                  {streamingReasoning && renderReasoningBlock(streamingReasoning, 'live')}
                  {streamingTools.length > 0 && renderToolTraces(streamingTools, 'live')}
                  {streamingContent ? (
                    <div className="chat-markdown text-sm text-slate-900 dark:text-zinc-100">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{streamingContent}</ReactMarkdown>
                    </div>
                  ) : (
                    <div className="h-5 w-40 rounded bg-slate-100 dark:bg-zinc-800 animate-pulse" />
                  )}
                  {streamingCitations.length > 0 && renderCitations(streamingCitations, 'live')}
                </article>
              )}

              {error && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-xs text-red-700 dark:text-red-300"
                >
                  {error}
                </div>
              )}

              <div ref={bottomRef} />
            </div>
          )}
        </div>
      </div>

      {/* Composer */}
      <div className="px-4 sm:px-6 pb-4 pt-2 border-t border-slate-100 dark:border-zinc-900 bg-white dark:bg-zinc-950">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage();
          }}
          className="max-w-3xl mx-auto"
        >
          <div className="flex items-end gap-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 focus-within:ring-2 focus-within:ring-blue-600/30 focus-within:border-blue-600 transition-colors">
            <label htmlFor="chat-composer" className="sr-only">
              Message prompt
            </label>
            <textarea
              id="chat-composer"
              rows={2}
              value={input}
              disabled={accessibleModels.length === 0}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void sendMessage();
                }
              }}
              placeholder={
                accessibleModels.length === 0
                  ? 'No authorized models assigned yet...'
                  : 'Send a message... (Shift+Enter for new line)'
              }
              className="flex-1 resize-none bg-transparent px-2.5 py-1.5 text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none max-h-48 disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={streaming || !input.trim() || accessibleModels.length === 0}
              aria-label="Send message"
              className="flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white px-3.5 py-2 text-xs font-medium transition-colors shrink-0 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Send</span>
            </button>
          </div>
        </form>
      </div>

      {/* Model Parameters & System Prompt Modal */}
      {showParamsModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="params-modal-title"
        >
          <div className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-zinc-800">
              <h2
                id="params-modal-title"
                className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100"
              >
                Model Parameters &amp; System Prompt
              </h2>
              <button
                type="button"
                onClick={() => setShowParamsModal(false)}
                aria-label="Close parameters dialog"
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {paramsError && (
              <div
                role="alert"
                className="mt-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-700 dark:text-red-300"
              >
                {paramsError}
              </div>
            )}

            <div className="mt-4 space-y-4">
              {/* Sampling & Reasoning Controls */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label htmlFor="param-temp" className="block text-[11px] font-medium mb-1">
                    Temperature (0–2)
                  </label>
                  <input
                    id="param-temp"
                    type="number"
                    step="0.1"
                    min={0}
                    max={2}
                    value={tempDraft}
                    onChange={(e) => setTempDraft(e.target.value)}
                    placeholder="0.7"
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="param-reasoning" className="block text-[11px] font-medium mb-1">
                    Reasoning Effort
                  </label>
                  <select
                    id="param-reasoning"
                    value={reasoningDraft}
                    onChange={(e) => setReasoningDraft(e.target.value as '' | ReasoningEffort)}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs"
                  >
                    <option value="">Provider Default</option>
                    <option value="off">Off</option>
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="param-think" className="block text-[11px] font-medium mb-1">
                    Thinking Budget
                  </label>
                  <input
                    id="param-think"
                    type="number"
                    min={0}
                    max={65536}
                    value={thinkingBudgetDraft}
                    onChange={(e) => setThinkingBudgetDraft(e.target.value)}
                    placeholder="4096"
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="param-maxtok" className="block text-[11px] font-medium mb-1">
                    Max Tokens
                  </label>
                  <input
                    id="param-maxtok"
                    type="number"
                    min={16}
                    max={128000}
                    value={maxTokensDraft}
                    onChange={(e) => setMaxTokensDraft(e.target.value)}
                    placeholder="4096"
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div>
                  <label htmlFor="param-topp" className="block text-[11px] font-medium mb-1">
                    Top P (0–1)
                  </label>
                  <input
                    id="param-topp"
                    type="number"
                    step="0.05"
                    min={0}
                    max={1}
                    value={topPDraft}
                    onChange={(e) => setTopPDraft(e.target.value)}
                    placeholder="0.95"
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="param-topk" className="block text-[11px] font-medium mb-1">
                    Top K
                  </label>
                  <input
                    id="param-topk"
                    type="number"
                    min={1}
                    max={500}
                    value={topKDraft}
                    onChange={(e) => setTopKDraft(e.target.value)}
                    placeholder="40"
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="param-pres" className="block text-[11px] font-medium mb-1">
                    Presence Pen.
                  </label>
                  <input
                    id="param-pres"
                    type="number"
                    step="0.1"
                    min={-2}
                    max={2}
                    value={presenceDraft}
                    onChange={(e) => setPresenceDraft(e.target.value)}
                    placeholder="0.0"
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="param-freq" className="block text-[11px] font-medium mb-1">
                    Freq. Penalty
                  </label>
                  <input
                    id="param-freq"
                    type="number"
                    step="0.1"
                    min={-2}
                    max={2}
                    value={frequencyDraft}
                    onChange={(e) => setFrequencyDraft(e.target.value)}
                    placeholder="0.0"
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="param-seed" className="block text-[11px] font-medium mb-1">
                    Seed
                  </label>
                  <input
                    id="param-seed"
                    type="number"
                    value={seedDraft}
                    onChange={(e) => setSeedDraft(e.target.value)}
                    placeholder="42"
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="param-stop" className="block text-[11px] font-medium mb-1">
                    Stop Sequences (comma separated)
                  </label>
                  <input
                    id="param-stop"
                    type="text"
                    value={stopDraft}
                    onChange={(e) => setStopDraft(e.target.value)}
                    placeholder="END, ###"
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="param-custom" className="block text-[11px] font-medium mb-1">
                    Custom Parameters (JSON pass-through)
                  </label>
                  <input
                    id="param-custom"
                    type="text"
                    value={customJsonDraft}
                    onChange={(e) => setCustomJsonDraft(e.target.value)}
                    placeholder='{"min_p": 0.05}'
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="param-system" className="block text-xs font-medium mb-1">
                  Conversation System Prompt
                </label>
                <textarea
                  id="param-system"
                  rows={4}
                  value={systemDraft}
                  onChange={(e) => setSystemDraft(e.target.value)}
                  placeholder="You are a senior full-stack engineer..."
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 p-3 text-xs text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
                />
              </div>

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={resetParamsDraft}
                  className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-zinc-200 underline cursor-pointer"
                >
                  Reset parameters
                </button>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowParamsModal(false)}
                    className="rounded-lg border border-slate-200 dark:border-zinc-700 px-4 py-2 text-xs font-medium text-slate-700 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-800 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void saveParamsAndSystem()}
                    className="rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 text-xs font-medium cursor-pointer"
                  >
                    Save Parameters
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
