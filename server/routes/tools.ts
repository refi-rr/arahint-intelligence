import { Router } from 'express';
import { z } from 'zod';
import {
  createToolRecord,
  deleteToolRecordAny,
  getToolByIdAny,
  listAllTools,
  updateToolRecordAny,
} from '../db/database.ts';
import {
  inspectAndValidatePythonTool,
  MAX_PYTHON_SOURCE_LENGTH,
  normalizePythonSource,
  parseAllOpenWebUIPythonToolMethods,
  parseOpenWebUIPythonTool,
} from '../lib/pythonToolEngine.ts';
import { validateSafeExternalUrl } from '../lib/toolEngine.ts';
import { requireAdmin, requireAuth, requireMenuAccess } from '../middleware/auth.ts';
import { executeToolDefinition } from '../services/tools.ts';
import type { ToolDefinitionRecord } from '../types.ts';

function withPythonMethods(tool: ToolDefinitionRecord | null): ToolDefinitionRecord | null {
  if (!tool) return null;
  if (tool.kind !== 'python' || !tool.pythonCode?.trim()) {
    return tool;
  }
  try {
    const methods = parseAllOpenWebUIPythonToolMethods(tool.pythonCode);
    return {
      ...tool,
      availableMethods: methods.length > 0 ? methods : undefined,
    };
  } catch {
    return tool;
  }
}

export const toolsRouter = Router();
toolsRouter.use(requireAuth(), requireMenuAccess('tools'));

const paramSchema = z.object({
  type: z.literal('object'),
  properties: z.record(
    z.string(),
    z.object({
      type: z.enum(['string', 'number', 'boolean', 'object', 'array']),
      description: z.string(),
      enum: z.array(z.string()).optional(),
    })
  ),
  required: z.array(z.string()).optional(),
});

const createWebhookToolSchema = z.object({
  kind: z.literal('webhook').optional().default('webhook'),
  name: z
    .string()
    .trim()
    .regex(/^[a-zA-Z][a-zA-Z0-9_]{1,48}$/, 'Tool name must be snake_case or camelCase identifier'),
  description: z.string().trim().min(5, 'Description must be at least 5 characters').max(400),
  webhookUrl: z.string().trim().url('Valid webhook URL is required'),
  webhookMethod: z.enum(['POST', 'GET']).optional().default('POST'),
  parameters: paramSchema,
  enabled: z.boolean().optional().default(true),
});

const createPythonToolSchema = z.object({
  kind: z.literal('python'),
  name: z
    .string()
    .trim()
    .regex(/^[a-zA-Z][a-zA-Z0-9_]{1,48}$/, 'Tool name must be snake_case or camelCase identifier')
    .optional(),
  description: z.string().trim().max(400).optional(),
  pythonCode: z
    .string()
    .min(10, 'Python tool source code is required')
    .max(MAX_PYTHON_SOURCE_LENGTH, 'Python tool source exceeds 200KB limit.'),
  pythonEntrypoint: z.string().trim().optional(),
  valves: z.record(z.string(), z.unknown()).optional(),
  enabled: z.boolean().optional().default(true),
});

const updateToolSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(/^[a-zA-Z][a-zA-Z0-9_]{1,48}$/)
    .optional(),
  description: z.string().trim().min(5).max(400).optional(),
  webhookUrl: z.string().trim().url().optional(),
  webhookMethod: z.enum(['POST', 'GET']).optional(),
  pythonCode: z
    .string()
    .min(10)
    .max(MAX_PYTHON_SOURCE_LENGTH, 'Python tool source exceeds 200KB limit.')
    .optional(),
  pythonEntrypoint: z.string().trim().optional(),
  valves: z.record(z.string(), z.unknown()).optional(),
  parameters: paramSchema.optional(),
  enabled: z.boolean().optional(),
});

toolsRouter.get('/', requireAuth(), (_req, res) => {
  const tools = listAllTools().map((t) => withPythonMethods(t)!);
  res.json({ tools });
});

toolsRouter.post('/inspect-python', requireAuth(), requireAdmin, async (req, res) => {
  const schema = z.object({
    pythonCode: z
      .string()
      .min(10, 'Python tool source code is required')
      .max(MAX_PYTHON_SOURCE_LENGTH, 'Python tool source exceeds 200KB limit.'),
    pythonEntrypoint: z.string().trim().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid Python source.' });
    return;
  }
  try {
    const normalizedCode = normalizePythonSource(parsed.data.pythonCode);
    const inspected = await inspectAndValidatePythonTool(
      normalizedCode,
      parsed.data.pythonEntrypoint
    );
    res.json(inspected);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to parse OpenWebUI Python tool.',
    });
  }
});

// Admin-only: Create either an OpenWebUI Python `class Tools:` script or an HTTPS Webhook tool
toolsRouter.post('/', requireAuth(), requireAdmin, async (req, res) => {
  const kind = req.body?.kind === 'python' ? 'python' : 'webhook';

  if (kind === 'python') {
    const parsed = createPythonToolSchema.safeParse({ ...req.body, kind: 'python' });
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid Python tool definition.' });
      return;
    }

    try {
      const normalizedCode = normalizePythonSource(parsed.data.pythonCode);
      const inspected = await inspectAndValidatePythonTool(
        normalizedCode,
        parsed.data.pythonEntrypoint
      );
      const mergedValves = {
        ...(inspected.defaultValves || {}),
        ...(parsed.data.valves || {}),
      };
      const tool = createToolRecord({
        userId: req.auth!.user.id,
        kind: 'python',
        name: parsed.data.name || inspected.entrypoint,
        description: parsed.data.description?.trim() || inspected.description,
        pythonCode: normalizedCode,
        pythonEntrypoint: inspected.entrypoint,
        valves: mergedValves,
        parameters: inspected.parameters,
        enabled: parsed.data.enabled,
      });
      res.status(201).json({ tool: withPythonMethods(tool) });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to validate OpenWebUI Python tool.',
      });
    }
    return;
  }

  const parsed = createWebhookToolSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid tool definition.' });
    return;
  }

  try {
    validateSafeExternalUrl(parsed.data.webhookUrl);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid webhook URL.' });
    return;
  }

  const tool = createToolRecord({
    userId: req.auth!.user.id,
    kind: 'webhook',
    name: parsed.data.name,
    description: parsed.data.description,
    webhookUrl: parsed.data.webhookUrl,
    webhookMethod: parsed.data.webhookMethod,
    parameters: parsed.data.parameters,
    enabled: parsed.data.enabled,
  });
  res.status(201).json({ tool });
});

// Admin-only: Update or toggle any tool
toolsRouter.patch('/:id', requireAuth(), requireAdmin, async (req, res) => {
  const existing = getToolByIdAny(String(req.params.id));
  if (!existing) {
    res.status(404).json({ error: 'Tool not found.' });
    return;
  }

  const parsed = updateToolSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid tool update.' });
    return;
  }

  if (existing.kind === 'builtin') {
    const updated = updateToolRecordAny(existing.id, {
      enabled: parsed.data.enabled,
    });
    res.json({ tool: updated });
    return;
  }

  if (existing.kind === 'python') {
    if (parsed.data.pythonCode !== undefined) {
      try {
        const normalizedCode = normalizePythonSource(parsed.data.pythonCode);
        const inspected = await inspectAndValidatePythonTool(
          normalizedCode,
          parsed.data.pythonEntrypoint || existing.pythonEntrypoint
        );
        const nextValves =
          parsed.data.valves !== undefined
            ? parsed.data.valves
            : { ...(inspected.defaultValves || {}), ...(existing.valves || {}) };
        const updated = updateToolRecordAny(existing.id, {
          name: parsed.data.name || inspected.entrypoint,
          description: parsed.data.description || inspected.description,
          pythonCode: normalizedCode,
          pythonEntrypoint: inspected.entrypoint,
          valves: nextValves,
          parameters: inspected.parameters,
          enabled: parsed.data.enabled,
        });
        res.json({ tool: withPythonMethods(updated) });
        return;
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Invalid Python tool source.',
        });
        return;
      }
    }

    let nextParameters = existing.parameters;
    let nextEntrypoint = existing.pythonEntrypoint;
    if (parsed.data.pythonEntrypoint && parsed.data.pythonEntrypoint !== existing.pythonEntrypoint) {
      try {
        const reparsed = parseOpenWebUIPythonTool(existing.pythonCode, parsed.data.pythonEntrypoint);
        nextParameters = reparsed.parameters;
        nextEntrypoint = reparsed.entrypoint;
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Invalid Python entrypoint.',
        });
        return;
      }
    }

    const updated = updateToolRecordAny(existing.id, {
      name: parsed.data.name,
      description: parsed.data.description,
      pythonEntrypoint: nextEntrypoint,
      parameters: nextParameters,
      valves: parsed.data.valves,
      enabled: parsed.data.enabled,
    });
    res.json({ tool: withPythonMethods(updated) });
    return;
  }

  if (parsed.data.webhookUrl) {
    try {
      validateSafeExternalUrl(parsed.data.webhookUrl);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid webhook URL.' });
      return;
    }
  }

  const updated = updateToolRecordAny(existing.id, parsed.data);
  res.json({ tool: updated });
});

toolsRouter.post('/:id/execute', requireAuth('tools:execute'), async (req, res) => {
  const tool = getToolByIdAny(String(req.params.id));
  if (!tool) {
    res.status(404).json({ error: 'Tool not found.' });
    return;
  }

  const args =
    req.body && typeof req.body.args === 'object' && req.body.args !== null
      ? (req.body.args as Record<string, unknown>)
      : {};
  const rawEntrypoint =
    req.body && typeof req.body.entrypoint === 'string' ? req.body.entrypoint.trim() : '';
  const overrideEntrypoint =
    rawEntrypoint && /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(rawEntrypoint) ? rawEntrypoint : '';

  const effectiveTool: ToolDefinitionRecord =
    tool.kind === 'python' && overrideEntrypoint
      ? { ...tool, name: overrideEntrypoint, pythonEntrypoint: overrideEntrypoint }
      : tool;

  const trace = await executeToolDefinition({
    tool: effectiveTool,
    args,
    userId: req.auth!.user.id,
  });

  res.json({ trace });
});

// Admin-only: Delete Python or Webhook tool
toolsRouter.delete('/:id', requireAuth(), requireAdmin, (req, res) => {
  const ok = deleteToolRecordAny(String(req.params.id));
  if (!ok) {
    res.status(404).json({ error: 'Tool not found or built-in tools cannot be deleted.' });
    return;
  }
  res.json({ ok: true });
});
