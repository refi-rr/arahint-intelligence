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
  FileText,
  Loader2,
  Lock,
  Paperclip,
  Play,
  Send,
  SlidersHorizontal,
  Square,
  Wrench,
  X,
} from 'lucide-react';
import { api, type ChatStreamHandlers } from '../services/api';
import { ToolVisualEmbed } from './ToolVisualEmbed';
import { extractToolVisualOutputs, summarizeToolResultForJson } from '../utils/toolRichOutput';
import type {
  AccessibleModelEntry,
  ChatAttachment,
  ChatConversation,
  ChatJobSnapshot,
  ChatMessage,
  FunctionRecord,
  ModelParameters,
  RagCitation,
  ReasoningEffort,
  ToolCallTrace,
} from '../types';

interface ChatWorkspaceProps {
  chat: ChatConversation | null;
  messages: ChatMessage[];
  activeJob?: ChatJobSnapshot | null;
  failedJob?: ChatJobSnapshot | null;
  accessibleModels: AccessibleModelEntry[];
  actionFunctions: FunctionRecord[];
  onChatUpdated: (chat: ChatConversation) => void;
  onMessagesChange: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  onCreateChatFirst: () => Promise<ChatConversation>;
  onRunningJobChange?: (chatId: string, running: boolean, job?: ChatJobSnapshot | null) => void;
}

function formatAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const STARTER_PROMPTS = [
  {
    title: 'Ringkas panduan & dokumen tim',
    prompt:
      'Summarize how Arahint Intelligence (AI) manages model access, custom actions, and team accounts based on our documents.',
  },
  {
    title: 'Analisis tren angka otomatis',
    prompt:
      'Use the analyze_numeric_series tool on [12, 18, 25, 31, 44] with label "monthly_sales" and explain the summary in simple language.',
  },
  {
    title: 'Buat ringkasan laporan bisnis',
    prompt:
      'Buatkan format laporan mingguan singkat untuk memantau pertumbuhan omzet, pelanggan baru, dan tagihan yang jatuh tempo.',
  },
];

export const ChatWorkspace: React.FC<ChatWorkspaceProps> = ({
  chat,
  messages,
  activeJob = null,
  failedJob = null,
  accessibleModels,
  actionFunctions,
  onChatUpdated,
  onMessagesChange,
  onCreateChatFirst,
  onRunningJobChange,
}) => {
  const [input, setInput] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const [uploadingAttachments, setUploadingAttachments] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{ name: string; src: string } | null>(null);

  const [streaming, setStreaming] = useState(false);
  const [streamingJobId, setStreamingJobId] = useState<string | null>(null);
  const [stoppingJob, setStoppingJob] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [streamingReasoning, setStreamingReasoning] = useState('');
  const [streamingCitations, setStreamingCitations] = useState<RagCitation[]>([]);
  const [streamingTools, setStreamingTools] = useState<ToolCallTrace[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Modals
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
  const fileInputRef = useRef<HTMLInputElement>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const activeChatIdRef = useRef<string | null>(chat?.id || null);
  const prevChatIdRef = useRef<string | null>(chat?.id || null);
  const activeAttachedJobRef = useRef<string | null>(null);
  const activeStreamingChatIdRef = useRef<string | null>(null);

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

  const activeCollectionIds = selectedModelEntry?.isProfile
    ? selectedModelEntry.knowledgeIds
    : [];
  const activeToolIds = selectedModelEntry?.isProfile ? selectedModelEntry.toolIds : [];
  const activeSkillIds = selectedModelEntry?.isProfile
    ? selectedModelEntry.skillIds || []
    : [];
  const activeModelParams = chat?.modelParams || selectedModelEntry?.modelParams || {};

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
    const nextChatId = chat?.id || null;
    if (prevChatIdRef.current !== nextChatId) {
      prevChatIdRef.current = nextChatId;
      setError(null);
    }
    activeChatIdRef.current = nextChatId;
  }, [chat?.id]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, streamingContent, streamingTools.length]);

  useEffect(() => {
    if (!lightboxImage) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxImage(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxImage]);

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
    const { chat: updated } = await api.updateChat(target.id, {
      providerId: entry.providerId,
      modelId: entry.id,
      modelParams: entry.isProfile && entry.modelParams ? entry.modelParams : {},
    });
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

  const createStreamHandlers = (
    targetChatId: string,
    initialState?: {
      accumulated?: string;
      citations?: RagCitation[];
      tools?: ToolCallTrace[];
    }
  ): ChatStreamHandlers => {
    let accumulated = initialState?.accumulated || '';
    const liveCitations: RagCitation[] = [...(initialState?.citations || [])];
    const liveTools: ToolCallTrace[] = [...(initialState?.tools || [])];

    const recoverFromSnapshot = async () => {
      if (activeChatIdRef.current !== targetChatId) return;
      await new Promise((r) => setTimeout(r, 800));
      if (activeChatIdRef.current !== targetChatId) return;
      try {
        const res = await api.getChat(targetChatId);
        if (activeChatIdRef.current !== targetChatId) return;
        onChatUpdated(res.chat);
        onMessagesChange(res.messages);
        if (res.activeJob && res.activeJob.status === 'running') {
          setStreaming(true);
          setStreamingJobId(res.activeJob.id);
          setStreamingContent(res.activeJob.partialContent);
          setStreamingReasoning(res.activeJob.reasoning);
          setStreamingCitations(res.activeJob.citations);
          setStreamingTools(res.activeJob.toolCalls);
          activeStreamingChatIdRef.current = null;
          activeAttachedJobRef.current = null;
          onRunningJobChange?.(targetChatId, true, res.activeJob);
        } else {
          setStreaming(false);
          setStreamingJobId(null);
          setStreamingContent('');
          setStreamingReasoning('');
          setStreamingCitations([]);
          setStreamingTools([]);
          activeStreamingChatIdRef.current = null;
          activeAttachedJobRef.current = null;
          onRunningJobChange?.(targetChatId, false, null);
        }
      } catch {
        activeStreamingChatIdRef.current = null;
        setStreaming(false);
      }
    };

    return {
      onJobStarted: ({ jobId }) => {
        if (activeChatIdRef.current !== targetChatId) return;
        activeAttachedJobRef.current = jobId;
        setStreamingJobId(jobId);
        onRunningJobChange?.(targetChatId, true, {
          id: jobId,
          chatId: targetChatId,
          userId: '',
          modelId: '',
          status: 'running',
          partialContent: accumulated,
          reasoning: '',
          citations: liveCitations,
          toolCalls: liveTools,
          startedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          finishedAt: null,
        });
      },
      onSnapshot: (job) => {
        if (activeChatIdRef.current !== targetChatId) return;
        accumulated = job.partialContent || '';
        liveCitations.splice(0, liveCitations.length, ...(job.citations || []));
        liveTools.splice(0, liveTools.length, ...(job.toolCalls || []));
        setStreamingJobId(job.id);
        setStreamingContent(accumulated);
        setStreamingReasoning(job.reasoning || '');
        setStreamingCitations([...liveCitations]);
        setStreamingTools([...liveTools]);
      },
      onCitations: (cits) => {
        if (activeChatIdRef.current !== targetChatId) return;
        liveCitations.push(...cits);
        setStreamingCitations([...liveCitations]);
      },
      onToolCall: (trace) => {
        if (activeChatIdRef.current !== targetChatId) return;
        liveTools.push(trace);
        setStreamingTools([...liveTools]);
      },
      onReasoning: (r) => {
        if (activeChatIdRef.current !== targetChatId) return;
        setStreamingReasoning(r);
      },
      onDelta: (delta) => {
        if (activeChatIdRef.current !== targetChatId) return;
        accumulated += delta;
        setStreamingContent(accumulated);
      },
      onDone: (assistantMsg) => {
        onRunningJobChange?.(targetChatId, false, null);
        if (activeChatIdRef.current !== targetChatId) return;
        activeStreamingChatIdRef.current = null;
        activeAttachedJobRef.current = null;
        onMessagesChange((prev) =>
          prev.some((m) => m.id === assistantMsg.id) ? prev : [...prev, assistantMsg]
        );
        setStreaming(false);
        setStreamingJobId(null);
        setStreamingContent('');
        setStreamingReasoning('');
        setStreamingCitations([]);
        setStreamingTools([]);
      },
      onStopped: (payload) => {
        onRunningJobChange?.(targetChatId, false, null);
        if (activeChatIdRef.current !== targetChatId) return;
        activeStreamingChatIdRef.current = null;
        activeAttachedJobRef.current = null;
        if (payload?.message) {
          const savedMsg = payload.message;
          onMessagesChange((prev) =>
            prev.some((m) => m.id === savedMsg.id) ? prev : [...prev, savedMsg]
          );
        }
        setStreaming(false);
        setStreamingJobId(null);
        setStoppingJob(false);
        setStreamingContent('');
        setStreamingReasoning('');
        setStreamingCitations([]);
        setStreamingTools([]);
      },
      onError: (errMsg) => {
        onRunningJobChange?.(targetChatId, false, null);
        if (activeChatIdRef.current !== targetChatId) return;
        activeStreamingChatIdRef.current = null;
        activeAttachedJobRef.current = null;
        setError(errMsg);
        setStreaming(false);
        setStreamingJobId(null);
      },
      onStreamDisconnected: () => {
        void recoverFromSnapshot();
      },
    };
  };

  // Reset UI stream reader when switching chats & auto-reattach to any active background job
  useEffect(() => {
    if (!chat) {
      if (activeStreamingChatIdRef.current) return;
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      activeAttachedJobRef.current = null;
      setStreaming(false);
      setStreamingJobId(null);
      setStreamingContent('');
      setStreamingReasoning('');
      setStreamingCitations([]);
      setStreamingTools([]);
      return;
    }

    const isAlreadyStreamingThisChat =
      activeStreamingChatIdRef.current === chat.id &&
      Boolean(streamAbortRef.current && !streamAbortRef.current.signal.aborted);

    if (
      isAlreadyStreamingThisChat &&
      (!activeJob ||
        activeAttachedJobRef.current === null ||
        activeAttachedJobRef.current === activeJob.id)
    ) {
      return;
    }

    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    activeStreamingChatIdRef.current = null;
    activeAttachedJobRef.current = null;

    if (!activeJob || activeJob.chatId !== chat.id || activeJob.status !== 'running') {
      setStreaming(false);
      setStreamingJobId(null);
      setStreamingContent('');
      setStreamingReasoning('');
      setStreamingCitations([]);
      setStreamingTools([]);
      if (failedJob && failedJob.chatId === chat.id && failedJob.status === 'failed' && failedJob.errorMessage) {
        setError(failedJob.errorMessage);
      }
      return;
    }

    const controller = new AbortController();
    streamAbortRef.current = controller;
    activeStreamingChatIdRef.current = chat.id;
    activeAttachedJobRef.current = activeJob.id;
    setError(null);
    setStreaming(true);
    setStreamingJobId(activeJob.id);
    setStreamingContent(activeJob.partialContent || '');
    setStreamingReasoning(activeJob.reasoning || '');
    setStreamingCitations(activeJob.citations || []);
    setStreamingTools(activeJob.toolCalls || []);

    const handlers = createStreamHandlers(chat.id, {
      accumulated: activeJob.partialContent || '',
      citations: activeJob.citations || [],
      tools: activeJob.toolCalls || [],
    });

    void api.attachChatJobStream(chat.id, activeJob.id, handlers, controller.signal);

    return () => {
      if (activeAttachedJobRef.current === activeJob.id) {
        activeStreamingChatIdRef.current = null;
        activeAttachedJobRef.current = null;
      }
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat?.id, activeJob?.id, activeJob?.status, failedJob?.id, failedJob?.errorMessage]);

  const handleFilesSelected = async (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const remainingSlots = Math.max(0, 5 - pendingAttachments.length);
    if (remainingSlots === 0) {
      setError('Maximum 5 attachments per message.');
      return;
    }

    const batch = incoming.slice(0, remainingSlots);
    setUploadingAttachments(true);
    setError(null);
    try {
      const res = await api.uploadChatAttachments(batch);
      setPendingAttachments((prev) => [...prev, ...res.attachments].slice(0, 5));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to upload attachment(s).');
    } finally {
      setUploadingAttachments(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleStopGeneration = async () => {
    if (!chat || !streamingJobId || stoppingJob) return;
    setStoppingJob(true);
    try {
      const res = await api.stopChatJob(chat.id, streamingJobId);
      activeStreamingChatIdRef.current = null;
      activeAttachedJobRef.current = null;
      streamAbortRef.current?.abort();
      onRunningJobChange?.(chat.id, false, null);
      if (res.savedMessage) {
        const savedMsg = res.savedMessage;
        onMessagesChange((prev) =>
          prev.some((m) => m.id === savedMsg.id) ? prev : [...prev, savedMsg]
        );
      }
      setStreaming(false);
      setStreamingJobId(null);
      setStreamingContent('');
      setStreamingReasoning('');
      setStreamingCitations([]);
      setStreamingTools([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to stop generation.');
    } finally {
      setStoppingJob(false);
    }
  };

  const sendMessage = async (overridePrompt?: string) => {
    const text = (overridePrompt ?? input).trim();
    const attachmentsToSend = overridePrompt ? [] : pendingAttachments;
    if (
      (!text && attachmentsToSend.length === 0) ||
      streaming ||
      uploadingAttachments ||
      accessibleModels.length === 0
    ) {
      return;
    }

    setError(null);
    if (!overridePrompt) {
      setInput('');
      setPendingAttachments([]);
    }
    setStreaming(true);
    setStreamingJobId(null);
    setStreamingContent('');
    setStreamingReasoning('');
    setStreamingCitations([]);
    setStreamingTools([]);

    try {
      const targetChat = chat || (await onCreateChatFirst());
      activeChatIdRef.current = targetChat.id;
      activeStreamingChatIdRef.current = targetChat.id;
      activeAttachedJobRef.current = null;
      const activeModel = selectedModelEntry?.id || targetChat.modelId;
      const activeProvider = selectedModelEntry?.providerId || targetChat.providerId;

      streamAbortRef.current?.abort();
      const controller = new AbortController();
      streamAbortRef.current = controller;

      const baseHandlers = createStreamHandlers(targetChat.id);
      await api.streamCompletion(
        targetChat.id,
        {
          message: text,
          attachments: attachmentsToSend,
          modelId: activeModel,
          providerId: activeProvider,
          modelParams: targetChat.modelParams || {},
          systemPrompt: targetChat.systemPrompt,
        },
        {
          ...baseHandlers,
          onUserMessage: (userMsg, updatedTitle) => {
            if (activeChatIdRef.current !== targetChat.id) return;
            onMessagesChange((prev) =>
              prev.some((m) => m.id === userMsg.id) ? prev : [...prev, userMsg]
            );
            if (updatedTitle && updatedTitle !== targetChat.title) {
              onChatUpdated({ ...targetChat, title: updatedTitle });
            }
          },
        },
        controller.signal
      );
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) {
        activeStreamingChatIdRef.current = null;
        activeAttachedJobRef.current = null;
        setError(err instanceof Error ? err.message : 'Unable to complete request.');
        setStreaming(false);
      }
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
      <div className="mb-3 space-y-2.5">
        {traces.map((trace, i) => {
          const key = `${prefixKey}-${trace.id}-${i}`;
          const expanded = Boolean(expandedTraces[key]);
          const visuals = extractToolVisualOutputs(trace.result, trace.name);
          const displayResult = visuals.length > 0 ? summarizeToolResultForJson(trace.result) : trace.result;
          return (
            <div key={key}>
              <div className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900/80 text-xs">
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
                    {visuals.length > 0 && (
                      <span className="text-[10px] font-sans font-medium text-indigo-600 dark:text-indigo-400 shrink-0">
                        · Chart rendered
                      </span>
                    )}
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
                        {JSON.stringify(displayResult, null, 2)}
                      </pre>
                    </div>
                  </div>
                )}
              </div>
              {visuals.length > 0 && <ToolVisualEmbed visuals={visuals} />}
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
    <div
      className="flex-1 flex flex-col min-h-0 bg-white dark:bg-zinc-950 relative"
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault();
          setIsDraggingFiles(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) {
          setIsDraggingFiles(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDraggingFiles(false);
        if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
          void handleFilesSelected(e.dataTransfer.files);
        }
      }}
    >
      {isDraggingFiles && (
        <div className="absolute inset-3 z-30 rounded-xl border-2 border-dashed border-blue-500 bg-blue-50/90 dark:bg-blue-950/80 flex items-center justify-center pointer-events-none">
          <div className="text-center space-y-1">
            <Paperclip className="w-6 h-6 mx-auto text-blue-600 dark:text-blue-400" />
            <p className="text-sm font-medium text-blue-900 dark:text-blue-100">
              Drop files or images to attach to this message
            </p>
          </div>
        </div>
      )}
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
                  <optgroup label="Custom AI Assistants (Documents + Actions + Guides)">
                    {profileModels.map((m) => (
                      <option key={`profile::${m.id}`} value={modelOptionValue(m)}>
                        {m.name} ({m.id})
                      </option>
                    ))}
                  </optgroup>
                )}
                {pipeModels.length > 0 && (
                  <optgroup label="Custom AI Workflows">
                    {pipeModels.map((m) => (
                      <option key={`pipe::${m.id}`} value={modelOptionValue(m)}>
                        {m.name}
                      </option>
                    ))}
                  </optgroup>
                )}
                {baseModels.length > 0 && (
                  <optgroup label="Standard AI Models">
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

          {selectedModelEntry?.isProfile &&
            (activeCollectionIds.length > 0 || activeToolIds.length > 0 || activeSkillIds.length > 0) && (
              <span className="hidden md:inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400 pl-1 truncate">
                Model preset: {activeCollectionIds.length} docs · {activeToolIds.length} tools
                {activeSkillIds.length > 0 ? ` · ${activeSkillIds.length} guides` : ''}
              </span>
            )}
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
            <span className="hidden sm:inline">Reply Settings</span>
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
                  {selectedModelEntry?.isProfile
                    ? ` (${selectedModelEntry.baseModelId}) · ${activeCollectionIds.length} docs · ${activeToolIds.length} tools`
                    : ''}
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
                      <div className="max-w-[85%] space-y-2">
                        {msg.attachments && msg.attachments.length > 0 && (
                          <div className="flex flex-wrap justify-end gap-2">
                            {msg.attachments.map((att) =>
                              att.kind === 'image' && att.dataUrl ? (
                                <button
                                  key={att.id}
                                  type="button"
                                  onClick={() =>
                                    setLightboxImage({ name: att.name, src: att.dataUrl! })
                                  }
                                  aria-label={`Preview attached image ${att.name}`}
                                  className="group relative overflow-hidden rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-100 dark:bg-zinc-900 p-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                                >
                                  <img
                                    src={att.dataUrl}
                                    alt={att.name}
                                    referrerPolicy="no-referrer"
                                    className="min-w-[72px] min-h-[56px] max-w-[260px] max-h-52 rounded-lg object-contain block transition-transform duration-150 group-hover:scale-[1.02]"
                                  />
                                </button>
                              ) : (
                                <div
                                  key={att.id}
                                  className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-900 px-3 py-2 text-xs text-slate-700 dark:text-zinc-200"
                                >
                                  <FileText className="w-4 h-4 shrink-0 text-blue-600 dark:text-blue-400" />
                                  <div className="min-w-0">
                                    <p className="font-medium truncate max-w-[180px]">{att.name}</p>
                                    <p className="text-[11px] text-slate-500 dark:text-zinc-400 font-mono tabular-nums">
                                      {formatAttachmentBytes(att.sizeBytes)}
                                      {att.truncated ? ' · truncated' : ''}
                                    </p>
                                  </div>
                                </div>
                              )
                            )}
                          </div>
                        )}
                        {msg.content && (
                          <div className="rounded-2xl bg-slate-100 dark:bg-zinc-800/90 px-4 py-3 text-sm leading-relaxed text-slate-900 dark:text-zinc-100 whitespace-pre-wrap">
                            {msg.content}
                          </div>
                        )}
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

                        {actionRes && (() => {
                          const actionVisuals = actionRes.error
                            ? []
                            : extractToolVisualOutputs(actionRes.output, actionRes.fnName);
                          const summarizedOutput =
                            actionVisuals.length > 0
                              ? summarizeToolResultForJson(actionRes.output)
                              : actionRes.output;
                          return (
                            <div className="mt-2 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 p-3 text-xs space-y-2">
                              <div className="flex items-center justify-between text-[11px] text-slate-500">
                                <span className="font-semibold text-slate-800 dark:text-zinc-200">
                                  Action Output: {actionRes.fnName}
                                </span>
                                <span className="font-mono">{actionRes.durationMs}ms</span>
                              </div>
                              {actionRes.error ? (
                                <p className="text-red-600 dark:text-red-400">{actionRes.error}</p>
                              ) : (
                                <>
                                  {actionVisuals.length > 0 && (
                                    <ToolVisualEmbed visuals={actionVisuals} />
                                  )}
                                  <pre className="font-mono text-[11px] text-slate-800 dark:text-zinc-200 overflow-x-auto whitespace-pre-wrap">
                                    {typeof summarizedOutput === 'string'
                                      ? summarizedOutput
                                      : JSON.stringify(summarizedOutput, null, 2)}
                                  </pre>
                                </>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    )}
                  </article>
                );
              })}

              {streaming && (
                <article className="w-full space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-zinc-400">
                    <span className="inline-flex items-center gap-2 font-medium">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600 dark:text-blue-400" />
                      <span>
                        {selectedModelEntry?.id || 'Assistant'} · Running in background — safe to
                        close or reload
                      </span>
                    </span>
                    {streamingJobId && (
                      <button
                        type="button"
                        onClick={() => void handleStopGeneration()}
                        disabled={stoppingJob}
                        aria-label="Stop generating response"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-1 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
                      >
                        <Square className="w-3 h-3 fill-current" />
                        <span>{stoppingJob ? 'Stopping...' : 'Stop'}</span>
                      </button>
                    )}
                  </div>
                  {streamingReasoning && renderReasoningBlock(streamingReasoning, 'live')}
                  {streamingTools.length > 0 && renderToolTraces(streamingTools, 'live')}
                  {streamingContent ? (
                    <div className="chat-markdown text-sm text-slate-900 dark:text-zinc-100">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{streamingContent}</ReactMarkdown>
                    </div>
                  ) : (
                    <div className="h-5 w-40 rounded bg-slate-100 dark:bg-zinc-800" />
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
          className="max-w-3xl mx-auto space-y-2"
        >
          {(pendingAttachments.length > 0 || uploadingAttachments) && (
            <div className="flex flex-wrap items-center gap-2">
              {pendingAttachments.map((att) =>
                att.kind === 'image' && att.dataUrl ? (
                  <div
                    key={att.id}
                    className="relative group flex items-center gap-2 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 p-1.5 pr-7"
                  >
                    <img
                      src={att.dataUrl}
                      alt={att.name}
                      referrerPolicy="no-referrer"
                      className="w-10 h-10 rounded-lg object-cover shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-slate-800 dark:text-zinc-200 truncate max-w-[140px]">
                        {att.name}
                      </p>
                      <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                        {formatAttachmentBytes(att.sizeBytes)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setPendingAttachments((prev) => prev.filter((item) => item.id !== att.id))
                      }
                      aria-label={`Remove ${att.name}`}
                      className="absolute top-1.5 right-1.5 p-1 rounded-md text-slate-400 hover:text-slate-800 dark:hover:text-zinc-100 hover:bg-slate-200/70 dark:hover:bg-zinc-800 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div
                    key={att.id}
                    className="relative flex items-center gap-2 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 px-3 py-2 pr-8"
                  >
                    <FileText className="w-4 h-4 shrink-0 text-blue-600 dark:text-blue-400" />
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-slate-800 dark:text-zinc-200 truncate max-w-[160px]">
                        {att.name}
                      </p>
                      <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                        {formatAttachmentBytes(att.sizeBytes)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setPendingAttachments((prev) => prev.filter((item) => item.id !== att.id))
                      }
                      aria-label={`Remove ${att.name}`}
                      className="absolute top-2 right-1.5 p-1 rounded-md text-slate-400 hover:text-slate-800 dark:hover:text-zinc-100 hover:bg-slate-200/70 dark:hover:bg-zinc-800 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )
              )}
              {uploadingAttachments && (
                <div className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-zinc-400 px-2 py-1">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600 dark:text-blue-400" />
                  <span>Processing attachments...</span>
                </div>
              )}
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/*,.pdf,.txt,.md,.csv,.tsv,.json,.jsonl,.yaml,.yml,.xml,.html,.css,.js,.jsx,.ts,.tsx,.py,.sql,.log,.docx,.xlsx,.svg"
            onChange={(e) => {
              if (e.target.files) void handleFilesSelected(e.target.files);
            }}
            className="hidden"
            aria-label="Upload files or images"
          />

          <div className="flex items-end gap-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 focus-within:ring-2 focus-within:ring-blue-600/30 focus-within:border-blue-600 transition-colors">
            <button
              type="button"
              disabled={
                streaming ||
                uploadingAttachments ||
                accessibleModels.length === 0 ||
                pendingAttachments.length >= 5
              }
              onClick={() => fileInputRef.current?.click()}
              aria-label="Attach files or images"
              title="Attach files or images (PDF, DOCX, XLSX, CSV, code, PNG, JPG, WebP)"
              className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100 hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-40 transition-colors shrink-0 cursor-pointer"
            >
              <Paperclip className="w-4 h-4" />
            </button>
            <label htmlFor="chat-composer" className="sr-only">
              Message prompt
            </label>
            <textarea
              id="chat-composer"
              rows={2}
              value={input}
              disabled={accessibleModels.length === 0}
              onChange={(e) => setInput(e.target.value)}
              onPaste={(e) => {
                const files = e.clipboardData?.files;
                if (files && files.length > 0) {
                  e.preventDefault();
                  void handleFilesSelected(files);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void sendMessage();
                }
              }}
              placeholder={
                accessibleModels.length === 0
                  ? 'No authorized models assigned yet...'
                  : 'Send a message, or attach / paste files & images... (Shift+Enter for new line)'
              }
              className="flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none max-h-48 disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={
                streaming ||
                uploadingAttachments ||
                (!input.trim() && pendingAttachments.length === 0) ||
                accessibleModels.length === 0
              }
              aria-label="Send message"
              className="min-h-[40px] flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white px-4 py-2 text-xs font-medium transition-colors shrink-0 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Send</span>
            </button>
          </div>
        </form>
      </div>

      {/* Image Lightbox Modal */}
      {lightboxImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${lightboxImage.name}`}
          onClick={() => setLightboxImage(null)}
        >
          <div
            className="relative max-w-4xl max-h-[90vh] flex flex-col items-center gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between w-full text-xs text-slate-200 px-1">
              <span className="truncate font-medium">{lightboxImage.name}</span>
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                aria-label="Close image preview"
                className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <img
              src={lightboxImage.src}
              alt={lightboxImage.name}
              referrerPolicy="no-referrer"
              className="max-w-full max-h-[82vh] rounded-xl object-contain border border-slate-700 bg-slate-900"
            />
          </div>
        </div>
      )}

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
