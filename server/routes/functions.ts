import { Router } from 'express';
import { z } from 'zod';
import {
  createFunctionRecord,
  deleteFunctionRecord,
  getFunctionById,
  getFunctionBySlug,
  listFunctions,
  updateFunctionRecord,
} from '../db/extensionsDb.ts';
import {
  executePythonFunctionIsolated,
  parseOpenWebUIPythonFunction,
} from '../lib/pythonFunctionEngine.ts';
import { MAX_PYTHON_SOURCE_LENGTH, normalizePythonSource } from '../lib/pythonToolEngine.ts';
import { requireAdmin, requireAuth } from '../middleware/auth.ts';

export const functionsRouter = Router();

const createFunctionSchema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9_-]{1,62}$/, 'Slug must be lowercase alphanumeric with - or _'),
  name: z.string().trim().min(2, 'Function name is required').max(80),
  description: z.string().trim().max(300).optional().default(''),
  type: z.enum(['filter', 'pipe', 'action']),
  pythonCode: z.string().trim().min(10, 'Python code is required').max(MAX_PYTHON_SOURCE_LENGTH),
  valves: z.record(z.string(), z.unknown()).optional().default({}),
  isGlobal: z.boolean().optional().default(false),
  enabled: z.boolean().optional().default(true),
});

const updateFunctionSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(300).optional(),
  pythonCode: z.string().trim().min(10).max(MAX_PYTHON_SOURCE_LENGTH).optional(),
  valves: z.record(z.string(), z.unknown()).optional(),
  isGlobal: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

// List OpenWebUI Functions (admin sees all; non-admin sees enabled functions without source leakage? Wait: non-admin only needs metadata for actions/pipes)
functionsRouter.get('/', requireAuth(), (req, res) => {
  const all = listFunctions();
  if (req.auth!.user.role === 'admin') {
    res.json({ functions: all });
    return;
  }
  const safe = all
    .filter((fn) => fn.enabled)
    .map((fn) => ({
      ...fn,
      pythonCode: '',
    }));
  res.json({ functions: safe });
});

// Admin-only: Create Filter / Pipe / Action Python Function
functionsRouter.post('/', requireAuth(), requireAdmin, (req, res) => {
  const parsed = createFunctionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid function payload.' });
    return;
  }

  if (getFunctionBySlug(parsed.data.slug)) {
    res.status(409).json({ error: `Function slug "${parsed.data.slug}" already exists.` });
    return;
  }

  const normalizedCode = normalizePythonSource(parsed.data.pythonCode);
  let meta;
  try {
    meta = parseOpenWebUIPythonFunction(normalizedCode, parsed.data.type);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Invalid Python function source.',
    });
    return;
  }

  const fn = createFunctionRecord({
    ...parsed.data,
    pythonCode: normalizedCode,
    description: parsed.data.description || meta.description,
    createdBy: req.auth!.user.id,
  });

  res.status(201).json({ function: fn, meta });
});

// Admin-only: Update Function
functionsRouter.patch('/:id', requireAuth(), requireAdmin, (req, res) => {
  const existing = getFunctionById(String(req.params.id));
  if (!existing) {
    res.status(404).json({ error: 'Function not found.' });
    return;
  }

  const parsed = updateFunctionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid function update.' });
    return;
  }

  const nextPatch = { ...parsed.data };
  if (parsed.data.pythonCode !== undefined) {
    const normalizedCode = normalizePythonSource(parsed.data.pythonCode);
    try {
      parseOpenWebUIPythonFunction(normalizedCode, existing.type);
      nextPatch.pythonCode = normalizedCode;
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid Python function source.',
      });
      return;
    }
  }

  const fn = updateFunctionRecord(existing.id, nextPatch);
  res.json({ function: fn });
});

// Admin-only: Delete Function
functionsRouter.delete('/:id', requireAuth(), requireAdmin, (req, res) => {
  const ok = deleteFunctionRecord(String(req.params.id));
  if (!ok) {
    res.status(404).json({ error: 'Function not found.' });
    return;
  }
  res.json({ ok: true });
});

// Admin-only: Sandbox test execution of a Function (inlet/outlet/pipe/action)
functionsRouter.post('/:id/test', requireAuth(), requireAdmin, async (req, res) => {
  const fn = getFunctionById(String(req.params.id));
  if (!fn) {
    res.status(404).json({ error: 'Function not found.' });
    return;
  }

  const schema = z.object({
    method: z.enum(['inlet', 'outlet', 'pipe', 'action']).optional(),
    body: z.record(z.string(), z.unknown()).optional().default({}),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid test payload.' });
    return;
  }

  const className =
    fn.type === 'filter' ? 'Filter' : fn.type === 'pipe' ? 'Pipe' : 'Action';
  const methodName =
    parsed.data.method ||
    (fn.type === 'filter' ? 'inlet' : fn.type === 'pipe' ? 'pipe' : 'action');

  const execResult = await executePythonFunctionIsolated({
    source: fn.pythonCode,
    className,
    methodName,
    body: parsed.data.body,
    user: {
      id: req.auth!.user.id,
      name: req.auth!.user.name,
      email: req.auth!.user.email,
      role: req.auth!.user.role,
    },
    valves: fn.valves,
  });

  res.json({
    ok: execResult.ok,
    skipped: execResult.skipped,
    result: execResult.result,
    error: execResult.error,
    durationMs: execResult.durationMs,
  });
});

// Authenticated user: Trigger an enabled Action Function on a chat message
functionsRouter.post('/:id/run-action', requireAuth('chat:write'), async (req, res) => {
  const fn = getFunctionById(String(req.params.id));
  if (!fn || !fn.enabled || fn.type !== 'action') {
    res.status(404).json({ error: 'Enabled Action function not found.' });
    return;
  }

  const schema = z.object({
    content: z.string().max(48000),
    modelId: z.string().max(160).optional(),
    chatId: z.string().max(120).optional(),
    messageId: z.string().max(120).optional(),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid action input payload.' });
    return;
  }

  const execResult = await executePythonFunctionIsolated({
    source: fn.pythonCode,
    className: 'Action',
    methodName: 'action',
    body: parsed.data,
    user: {
      id: req.auth!.user.id,
      name: req.auth!.user.name,
      email: req.auth!.user.email,
      role: req.auth!.user.role,
    },
    valves: fn.valves,
  });

  if (!execResult.ok) {
    res.status(400).json({ error: execResult.error || 'Action execution failed.' });
    return;
  }

  res.json({
    ok: true,
    functionName: fn.name,
    result: execResult.result,
    durationMs: execResult.durationMs,
  });
});
