import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  CheckCircle2,
  Clock,
  Code2,
  GitBranch,
  Globe,
  History,
  Maximize2,
  Play,
  Plus,
  Save,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Webhook,
  Workflow,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { api } from '../services/api';
import type {
  AccessibleModelEntry,
  KnowledgeCollection,
  SkillRecord,
  WorkflowEdge,
  WorkflowEdgeHandle,
  WorkflowExecutionRecord,
  WorkflowExecutionSummary,
  WorkflowNode,
  WorkflowNodeRun,
  WorkflowNodeType,
  WorkflowRecord,
  WorkflowSummary,
  WorkflowTemplateSummary,
} from '../types';
import { WorkflowNodeInspector } from './WorkflowNodeInspector';
import {
  NODE_CATALOG,
  NODE_CATEGORIES,
  NODE_HEIGHT,
  NODE_WIDTH,
  computeBezierEdge,
  getCatalogEntry,
  getInputPortPosition,
  getOutputPortPosition,
} from './workflowNodes';

interface WorkflowsManagerProps {
  accessibleModels: AccessibleModelEntry[];
  collections: KnowledgeCollection[];
  skills: SkillRecord[];
}

function renderNodeIcon(type: WorkflowNodeType) {
  const cls = 'w-4 h-4 shrink-0';
  switch (type) {
    case 'webhook_trigger':
      return <Webhook className={cls} />;
    case 'schedule_trigger':
      return <Clock className={cls} />;
    case 'manual_trigger':
    case 'chat_event_trigger':
      return <Play className={cls} />;
    case 'ai_agent':
      return <Bot className={cls} />;
    case 'rag_search':
      return <Search className={cls} />;
    case 'pii_guardrail':
      return <ShieldCheck className={cls} />;
    case 'ai_classifier':
      return <Sparkles className={cls} />;
    case 'if_condition':
    case 'switch_router':
    case 'merge_delay':
      return <GitBranch className={cls} />;
    case 'python_code':
      return <Code2 className={cls} />;
    case 'http_request':
      return <Globe className={cls} />;
    case 'set_fields':
      return <SlidersHorizontal className={cls} />;
    case 'respond_output':
      return <Send className={cls} />;
    default:
      return <Workflow className={cls} />;
  }
}

function toWorkflowSummary(wf: WorkflowRecord, executionCount = 0): WorkflowSummary {
  return {
    id: wf.id,
    ownerId: wf.ownerId,
    tenantId: wf.tenantId,
    name: wf.name,
    description: wf.description,
    status: wf.status,
    webhookSlug: wf.webhookSlug,
    scheduleMinutes: wf.scheduleMinutes,
    nodeCount: wf.nodes.length,
    executionCount: wf.executionCount ?? executionCount,
    lastRunAt: wf.lastRunAt,
    createdAt: wf.createdAt,
    updatedAt: wf.updatedAt,
  };
}

function toExecutionSummary(ex: WorkflowExecutionRecord): WorkflowExecutionSummary {
  return {
    id: ex.id,
    workflowId: ex.workflowId,
    workflowName: ex.workflowName,
    triggeredBy: ex.triggeredBy,
    triggerMode: ex.triggerMode,
    status: ex.status,
    errorMessage: ex.errorMessage,
    durationMs: ex.durationMs,
    startedAt: ex.startedAt,
    finishedAt: ex.finishedAt,
  };
}

export const WorkflowsManager: React.FC<WorkflowsManagerProps> = ({
  accessibleModels,
  collections,
  skills,
}) => {
  const [workflows, setWorkflows] = useState<WorkflowSummary[]>([]);
  const [templates, setTemplates] = useState<WorkflowTemplateSummary[]>([]);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string>('');
  const [draft, setDraft] = useState<WorkflowRecord | null>(null);
  const [dirty, setDirty] = useState(false);

  const workflowCacheRef = useRef<Map<string, WorkflowRecord>>(new Map());
  const executionDetailCacheRef = useRef<Map<string, WorkflowExecutionRecord>>(new Map());

  const [viewMode, setViewMode] = useState<'canvas' | 'executions'>('canvas');
  const [executions, setExecutions] = useState<WorkflowExecutionSummary[]>([]);
  const [executionsLoaded, setExecutionsLoaded] = useState(false);
  const [loadingExecutions, setLoadingExecutions] = useState(false);
  const [loadingWorkflow, setLoadingWorkflow] = useState(false);
  const [loadingExecutionId, setLoadingExecutionId] = useState<string | null>(null);
  const [totalExecutionCount, setTotalExecutionCount] = useState<number>(0);
  const [activeExecution, setActiveExecution] = useState<WorkflowExecutionRecord | null>(null);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [showNewModal, setShowNewModal] = useState(false);
  const [newWfName, setNewWfName] = useState('');

  // Interactive Canvas Pan, Zoom, Drag, & Port Wiring
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 32, y: 32 });
  const [zoom, setZoom] = useState<number>(0.85);
  const [draggingNode, setDraggingNode] = useState<{
    id: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const [panning, setPanning] = useState<{
    startClientX: number;
    startClientY: number;
    origPanX: number;
    origPanY: number;
  } | null>(null);
  const [connectingFrom, setConnectingFrom] = useState<{
    nodeId: string;
    nodeLabel: string;
    handle: WorkflowEdgeHandle;
  } | null>(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  const fitNodesToCanvas = useCallback((nodes: WorkflowNode[]) => {
    if (!nodes || nodes.length === 0) {
      setPan({ x: 32, y: 32 });
      setZoom(0.85);
      return;
    }
    const minX = Math.min(...nodes.map((n) => n.position.x));
    const minY = Math.min(...nodes.map((n) => n.position.y));
    const maxX = Math.max(...nodes.map((n) => n.position.x + NODE_WIDTH));
    const maxY = Math.max(...nodes.map((n) => n.position.y + NODE_HEIGHT));
    const graphW = Math.max(maxX - minX, NODE_WIDTH);
    const graphH = Math.max(maxY - minY, NODE_HEIGHT);

    const rect = canvasRef.current?.getBoundingClientRect();
    const viewW = rect && rect.width > 120 ? rect.width : 860;
    const viewH = rect && rect.height > 120 ? rect.height : 560;
    const padX = 36;
    const padY = 48;

    const scaleX = (viewW - padX * 2) / graphW;
    const scaleY = (viewH - padY * 2) / graphH;
    const nextZoom = Math.min(Math.max(Math.min(scaleX, scaleY), 0.36), 0.95);
    const nextPanX = Math.round((viewW - graphW * nextZoom) / 2 - minX * nextZoom);
    const nextPanY = Math.round(Math.max(36, (viewH - graphH * nextZoom) / 2 - minY * nextZoom - 28));
    setZoom(Number(nextZoom.toFixed(2)));
    setPan({ x: nextPanX, y: nextPanY });
  }, []);

  const loadInitialStudio = useCallback(async (preferredId?: string) => {
    setLoading(true);
    setBannerError(null);
    try {
      const res = await api.listWorkflowsSummary(preferredId);
      setWorkflows(res.workflows);
      setTemplates(res.templates);
      setTotalExecutionCount(res.totalExecutionCount);

      if (res.initialWorkflow) {
        workflowCacheRef.current.set(res.initialWorkflow.id, res.initialWorkflow);
        setSelectedWorkflowId(res.initialWorkflow.id);
        setDraft(structuredClone(res.initialWorkflow));
        setDirty(false);
        requestAnimationFrame(() => fitNodesToCanvas(res.initialWorkflow!.nodes));
      } else {
        setSelectedWorkflowId('');
        setDraft(null);
        setDirty(false);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Unable to load workflows.');
    } finally {
      setLoading(false);
    }
  }, [fitNodesToCanvas]);

  const loadExecutionLogs = useCallback(async () => {
    setLoadingExecutions(true);
    setBannerError(null);
    try {
      const res = await api.listWorkflowExecutionsSummary(undefined, 40);
      setExecutions(res.executions);
      setExecutionsLoaded(true);
      setTotalExecutionCount((prev) => Math.max(prev, res.executions.length));
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Unable to load execution logs.');
    } finally {
      setLoadingExecutions(false);
    }
  }, []);

  useEffect(() => {
    void loadInitialStudio();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Lazy-load execution logs ONLY when the user opens the Executions tab
  useEffect(() => {
    if (viewMode === 'executions' && !executionsLoaded && !loadingExecutions) {
      void loadExecutionLogs();
    }
  }, [viewMode, executionsLoaded, loadingExecutions, loadExecutionLogs]);

  const inspectorOpen = Boolean(selectedNodeId);
  useEffect(() => {
    if (!draft || viewMode !== 'canvas') return;
    const raf = requestAnimationFrame(() => fitNodesToCanvas(draft.nodes));
    return () => cancelAnimationFrame(raf);
    // Re-fit only when inspector panel opens/closes or switching back to canvas
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inspectorOpen, viewMode]);

  const selectWorkflow = useCallback(
    async (id: string, preserveActiveExecution = false) => {
      if (!id) return;
      setSelectedWorkflowId(id);
      setSelectedNodeId(null);
      if (!preserveActiveExecution) {
        setActiveExecution(null);
      }
      setConnectingFrom(null);
      setDirty(false);
      setBannerError(null);
      setBannerSuccess(null);

      const cached = workflowCacheRef.current.get(id);
      if (cached) {
        setDraft(structuredClone(cached));
        requestAnimationFrame(() => fitNodesToCanvas(cached.nodes));
        return;
      }

      setLoadingWorkflow(true);
      try {
        const res = await api.getWorkflow(id, { includeExecutions: false });
        workflowCacheRef.current.set(res.workflow.id, res.workflow);
        setDraft(structuredClone(res.workflow));
        requestAnimationFrame(() => fitNodesToCanvas(res.workflow.nodes));
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : 'Unable to load workflow.');
      } finally {
        setLoadingWorkflow(false);
      }
    },
    [fitNodesToCanvas]
  );

  const handleInspectExecution = async (summary: WorkflowExecutionSummary) => {
    setBannerError(null);
    setLoadingExecutionId(summary.id);
    try {
      let detail = executionDetailCacheRef.current.get(summary.id);
      if (!detail) {
        const res = await api.getWorkflowExecutionDetail(summary.id);
        detail = res.execution;
        executionDetailCacheRef.current.set(detail.id, detail);
      }
      await selectWorkflow(summary.workflowId, true);
      setActiveExecution(detail);
      setViewMode('canvas');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Unable to load execution details.');
    } finally {
      setLoadingExecutionId(null);
    }
  };

  // Global pointer listeners for node dragging & canvas panning
  useEffect(() => {
    if (!draggingNode && !panning) return;
    const handleMove = (e: PointerEvent) => {
      if (draggingNode) {
        const dx = (e.clientX - draggingNode.startClientX) / zoom;
        const dy = (e.clientY - draggingNode.startClientY) / zoom;
        const nextX = Math.round((draggingNode.origX + dx) / 10) * 10;
        const nextY = Math.round((draggingNode.origY + dy) / 10) * 10;
        setDraft((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            nodes: prev.nodes.map((n) =>
              n.id === draggingNode.id ? { ...n, position: { x: nextX, y: nextY } } : n
            ),
          };
        });
        setDirty(true);
      } else if (panning) {
        setPan({
          x: panning.origPanX + (e.clientX - panning.startClientX),
          y: panning.origPanY + (e.clientY - panning.startClientY),
        });
      }
    };
    const handleUp = () => {
      setDraggingNode(null);
      setPanning(null);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
  }, [draggingNode, panning, zoom]);

  const handleAddNode = (type: WorkflowNodeType) => {
    if (!draft) return;
    const cat = getCatalogEntry(type);
    const id = `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const maxRight = draft.nodes.reduce((m, n) => Math.max(m, n.position.x), 40);
    const baseY = selectedNodeId
      ? (draft.nodes.find((n) => n.id === selectedNodeId)?.position.y ?? 160)
      : 160;
    const newNode: WorkflowNode = {
      id,
      type,
      label: cat.label,
      position: { x: maxRight + 260, y: baseY },
      config: cat.defaultConfig(),
    };
    setDraft((prev) => (prev ? { ...prev, nodes: [...prev.nodes, newNode] } : prev));
    setSelectedNodeId(id);
    setDirty(true);
  };

  const handleUpdateNode = (nodeId: string, patch: Partial<WorkflowNode>) => {
    setDraft((prev) =>
      prev
        ? { ...prev, nodes: prev.nodes.map((n) => (n.id === nodeId ? { ...n, ...patch } : n)) }
        : prev
    );
    setDirty(true);
  };

  const handleUpdateNodeConfig = (nodeId: string, patch: Record<string, unknown>) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            nodes: prev.nodes.map((n) =>
              n.id === nodeId ? { ...n, config: { ...n.config, ...patch } } : n
            ),
          }
        : prev
    );
    setDirty(true);
  };

  const handleUpdateWorkflowMeta = (
    patch: Partial<{ name: string; status: 'active' | 'draft'; scheduleMinutes: number; webhookSecret: string }>
  ) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
    setDirty(true);
  };

  const handleAddEdge = (source: string, sourceHandle: WorkflowEdgeHandle, target: string) => {
    if (!draft || source === target) return;
    const dup = draft.edges.some(
      (e) => e.source === source && e.sourceHandle === sourceHandle && e.target === target
    );
    if (dup) return;
    const newEdge: WorkflowEdge = {
      id: `e_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      source,
      sourceHandle,
      target,
    };
    setDraft((prev) => (prev ? { ...prev, edges: [...prev.edges, newEdge] } : prev));
    setDirty(true);
  };

  const handleRemoveEdge = (edgeId: string) => {
    setDraft((prev) =>
      prev ? { ...prev, edges: prev.edges.filter((e) => e.id !== edgeId) } : prev
    );
    setDirty(true);
  };

  const handleDeleteNode = (nodeId: string) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            nodes: prev.nodes.filter((n) => n.id !== nodeId),
            edges: prev.edges.filter((e) => e.source !== nodeId && e.target !== nodeId),
          }
        : prev
    );
    if (selectedNodeId === nodeId) setSelectedNodeId(null);
    setDirty(true);
  };

  const handleSave = async (statusOverride?: 'active' | 'draft') => {
    if (!draft) return;
    setSaving(true);
    setBannerError(null);
    setBannerSuccess(null);
    try {
      const nextStatus = statusOverride ?? draft.status;
      const res = await api.updateWorkflow(draft.id, {
        name: draft.name,
        description: draft.description,
        status: nextStatus,
        webhookSecret: draft.webhookSecret,
        scheduleMinutes: draft.scheduleMinutes,
        nodes: draft.nodes,
        edges: draft.edges,
      });
      workflowCacheRef.current.set(res.workflow.id, res.workflow);
      setDraft(structuredClone(res.workflow));
      setWorkflows((prev) =>
        prev.map((w) =>
          w.id === res.workflow.id ? toWorkflowSummary(res.workflow, w.executionCount) : w
        )
      );
      setDirty(false);
      setBannerSuccess(
        statusOverride
          ? `Workflow is now ${statusOverride === 'active' ? 'Active' : 'Draft'}.`
          : 'Workflow saved.'
      );
      setTimeout(() => setBannerSuccess(null), 2500);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Unable to save workflow.');
    } finally {
      setSaving(false);
    }
  };

  const handleRunWorkflow = async () => {
    if (!draft) return;
    setRunning(true);
    setBannerError(null);
    setBannerSuccess(null);
    try {
      const triggerNode = draft.nodes.find((n) => getCatalogEntry(n.type).isTrigger);
      let triggerInput: Record<string, unknown> = {};
      if (triggerNode?.config?.samplePayload) {
        if (typeof triggerNode.config.samplePayload === 'string') {
          triggerInput = JSON.parse(triggerNode.config.samplePayload || '{}') as Record<
            string,
            unknown
          >;
        } else if (typeof triggerNode.config.samplePayload === 'object') {
          triggerInput = triggerNode.config.samplePayload as Record<string, unknown>;
        }
      }
      const res = await api.executeWorkflow(draft.id, {
        input: triggerInput,
        nodes: draft.nodes,
        edges: draft.edges,
      });
      executionDetailCacheRef.current.set(res.execution.id, res.execution);
      setActiveExecution(res.execution);
      setTotalExecutionCount((c) => c + 1);
      if (executionsLoaded) {
        setExecutions((prev) => [toExecutionSummary(res.execution), ...prev]);
      }
      setWorkflows((prev) =>
        prev.map((w) =>
          w.id === draft.id
            ? {
                ...w,
                executionCount: w.executionCount + 1,
                lastRunAt: res.execution.finishedAt || res.execution.startedAt,
              }
            : w
        )
      );
      if (res.execution.status === 'success') {
        setBannerSuccess(
          `Execution succeeded in ${res.execution.durationMs}ms (${
            res.execution.nodeRuns.filter((r) => r.status === 'success').length
          } nodes ran).`
        );
      } else {
        setBannerError(res.execution.errorMessage || 'Workflow execution failed.');
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Unable to execute workflow.');
    } finally {
      setRunning(false);
    }
  };

  const handleCreateWorkflow = async (templateId?: string) => {
    setBannerError(null);
    try {
      const res = await api.createWorkflow({
        name: newWfName.trim() || undefined,
        templateId,
      });
      workflowCacheRef.current.set(res.workflow.id, res.workflow);
      setWorkflows((prev) => [toWorkflowSummary(res.workflow, 0), ...prev]);
      setSelectedWorkflowId(res.workflow.id);
      setDraft(structuredClone(res.workflow));
      setSelectedNodeId(null);
      setActiveExecution(null);
      setDirty(false);
      setShowNewModal(false);
      setNewWfName('');
      setViewMode('canvas');
      requestAnimationFrame(() => fitNodesToCanvas(res.workflow.nodes));
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Unable to create workflow.');
    }
  };

  const handleDeleteWorkflow = async () => {
    if (!draft) return;
    const deletedId = draft.id;
    try {
      await api.deleteWorkflow(deletedId);
      workflowCacheRef.current.delete(deletedId);
      const remaining = workflows.filter((w) => w.id !== deletedId);
      setWorkflows(remaining);
      setSelectedNodeId(null);
      setActiveExecution(null);
      if (executionsLoaded) {
        setExecutions((prev) => prev.filter((ex) => ex.workflowId !== deletedId));
      }
      if (remaining.length > 0) {
        await selectWorkflow(remaining[0].id);
      } else {
        setSelectedWorkflowId('');
        setDraft(null);
        setDirty(false);
        setTotalExecutionCount(0);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Unable to delete workflow.');
    }
  };

  const handleFitView = () => {
    fitNodesToCanvas(draft?.nodes || []);
  };

  const nodeRunsById = useMemo(() => {
    const map = new Map<string, WorkflowNodeRun>();
    for (const r of activeExecution?.nodeRuns || []) {
      map.set(r.nodeId, r);
    }
    return map;
  }, [activeExecution]);

  const selectedNode = useMemo(
    () => draft?.nodes.find((n) => n.id === selectedNodeId) || null,
    [draft, selectedNodeId]
  );

  const filteredCatalog = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    if (!q) return NODE_CATALOG;
    return NODE_CATALOG.filter(
      (c) =>
        c.label.toLowerCase().includes(q) ||
        c.shortDesc.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q)
    );
  }, [paletteQuery]);

  if (loading && !draft) {
    return (
      <div className="flex-1 flex items-center justify-center bg-white dark:bg-zinc-950 text-xs text-slate-500">
        Loading Arahint Automation Studio...
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-white dark:bg-zinc-950 overflow-hidden">
      {/* Studio Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {workflows.length > 0 && (
            <select
              aria-label="Select workflow"
              value={selectedWorkflowId}
              disabled={loadingWorkflow}
              onChange={(e) => void selectWorkflow(e.target.value)}
              className="max-w-[260px] rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-slate-900 dark:text-zinc-100 truncate cursor-pointer disabled:opacity-60"
            >
              {workflows.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.status === 'active' ? 'Active' : 'Draft'})
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => setShowNewModal(true)}
            className="flex items-center gap-1 rounded-lg border border-slate-200 dark:border-zinc-800 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-900 whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New</span>
          </button>

          {draft && (
            <button
              type="button"
              onClick={() => void handleSave(draft.status === 'active' ? 'draft' : 'active')}
              disabled={saving}
              className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                draft.status === 'active'
                  ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                  : 'border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400 hover:bg-slate-50 dark:hover:bg-zinc-900'
              }`}
            >
              {draft.status === 'active' ? 'Status: Active' : 'Status: Draft'}
            </button>
          )}
        </div>

        {/* Center View Switcher */}
        <div className="flex items-center gap-1 p-0.5 rounded-lg bg-slate-100 dark:bg-zinc-900 border border-slate-200/80 dark:border-zinc-800 text-xs">
          <button
            type="button"
            onClick={() => setViewMode('canvas')}
            className={`flex items-center gap-1.5 px-3 py-1 rounded-md font-medium whitespace-nowrap cursor-pointer transition-colors ${
              viewMode === 'canvas'
                ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 shadow-2xs'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
            }`}
          >
            <Workflow className="w-3.5 h-3.5" />
            <span>Canvas</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode('executions')}
            className={`flex items-center gap-1.5 px-3 py-1 rounded-md font-medium whitespace-nowrap cursor-pointer transition-colors ${
              viewMode === 'executions'
                ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 shadow-2xs'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Executions ({executionsLoaded ? executions.length : totalExecutionCount})</span>
          </button>
        </div>

        {/* Primary Right Controls */}
        <div className="flex items-center gap-2 shrink-0">
          {draft && (
            <>
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving}
                className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer ${
                  dirty
                    ? 'border-blue-400 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                    : 'border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-900'
                }`}
              >
                <Save className="w-3.5 h-3.5" />
                <span>{saving ? 'Saving...' : dirty ? 'Save*' : 'Save'}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleRunWorkflow()}
                disabled={running}
                className="flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{running ? 'Running...' : 'Run Workflow'}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleDeleteWorkflow()}
                aria-label="Delete workflow"
                className="p-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 text-slate-400 hover:text-red-600 hover:border-red-200 dark:hover:border-red-900 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Inline Feedback Bar */}
      {(bannerError || bannerSuccess || connectingFrom) && (
        <div
          className={`px-4 py-2 text-xs flex items-center justify-between gap-3 border-b shrink-0 ${
            bannerError
              ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-300'
              : connectingFrom
                ? 'bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-900/60 text-blue-700 dark:text-blue-300'
                : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/60 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          <span>
            {connectingFrom
              ? `Wiring from "${connectingFrom.nodeLabel}" (${connectingFrom.handle}) — click any target node's left Input port to connect.`
              : bannerError || bannerSuccess}
          </span>
          {connectingFrom ? (
            <button
              type="button"
              onClick={() => setConnectingFrom(null)}
              className="underline font-medium cursor-pointer"
            >
              Cancel wiring
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setBannerError(null);
                setBannerSuccess(null);
              }}
              aria-label="Dismiss banner"
              className="cursor-pointer opacity-75 hover:opacity-100"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* MAIN STUDIO AREA */}
      {viewMode === 'canvas' && draft ? (
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Left Node Palette */}
          <aside
            aria-label="Workflow node palette"
            className="w-[232px] shrink-0 border-r border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/60 flex flex-col overflow-hidden"
          >
            <div className="p-3 border-b border-slate-200/80 dark:border-zinc-800 space-y-2">
              <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                Node Library
              </p>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={paletteQuery}
                  onChange={(e) => setPaletteQuery(e.target.value)}
                  placeholder="Filter nodes..."
                  aria-label="Filter workflow nodes"
                  className="w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 pl-8 pr-2.5 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-4">
              {NODE_CATEGORIES.map((category) => {
                const items = filteredCatalog.filter((c) => c.category === category);
                if (items.length === 0) return null;
                return (
                  <div key={category} className="space-y-1.5">
                    <p className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 px-1">
                      {category}
                    </p>
                    <div className="space-y-1">
                      {items.map((item) => (
                        <button
                          key={item.type}
                          type="button"
                          onClick={() => handleAddNode(item.type)}
                          className="w-full text-left rounded-lg border border-slate-200/90 dark:border-zinc-800 bg-white dark:bg-zinc-950 hover:border-blue-400 dark:hover:border-blue-700 px-2.5 py-2 transition-colors cursor-pointer"
                        >
                          <div className="flex items-center gap-2">
                            <span className={item.accentText}>{renderNodeIcon(item.type)}</span>
                            <span className="text-xs font-medium text-slate-900 dark:text-zinc-100 truncate">
                              {item.label}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-zinc-400 line-clamp-1">
                            {item.shortDesc}
                          </p>
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </aside>

          {/* Interactive n8n Dot-Grid Visual Canvas */}
          <div
            ref={canvasRef}
            onPointerDown={(e) => {
              if ((e.target as HTMLElement).closest('[data-wf-node="true"]')) return;
              setPanning({
                startClientX: e.clientX,
                startClientY: e.clientY,
                origPanX: pan.x,
                origPanY: pan.y,
              });
            }}
            style={{
              backgroundImage:
                'radial-gradient(circle, rgba(148, 163, 184, 0.32) 1px, transparent 1px)',
              backgroundSize: `${Math.round(22 * zoom)}px ${Math.round(22 * zoom)}px`,
              backgroundPosition: `${pan.x}px ${pan.y}px`,
            }}
            className="flex-1 relative overflow-hidden bg-slate-50 dark:bg-zinc-950 select-none cursor-grab active:cursor-grabbing"
          >
            {/* Transformed Canvas Layer */}
            <div
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: '0 0',
              }}
              className="absolute inset-0"
            >
              {/* SVG Bezier Wires */}
              <svg
                className="absolute top-0 left-0 overflow-visible pointer-events-none"
                width="3200"
                height="2000"
              >
                <defs>
                  <marker
                    id="wf-arrow-slate"
                    markerWidth="8"
                    markerHeight="8"
                    refX="7"
                    refY="4"
                    orient="auto"
                  >
                    <path d="M 0 1 L 7 4 L 0 7 z" fill="#94a3b8" />
                  </marker>
                  <marker
                    id="wf-arrow-active"
                    markerWidth="8"
                    markerHeight="8"
                    refX="7"
                    refY="4"
                    orient="auto"
                  >
                    <path d="M 0 1 L 7 4 L 0 7 z" fill="#10b981" />
                  </marker>
                </defs>

                {draft.edges.map((edge) => {
                  const src = draft.nodes.find((n) => n.id === edge.source);
                  const tgt = draft.nodes.find((n) => n.id === edge.target);
                  if (!src || !tgt) return null;
                  const from = getOutputPortPosition(src, edge.sourceHandle || 'main');
                  const to = getInputPortPosition(tgt);
                  const { path, midX, midY } = computeBezierEdge(from, to);

                  const srcRun = nodeRunsById.get(src.id);
                  const tgtRun = nodeRunsById.get(tgt.id);
                  const traversed =
                    srcRun?.status === 'success' &&
                    tgtRun?.status === 'success' &&
                    (!srcRun.branch || srcRun.branch === edge.sourceHandle);

                  const strokeColor = traversed
                    ? '#10b981'
                    : edge.sourceHandle === 'true'
                      ? '#2563eb'
                      : edge.sourceHandle === 'false'
                        ? '#d97706'
                        : '#94a3b8';

                  return (
                    <g key={edge.id}>
                      <path
                        d={path}
                        fill="none"
                        stroke={strokeColor}
                        strokeWidth={traversed ? 2.5 : 2}
                        markerEnd={traversed ? 'url(#wf-arrow-active)' : 'url(#wf-arrow-slate)'}
                      />
                      {edge.sourceHandle !== 'main' && (
                        <g transform={`translate(${midX}, ${midY})`}>
                          <rect
                            x="-26"
                            y="-10"
                            width="52"
                            height="20"
                            rx="5"
                            className="fill-white dark:fill-zinc-900 stroke-slate-200 dark:stroke-zinc-700"
                          />
                          <text
                            textAnchor="middle"
                            dy="4"
                            className="fill-slate-700 dark:fill-zinc-200 text-[10px] font-mono font-medium"
                          >
                            {edge.sourceHandle}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}
              </svg>

              {/* Draggable Nodes */}
              {draft.nodes.map((node) => {
                const cat = getCatalogEntry(node.type);
                const run = nodeRunsById.get(node.id);
                const isSelected = selectedNodeId === node.id;

                const borderClass =
                  run?.status === 'success'
                    ? 'border-emerald-500 dark:border-emerald-600'
                    : run?.status === 'error'
                      ? 'border-red-500 dark:border-red-600'
                      : isSelected
                        ? 'border-blue-600 ring-2 ring-blue-600/20'
                        : 'border-slate-200 dark:border-zinc-700 hover:border-slate-300 dark:hover:border-zinc-600';

                return (
                  <div
                    key={node.id}
                    data-wf-node="true"
                    style={{
                      left: node.position.x,
                      top: node.position.y,
                      width: NODE_WIDTH,
                      height: NODE_HEIGHT,
                    }}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      if ((e.target as HTMLElement).closest('button')) return;
                      setSelectedNodeId(node.id);
                      setDraggingNode({
                        id: node.id,
                        startClientX: e.clientX,
                        startClientY: e.clientY,
                        origX: node.position.x,
                        origY: node.position.y,
                      });
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedNodeId(node.id);
                    }}
                    className={`absolute rounded-xl border bg-white dark:bg-zinc-900 shadow-xs transition-shadow flex flex-col justify-between p-3 cursor-pointer ${borderClass} ${
                      node.disabled || run?.status === 'skipped' ? 'opacity-55' : ''
                    }`}
                  >
                    {/* Left Input Port */}
                    {!cat.isTrigger && (
                      <button
                        type="button"
                        aria-label={`Input port for ${node.label}`}
                        title="Connect incoming wire here"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (connectingFrom && connectingFrom.nodeId !== node.id) {
                            handleAddEdge(connectingFrom.nodeId, connectingFrom.handle, node.id);
                            setConnectingFrom(null);
                          }
                        }}
                        className={`absolute -left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 rounded-full border-2 transition-transform cursor-crosshair ${
                          connectingFrom && connectingFrom.nodeId !== node.id
                            ? 'border-blue-600 bg-blue-100 scale-125'
                            : 'border-slate-400 dark:border-zinc-500 bg-white dark:bg-zinc-900 hover:border-blue-600'
                        }`}
                      />
                    )}

                    {/* Node Header */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={cat.accentText}>{renderNodeIcon(node.type)}</span>
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100 truncate">
                            {node.label}
                          </p>
                          <p className="text-[10px] text-slate-500 dark:text-zinc-400 truncate">
                            {cat.label}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* Execution Status / Config Footnote */}
                    <div className="flex items-center justify-between gap-2 text-[11px] pt-1.5 border-t border-slate-100 dark:border-zinc-800">
                      {run ? (
                        <span
                          className={`font-mono tabular-nums font-medium ${
                            run.status === 'success'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : run.status === 'error'
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-slate-500'
                          }`}
                        >
                          {run.status === 'success'
                            ? `OK · ${run.durationMs}ms`
                            : run.status === 'error'
                              ? 'Error'
                              : 'Skipped'}
                        </span>
                      ) : (
                        <span className="text-slate-400 dark:text-zinc-500 truncate">
                          {node.disabled ? 'Disabled' : cat.category}
                        </span>
                      )}
                      {run?.branch && (
                        <span className="font-mono text-[10px] text-blue-600 dark:text-blue-400">
                          → {run.branch}
                        </span>
                      )}
                    </div>

                    {/* Right Output Port(s) */}
                    {cat.outputHandles.map((h, idx) => {
                      const topPct =
                        cat.outputHandles.length === 1
                          ? 50
                          : ((idx + 1) / (cat.outputHandles.length + 1)) * 100;
                      const isOrigin =
                        connectingFrom?.nodeId === node.id && connectingFrom.handle === h.id;
                      return (
                        <button
                          key={h.id}
                          type="button"
                          aria-label={`Output ${h.label} for ${node.label}`}
                          title={`Click to connect ${h.label} output`}
                          style={{ top: `${topPct}%` }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setConnectingFrom({
                              nodeId: node.id,
                              nodeLabel: node.label,
                              handle: h.id,
                            });
                          }}
                          className={`absolute -right-2.5 -translate-y-1/2 w-4 h-4 rounded-full border-2 transition-transform cursor-crosshair ${
                            isOrigin
                              ? 'border-blue-600 bg-blue-600 scale-125'
                              : h.id === 'true'
                                ? 'border-blue-500 bg-white dark:bg-zinc-900 hover:scale-125'
                                : h.id === 'false'
                                  ? 'border-amber-500 bg-white dark:bg-zinc-900 hover:scale-125'
                                  : 'border-slate-400 dark:border-zinc-500 bg-white dark:bg-zinc-900 hover:border-blue-600 hover:scale-125'
                          }`}
                        />
                      );
                    })}
                  </div>
                );
              })}
            </div>

            {/* Bottom-Left Canvas Zoom Controls */}
            <div className="absolute bottom-4 left-4 z-10 flex items-center gap-1 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-1 shadow-xs text-xs">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.35, Number((z - 0.1).toFixed(2))))}
                aria-label="Zoom out"
                className="p-1.5 rounded text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="px-2 font-mono tabular-nums text-[11px] text-slate-600 dark:text-zinc-300">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(1.4, Number((z + 0.1).toFixed(2))))}
                aria-label="Zoom in"
                className="p-1.5 rounded text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleFitView}
                aria-label="Reset view"
                className="p-1.5 rounded text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Bottom-Right Live Last Output Summary Strip */}
            {activeExecution && (
              <div className="absolute bottom-4 right-4 z-10 w-[min(360px,calc(100%-204px))] rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3 shadow-sm text-xs space-y-1.5">
                <div className="flex items-center justify-between gap-4">
                  <span className="font-semibold text-slate-900 dark:text-zinc-100 flex items-center gap-1.5">
                    {activeExecution.status === 'success' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-red-600" />
                    )}
                    <span>Last Run Output ({activeExecution.durationMs}ms)</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveExecution(null)}
                    aria-label="Close run summary"
                    className="text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <pre className="rounded-lg bg-slate-50 dark:bg-zinc-950 border border-slate-200/80 dark:border-zinc-800 p-2 font-mono text-[11px] text-slate-700 dark:text-zinc-300 overflow-x-auto max-h-28">
                  {JSON.stringify(activeExecution.output, null, 2)}
                </pre>
              </div>
            )}
          </div>

          {/* Right Node Inspector */}
          {selectedNode && (
            <WorkflowNodeInspector
              workflow={draft}
              node={selectedNode}
              allNodes={draft.nodes}
              edges={draft.edges}
              lastNodeRun={nodeRunsById.get(selectedNode.id)}
              accessibleModels={accessibleModels}
              collections={collections}
              skills={skills}
              onClose={() => setSelectedNodeId(null)}
              onUpdateNode={handleUpdateNode}
              onUpdateNodeConfig={handleUpdateNodeConfig}
              onUpdateWorkflowMeta={handleUpdateWorkflowMeta}
              onAddEdge={handleAddEdge}
              onRemoveEdge={handleRemoveEdge}
              onDeleteNode={handleDeleteNode}
            />
          )}
        </div>
      ) : viewMode === 'canvas' ? (
        /* EMPTY PRIVATE AUTOMATION STUDIO */
        <div className="flex-1 flex flex-col items-center justify-center p-8 overflow-y-auto bg-slate-50/40 dark:bg-zinc-950">
          <div className="w-full max-w-2xl rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-8 text-center space-y-6">
            <div className="mx-auto w-12 h-12 rounded-xl bg-blue-50 dark:bg-blue-950/50 border border-blue-200/70 dark:border-blue-900 flex items-center justify-center">
              <Workflow className="w-6 h-6 text-blue-600 dark:text-blue-400" />
            </div>
            <div className="space-y-1.5">
              <h1 className="font-display text-lg font-bold text-slate-900 dark:text-zinc-100">
                No personal automations yet
              </h1>
              <p className="text-xs text-slate-500 dark:text-zinc-400 max-w-md mx-auto leading-relaxed">
                Automations you create here are strictly private to your account — no other user can
                view, run, or edit them. Start from scratch or pick a ready-made blueprint below.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => void handleCreateWorkflow()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Create Blank Workflow</span>
              </button>
            </div>

            {templates.length > 0 && (
              <div className="pt-4 border-t border-slate-200/80 dark:border-zinc-800 text-left space-y-2.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                  Quick-Start Blueprints
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {templates.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => void handleCreateWorkflow(tpl.id)}
                      className="rounded-xl border border-slate-200 dark:border-zinc-800 hover:border-blue-500 dark:hover:border-blue-600 bg-slate-50/60 dark:bg-zinc-950/60 p-3.5 text-left transition-colors cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                          {tpl.name}
                        </span>
                        <span className="font-mono text-[10px] text-slate-500 shrink-0">
                          {tpl.nodeCount} nodes
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-slate-500 dark:text-zinc-400 line-clamp-2">
                        {tpl.description}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* EXECUTIONS AUDIT VIEW (LAZY-LOADED) */
        <div className="flex-1 overflow-y-auto p-6">
          <div className="max-w-5xl mx-auto space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h1 className="font-display text-lg font-bold text-slate-900 dark:text-zinc-100">
                  Workflow Execution History
                </h1>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  Click any run to inspect node-by-node inputs, outputs, branches, and latency on
                  the visual canvas.
                </p>
              </div>
              <button
                type="button"
                disabled={loadingExecutions}
                onClick={() => void loadExecutionLogs()}
                className="flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:hover:bg-zinc-900 cursor-pointer disabled:opacity-50"
              >
                <Activity className="w-3.5 h-3.5" />
                <span>{loadingExecutions ? 'Refreshing...' : 'Refresh Logs'}</span>
              </button>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-zinc-800 overflow-hidden bg-white dark:bg-zinc-900/50">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-slate-500">
                    <th className="py-2.5 px-3 font-medium">Status</th>
                    <th className="py-2.5 px-3 font-medium">Workflow</th>
                    <th className="py-2.5 px-3 font-medium">Trigger</th>
                    <th className="py-2.5 px-3 font-medium">Actor</th>
                    <th className="py-2.5 px-3 font-medium text-right">Duration</th>
                    <th className="py-2.5 px-3 font-medium text-right">Started</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                  {loadingExecutions && !executionsLoaded ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">
                        Loading execution logs...
                      </td>
                    </tr>
                  ) : executions.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">
                        No workflow runs yet. Click Run Workflow or invoke a Webhook to log
                        executions.
                      </td>
                    </tr>
                  ) : (
                    executions.map((ex) => (
                      <tr
                        key={ex.id}
                        onClick={() => void handleInspectExecution(ex)}
                        className={`hover:bg-slate-50 dark:hover:bg-zinc-800/50 cursor-pointer ${
                          loadingExecutionId === ex.id ? 'opacity-60' : ''
                        }`}
                      >
                        <td className="py-2.5 px-3 font-mono text-[11px]">
                          <span
                            className={
                              ex.status === 'success'
                                ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                                : 'text-red-600 dark:text-red-400 font-semibold'
                            }
                          >
                            {ex.status.toUpperCase()}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-zinc-100">
                          {ex.workflowName}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px] uppercase text-slate-600 dark:text-zinc-400">
                          {ex.triggerMode}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 dark:text-zinc-400">
                          {ex.triggeredBy}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          {ex.durationMs}ms
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[11px] text-slate-500">
                          {loadingExecutionId === ex.id
                            ? 'Loading...'
                            : new Date(ex.startedAt).toLocaleTimeString()}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* New Workflow / Templates Modal */}
      {showNewModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-wf-title"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h2
                id="new-wf-title"
                className="font-display text-base font-bold text-slate-900 dark:text-zinc-100"
              >
                Create Automation Workflow
              </h2>
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                aria-label="Close modal"
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label htmlFor="new-wf-name" className="block text-xs font-medium mb-1">
                Workflow Name (optional)
              </label>
              <input
                id="new-wf-name"
                type="text"
                value={newWfName}
                onChange={(e) => setNewWfName(e.target.value)}
                placeholder="Customer Intake Automation"
                className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
              />
            </div>

            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                Start from an n8n-Style Blueprint
              </p>
              <div className="space-y-2">
                {templates.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => void handleCreateWorkflow(tpl.id)}
                    className="w-full text-left rounded-lg border border-slate-200 dark:border-zinc-800 hover:border-blue-500 p-3 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                        {tpl.name}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {tpl.category} · {tpl.nodeCount} nodes
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-600 dark:text-zinc-400 leading-relaxed">
                      {tpl.description}
                    </p>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-zinc-800">
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                className="rounded-lg border border-slate-200 dark:border-zinc-700 px-3.5 py-2 text-xs font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleCreateWorkflow()}
                className="rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                Create Blank Workflow
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
