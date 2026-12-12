import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import {
  WORKFLOW_TEMPLATES,
  countWorkflowExecutionsForUser,
  createWorkflowRecord,
  deleteWorkflowRecord,
  getWorkflowById,
  getWorkflowByWebhookSlug,
  getWorkflowExecutionByIdForUser,
  listWorkflowExecutionsForUser,
  listWorkflowExecutionsSummaryForUser,
  listWorkflowSummariesForUser,
  listWorkflows,
  updateWorkflowRecord,
} from '../db/workflowsDb.ts';
import { canOwnerAccessWorkflow } from '../lib/accessControl.ts';
import { topologicalSortNodes } from '../lib/workflowEngine.ts';
import { requireAuth, requireMenuAccess } from '../middleware/auth.ts';
import { runHostWorkflow } from '../services/workflowRunner.ts';
import type { WorkflowEdge, WorkflowNode } from '../types.ts';

export const workflowsRouter = Router();
export const webhooksRouter = Router();

// Enforce authentication + 'workflows' menu access on all authenticated automation endpoints
workflowsRouter.use(requireAuth(), requireMenuAccess('workflows'));

function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const TEMPLATE_CATALOG = WORKFLOW_TEMPLATES.map((t) => ({
  id: t.id,
  name: t.name,
  category: t.category,
  description: t.description,
  nodeCount: t.nodes.length,
}));

// List caller's own workflows + template catalog.
// When ?summary=1 is provided, returns lightweight summaries + first workflow's full graph + total execution count in 1 fast query.
workflowsRouter.get('/', (req: Request, res: Response) => {
  const user = req.auth!.user;
  if (req.query.summary === '1') {
    const workflows = listWorkflowSummariesForUser(user.id);
    const requestedSelectedId =
      typeof req.query.selectedId === 'string' && req.query.selectedId.trim()
        ? req.query.selectedId.trim()
        : null;
    const initialTarget =
      (requestedSelectedId ? workflows.find((w) => w.id === requestedSelectedId) : null) ||
      workflows[0] ||
      null;
    const initialWorkflow = initialTarget ? getWorkflowById(initialTarget.id) : null;
    const totalExecutionCount = countWorkflowExecutionsForUser(user.id);
    res.json({
      workflows,
      initialWorkflow:
        initialWorkflow && canOwnerAccessWorkflow(user.id, initialWorkflow)
          ? initialWorkflow
          : null,
      templates: TEMPLATE_CATALOG,
      totalExecutionCount,
    });
    return;
  }

  const workflows = listWorkflows(user);
  res.json({ workflows, templates: TEMPLATE_CATALOG });
});

// List recent executions strictly for the authenticated user's own workflows
workflowsRouter.get('/executions', (req: Request, res: Response) => {
  const user = req.auth!.user;
  const limit = Number(req.query.limit || 40);
  const workflowId =
    typeof req.query.workflowId === 'string' && req.query.workflowId.trim()
      ? req.query.workflowId.trim()
      : undefined;

  if (req.query.summary === '1') {
    const executions = listWorkflowExecutionsSummaryForUser(user.id, workflowId, limit);
    res.json({ executions });
    return;
  }

  const executions = listWorkflowExecutionsForUser(user.id, workflowId, limit);
  res.json({ executions });
});

// Fetch a single execution's full detail (input, output, nodeRuns) on-demand, strictly owner-scoped
workflowsRouter.get('/executions/:execId', (req: Request, res: Response) => {
  const user = req.auth!.user;
  const execution = getWorkflowExecutionByIdForUser(String(req.params.execId), user.id);
  if (!execution) {
    res.status(404).json({ error: 'Execution log not found.' });
    return;
  }
  res.json({ execution });
});

// Create workflow (blank or from template)
workflowsRouter.post('/', requireAuth('chat:write'), (req: Request, res: Response) => {
  const user = req.auth!.user;
  const body = (req.body || {}) as {
    name?: string;
    description?: string;
    templateId?: string;
    status?: 'active' | 'draft';
    scheduleMinutes?: number;
    webhookSecret?: string;
    nodes?: WorkflowNode[];
    edges?: WorkflowEdge[];
  };

  let nodes: WorkflowNode[] = Array.isArray(body.nodes) ? body.nodes : [];
  let edges: WorkflowEdge[] = Array.isArray(body.edges) ? body.edges : [];
  let name = (body.name || '').trim();
  let description = (body.description || '').trim();
  let scheduleMinutes = Number(body.scheduleMinutes || 0);

  if (body.templateId) {
    const tpl = WORKFLOW_TEMPLATES.find((t) => t.id === body.templateId);
    if (!tpl) {
      res.status(404).json({ error: 'Workflow template not found.' });
      return;
    }
    nodes = JSON.parse(JSON.stringify(tpl.nodes)) as WorkflowNode[];
    edges = JSON.parse(JSON.stringify(tpl.edges)) as WorkflowEdge[];
    if (!name) name = tpl.name;
    if (!description) description = tpl.description;
    if (!scheduleMinutes) scheduleMinutes = tpl.scheduleMinutes;
  } else if (nodes.length === 0) {
    // Starter 3-node workflow for blank canvas
    nodes = [
      {
        id: 'n_trigger',
        type: 'manual_trigger',
        label: 'Manual Trigger',
        position: { x: 60, y: 150 },
        config: { samplePayload: { message: 'Hello from Arahint Intelligence (AI)' } },
      },
      {
        id: 'n_set',
        type: 'set_fields',
        label: 'Transform Data',
        position: { x: 360, y: 150 },
        config: {
          keepExisting: true,
          fields: { processedBy: 'Arahint Automation', status: 'ready' },
        },
      },
      {
        id: 'n_out',
        type: 'respond_output',
        label: 'Respond Output',
        position: { x: 660, y: 150 },
        config: {
          statusCode: 200,
          responseJson:
            '{"ok": true, "message": "{{$json.message}}", "processedBy": "{{$json.processedBy}}"}',
        },
      },
    ];
    edges = [
      { id: 'e_init_1', source: 'n_trigger', sourceHandle: 'main', target: 'n_set' },
      { id: 'e_init_2', source: 'n_set', sourceHandle: 'main', target: 'n_out' },
    ];
  }

  try {
    topologicalSortNodes(nodes, edges);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid workflow graph.' });
    return;
  }

  const workflow = createWorkflowRecord({
    ownerId: user.id,
    tenantId: user.tenantId,
    name: name || 'New Automation Workflow',
    description,
    status: body.status === 'active' ? 'active' : 'draft',
    scheduleMinutes,
    webhookSecret: body.webhookSecret || '',
    nodes,
    edges,
  });

  res.status(201).json({ workflow });
});

// Get single workflow (optionally skipping executions when ?includeExecutions=0)
workflowsRouter.get('/:id', (req: Request, res: Response) => {
  const user = req.auth!.user;
  const workflow = getWorkflowById(String(req.params.id));
  if (!workflow || !canOwnerAccessWorkflow(user.id, workflow)) {
    res.status(404).json({ error: 'Workflow not found.' });
    return;
  }
  const includeExecutions = req.query.includeExecutions !== '0';
  const executions = includeExecutions
    ? listWorkflowExecutionsSummaryForUser(user.id, workflow.id, 25)
    : [];
  res.json({ workflow, executions });
});

// Update workflow graph or settings (strictly owner only)
workflowsRouter.patch('/:id', requireAuth('chat:write'), (req: Request, res: Response) => {
  const user = req.auth!.user;
  const existing = getWorkflowById(String(req.params.id));
  if (!existing || !canOwnerAccessWorkflow(user.id, existing)) {
    res.status(404).json({ error: 'Workflow not found.' });
    return;
  }

  const body = (req.body || {}) as {
    name?: string;
    description?: string;
    status?: 'active' | 'draft';
    webhookSecret?: string;
    scheduleMinutes?: number;
    nodes?: WorkflowNode[];
    edges?: WorkflowEdge[];
    settings?: Record<string, unknown>;
  };

  const nextNodes = Array.isArray(body.nodes) ? body.nodes : existing.nodes;
  const nextEdges = Array.isArray(body.edges) ? body.edges : existing.edges;

  try {
    topologicalSortNodes(nextNodes, nextEdges);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid workflow graph.' });
    return;
  }

  const updated = updateWorkflowRecord(existing.id, {
    name: body.name,
    description: body.description,
    status: body.status,
    webhookSecret: body.webhookSecret,
    scheduleMinutes: body.scheduleMinutes,
    nodes: nextNodes,
    edges: nextEdges,
    settings: body.settings,
  });

  res.json({ workflow: updated });
});

// Delete workflow (strictly owner only)
workflowsRouter.delete('/:id', requireAuth('chat:write'), (req: Request, res: Response) => {
  const user = req.auth!.user;
  const existing = getWorkflowById(String(req.params.id));
  if (!existing || !canOwnerAccessWorkflow(user.id, existing)) {
    res.status(404).json({ error: 'Workflow not found.' });
    return;
  }
  deleteWorkflowRecord(existing.id);
  res.json({ ok: true });
});

// Execute workflow manually or via API (strictly owner only)
workflowsRouter.post('/:id/execute', requireAuth('chat:write'), async (req: Request, res: Response) => {
  const user = req.auth!.user;
  const existing = getWorkflowById(String(req.params.id));
  if (!existing || !canOwnerAccessWorkflow(user.id, existing)) {
    res.status(404).json({ error: 'Workflow not found.' });
    return;
  }

  const body = (req.body || {}) as {
    input?: Record<string, unknown>;
    nodes?: WorkflowNode[];
    edges?: WorkflowEdge[];
  };

  const wfToRun = {
    ...existing,
    nodes: Array.isArray(body.nodes) ? body.nodes : existing.nodes,
    edges: Array.isArray(body.edges) ? body.edges : existing.edges,
  };

  try {
    topologicalSortNodes(wfToRun.nodes, wfToRun.edges);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid workflow graph.' });
    return;
  }

  try {
    const execution = await runHostWorkflow({
      workflow: wfToRun,
      triggerInput: body.input && typeof body.input === 'object' ? body.input : {},
      triggerMode: 'manual',
      actorUserId: user.id,
      actorLabel: user.name,
    });
    res.json({ execution });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Workflow execution failed.',
    });
  }
});

// Execution history for a single workflow (strictly owner only)
workflowsRouter.get('/:id/executions', (req: Request, res: Response) => {
  const user = req.auth!.user;
  const existing = getWorkflowById(String(req.params.id));
  if (!existing || !canOwnerAccessWorkflow(user.id, existing)) {
    res.status(404).json({ error: 'Workflow not found.' });
    return;
  }
  const limit = Number(req.query.limit || 30);
  if (req.query.summary === '1') {
    const executions = listWorkflowExecutionsSummaryForUser(user.id, existing.id, limit);
    res.json({ executions });
    return;
  }
  const executions = listWorkflowExecutionsForUser(user.id, existing.id, limit);
  res.json({ executions });
});

// Live n8n-style Webhook Trigger endpoint: POST/GET /api/webhooks/:slug
async function handleWebhookInvocation(req: Request, res: Response) {
  const slug = String(req.params.slug || '').trim();
  const workflow = getWorkflowByWebhookSlug(slug);
  if (!workflow) {
    res.status(404).json({ error: 'Webhook workflow not found.' });
    return;
  }
  if (workflow.status !== 'active') {
    res.status(409).json({
      error: 'This workflow is currently in Draft mode. Activate it in Automation to accept webhooks.',
    });
    return;
  }

  if (workflow.webhookSecret) {
    const provided =
      String(req.headers['x-arahint-webhook-secret'] || req.query.secret || '').trim();
    if (!provided || !safeTimingEqual(provided, workflow.webhookSecret)) {
      res.status(401).json({ error: 'Invalid or missing x-arahint-webhook-secret header.' });
      return;
    }
  }

  const payload: Record<string, unknown> = {
    ...(req.query as Record<string, unknown>),
    ...(req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {}),
  };

  try {
    const execution = await runHostWorkflow({
      workflow,
      triggerInput: payload,
      triggerMode: 'webhook',
      actorUserId: workflow.ownerId,
      actorLabel: `Webhook (${slug})`,
    });
    const statusCode =
      typeof execution.output?.statusCode === 'number'
        ? Math.min(Math.max(execution.output.statusCode, 200), 599)
        : execution.status === 'success'
          ? 200
          : 500;
    res.status(statusCode).json({
      executionId: execution.id,
      workflowId: workflow.id,
      status: execution.status,
      durationMs: execution.durationMs,
      output: execution.output,
      ...(execution.errorMessage ? { error: execution.errorMessage } : {}),
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Webhook workflow execution failed.',
    });
  }
}

webhooksRouter.post('/:slug', handleWebhookInvocation);
webhooksRouter.get('/:slug', handleWebhookInvocation);
