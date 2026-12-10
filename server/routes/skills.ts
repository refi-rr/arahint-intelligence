import { Router } from 'express';
import { z } from 'zod';
import {
  createSkillRecord,
  deleteSkillRecord,
  getSkillById,
  listSkills,
  updateSkillRecord,
} from '../db/extensionsDb.ts';
import { requireAdmin, requireAuth } from '../middleware/auth.ts';

export const skillsRouter = Router();

const createSkillSchema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9_-]{1,62}$/, 'Slug must be lowercase alphanumeric with - or _'),
  name: z.string().trim().min(2, 'Skill name is required').max(80),
  description: z.string().trim().max(300).optional().default(''),
  category: z.string().trim().max(40).optional().default('general'),
  instructions: z.string().trim().min(5, 'Instructions are required').max(12000),
  tags: z.array(z.string().trim().max(32)).max(12).optional().default([]),
  enabled: z.boolean().optional().default(true),
});

const updateSkillSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(300).optional(),
  category: z.string().trim().max(40).optional(),
  instructions: z.string().trim().min(5).max(12000).optional(),
  tags: z.array(z.string().trim().max(32)).max(12).optional(),
  enabled: z.boolean().optional(),
});

// Authenticated users can view skills (non-admin sees enabled skills; admin sees all)
skillsRouter.get('/', requireAuth(), (req, res) => {
  const all = listSkills();
  const skills = req.auth!.user.role === 'admin' ? all : all.filter((s) => s.enabled);
  res.json({ skills });
});

// Admin-only: Create reusable Skill
skillsRouter.post('/', requireAuth(), requireAdmin, (req, res) => {
  const parsed = createSkillSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid skill payload.' });
    return;
  }

  const duplicate = listSkills().find((s) => s.slug === parsed.data.slug);
  if (duplicate) {
    res.status(409).json({ error: `Skill slug "${parsed.data.slug}" already exists.` });
    return;
  }

  const skill = createSkillRecord({
    ...parsed.data,
    createdBy: req.auth!.user.id,
  });
  res.status(201).json({ skill });
});

// Admin-only: Update Skill
skillsRouter.patch('/:id', requireAuth(), requireAdmin, (req, res) => {
  const existing = getSkillById(String(req.params.id));
  if (!existing) {
    res.status(404).json({ error: 'Skill not found.' });
    return;
  }

  const parsed = updateSkillSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid skill update.' });
    return;
  }

  const skill = updateSkillRecord(existing.id, parsed.data);
  res.json({ skill });
});

// Admin-only: Delete Skill
skillsRouter.delete('/:id', requireAuth(), requireAdmin, (req, res) => {
  const ok = deleteSkillRecord(String(req.params.id));
  if (!ok) {
    res.status(404).json({ error: 'Skill not found.' });
    return;
  }
  res.json({ ok: true });
});
