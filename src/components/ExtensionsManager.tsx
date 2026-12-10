import React, { useMemo, useState } from 'react';
import {
  BookMarked,
  Code2,
  Pencil,
  Play,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../services/api';
import type {
  FunctionRecord,
  OpenWebUIFunctionType,
  PublicUser,
  SkillRecord,
} from '../types';

interface ExtensionsManagerProps {
  user: PublicUser;
  skills: SkillRecord[];
  functions: FunctionRecord[];
  onRefreshSkills: () => Promise<void>;
  onRefreshFunctions: () => Promise<void>;
}

const FUNCTION_TEMPLATES: Record<OpenWebUIFunctionType, { code: string; sampleBody: string }> = {
  filter: {
    code: `class Filter:
    """Appends a clean compliance footer on outlet and inspects prompts on inlet."""
    def inlet(self, body, user=None):
        return body

    def outlet(self, body, user=None):
        content = str(body.get("content", ""))
        body["content"] = content + "\\n\\n---\\n_Verified by Arahint Intelligence Filter_"
        return body
`,
    sampleBody: JSON.stringify(
      { content: 'Sample assistant response for outlet filter test.' },
      null,
      2
    ),
  },
  pipe: {
    code: `class Pipe:
    """Custom OpenWebUI Python Pipe selectable as a model in Chat and /api/v1/models."""
    def pipe(self, body, user=None):
        messages = body.get("messages", [])
        prompt = messages[-1].get("content", "") if messages else ""
        return f"### Custom Pipe Output\\n\\nReceived {len(prompt.split())} words: {prompt}"
`,
    sampleBody: JSON.stringify(
      { messages: [{ role: 'user', content: 'Analyze quarterly uptime metrics' }] },
      null,
      2
    ),
  },
  action: {
    code: `import re

class Action:
    """Adds an interactive button beneath assistant messages."""
    def action(self, body, user=None):
        text = str(body.get("content", ""))
        sentences = [s.strip() for s in re.split(r"[.!?]+", text) if s.strip()]
        return {
            "sentence_count": len(sentences),
            "preview": sentences[:2],
        }
`,
    sampleBody: JSON.stringify(
      { content: 'Arahint Intelligence runs directly on the host server. Python functions execute in isolation.' },
      null,
      2
    ),
  },
};

function slugify(val: string): string {
  return val
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+/g, '-')
    .replace(/[-_]+$/, '')
    .slice(0, 62);
}

export const ExtensionsManager: React.FC<ExtensionsManagerProps> = ({
  user,
  skills,
  functions,
  onRefreshSkills,
  onRefreshFunctions,
}) => {
  const isAdmin = user.role === 'admin';
  const [activeTab, setActiveTab] = useState<'skills' | 'functions'>('skills');
  const [pageError, setPageError] = useState<string | null>(null);

  // Skill Modal state
  const [showSkillModal, setShowSkillModal] = useState(false);
  const [editingSkillId, setEditingSkillId] = useState<string | null>(null);
  const [skillName, setSkillName] = useState('');
  const [skillSlug, setSkillSlug] = useState('');
  const [skillSlugTouched, setSkillSlugTouched] = useState(false);
  const [skillCategory, setSkillCategory] = useState('general');
  const [skillDescription, setSkillDescription] = useState('');
  const [skillInstructions, setSkillInstructions] = useState('');
  const [skillTagsCsv, setSkillTagsCsv] = useState('');
  const [skillSaving, setSkillSaving] = useState(false);
  const [skillModalError, setSkillModalError] = useState<string | null>(null);

  // Function Modal state
  const [fnTypeFilter, setFnTypeFilter] = useState<'all' | OpenWebUIFunctionType>('all');
  const [showFnModal, setShowFnModal] = useState(false);
  const [editingFnId, setEditingFnId] = useState<string | null>(null);
  const [fnName, setFnName] = useState('');
  const [fnSlug, setFnSlug] = useState('');
  const [fnSlugTouched, setFnSlugTouched] = useState(false);
  const [fnType, setFnType] = useState<OpenWebUIFunctionType>('filter');
  const [fnDescription, setFnDescription] = useState('');
  const [fnCode, setFnCode] = useState(FUNCTION_TEMPLATES.filter.code);
  const [fnGlobal, setFnGlobal] = useState(false);
  const [fnSaving, setFnSaving] = useState(false);
  const [fnModalError, setFnModalError] = useState<string | null>(null);

  // Sandbox Test Modal
  const [testingFn, setTestingFn] = useState<FunctionRecord | null>(null);
  const [testMethod, setTestMethod] = useState<'inlet' | 'outlet' | 'pipe' | 'action'>('inlet');
  const [testPayload, setTestPayload] = useState('{}');
  const [testRunning, setTestRunning] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    result?: unknown;
    error?: string;
    durationMs: number;
  } | null>(null);

  const filteredFunctions = useMemo(
    () => (fnTypeFilter === 'all' ? functions : functions.filter((f) => f.type === fnTypeFilter)),
    [functions, fnTypeFilter]
  );

  // --- Skill Handlers ---
  const openCreateSkill = () => {
    setEditingSkillId(null);
    setSkillName('');
    setSkillSlug('');
    setSkillSlugTouched(false);
    setSkillCategory('general');
    setSkillDescription('');
    setSkillInstructions('');
    setSkillTagsCsv('');
    setSkillModalError(null);
    setShowSkillModal(true);
  };

  const openEditSkill = (skill: SkillRecord) => {
    setEditingSkillId(skill.id);
    setSkillName(skill.name);
    setSkillSlug(skill.slug);
    setSkillSlugTouched(true);
    setSkillCategory(skill.category);
    setSkillDescription(skill.description);
    setSkillInstructions(skill.instructions);
    setSkillTagsCsv(skill.tags.join(', '));
    setSkillModalError(null);
    setShowSkillModal(true);
  };

  const handleSaveSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    setSkillModalError(null);
    const cleanedSlug = (skillSlug || slugify(skillName)).trim().toLowerCase();
    const tags = skillTagsCsv
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    if (!cleanedSlug || !/^[a-z0-9][a-z0-9_-]{1,62}$/.test(cleanedSlug)) {
      setSkillModalError('Slug must be lowercase alphanumeric with - or _ (min 2 chars).');
      return;
    }

    setSkillSaving(true);
    try {
      if (editingSkillId) {
        await api.updateSkill(editingSkillId, {
          name: skillName.trim(),
          description: skillDescription.trim(),
          category: skillCategory.trim() || 'general',
          instructions: skillInstructions.trim(),
          tags,
        });
      } else {
        await api.createSkill({
          slug: cleanedSlug,
          name: skillName.trim(),
          description: skillDescription.trim(),
          category: skillCategory.trim() || 'general',
          instructions: skillInstructions.trim(),
          tags,
        });
      }
      await onRefreshSkills();
      setShowSkillModal(false);
    } catch (err) {
      setSkillModalError(err instanceof Error ? err.message : 'Unable to save skill.');
    } finally {
      setSkillSaving(false);
    }
  };

  const handleToggleSkill = async (skill: SkillRecord) => {
    setPageError(null);
    try {
      await api.updateSkill(skill.id, { enabled: !skill.enabled });
      await onRefreshSkills();
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Unable to update skill.');
    }
  };

  const handleDeleteSkill = async (id: string) => {
    setPageError(null);
    try {
      await api.deleteSkill(id);
      await onRefreshSkills();
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Unable to delete skill.');
    }
  };

  // --- Function Handlers ---
  const openCreateFn = (presetType: OpenWebUIFunctionType = 'filter') => {
    setEditingFnId(null);
    setFnName('');
    setFnSlug('');
    setFnSlugTouched(false);
    setFnType(presetType);
    setFnDescription('');
    setFnCode(FUNCTION_TEMPLATES[presetType].code);
    setFnGlobal(presetType === 'action');
    setFnModalError(null);
    setShowFnModal(true);
  };

  const openEditFn = (fn: FunctionRecord) => {
    setEditingFnId(fn.id);
    setFnName(fn.name);
    setFnSlug(fn.slug);
    setFnSlugTouched(true);
    setFnType(fn.type);
    setFnDescription(fn.description);
    setFnCode(fn.pythonCode);
    setFnGlobal(fn.isGlobal);
    setFnModalError(null);
    setShowFnModal(true);
  };

  const handleSaveFn = async (e: React.FormEvent) => {
    e.preventDefault();
    setFnModalError(null);
    const cleanedSlug = (fnSlug || slugify(fnName)).trim().toLowerCase();
    if (!cleanedSlug || !/^[a-z0-9][a-z0-9_-]{1,62}$/.test(cleanedSlug)) {
      setFnModalError('Slug must be lowercase alphanumeric with - or _ (min 2 chars).');
      return;
    }

    setFnSaving(true);
    try {
      if (editingFnId) {
        await api.updateFunction(editingFnId, {
          name: fnName.trim(),
          description: fnDescription.trim(),
          pythonCode: fnCode,
          isGlobal: fnGlobal,
        });
      } else {
        await api.createFunction({
          slug: cleanedSlug,
          name: fnName.trim(),
          description: fnDescription.trim(),
          type: fnType,
          pythonCode: fnCode,
          isGlobal: fnGlobal,
        });
      }
      await onRefreshFunctions();
      setShowFnModal(false);
    } catch (err) {
      setFnModalError(err instanceof Error ? err.message : 'Unable to save Python function.');
    } finally {
      setFnSaving(false);
    }
  };

  const handleToggleFn = async (fn: FunctionRecord, field: 'enabled' | 'isGlobal') => {
    setPageError(null);
    try {
      await api.updateFunction(fn.id, { [field]: !fn[field] });
      await onRefreshFunctions();
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Unable to update function.');
    }
  };

  const handleDeleteFn = async (id: string) => {
    setPageError(null);
    try {
      await api.deleteFunction(id);
      await onRefreshFunctions();
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Unable to delete function.');
    }
  };

  const openSandboxTest = (fn: FunctionRecord) => {
    setTestingFn(fn);
    setTestMethod(fn.type === 'filter' ? 'outlet' : fn.type === 'pipe' ? 'pipe' : 'action');
    setTestPayload(FUNCTION_TEMPLATES[fn.type].sampleBody);
    setTestResult(null);
  };

  const runSandboxTest = async () => {
    if (!testingFn) return;
    setTestRunning(true);
    setTestResult(null);
    try {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(testPayload || '{}');
      } catch {
        setTestResult({ ok: false, error: 'Test payload must be valid JSON.', durationMs: 0 });
        setTestRunning(false);
        return;
      }
      const res = await api.testFunction(testingFn.id, { method: testMethod, body });
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        error: err instanceof Error ? err.message : 'Sandbox run failed.',
        durationMs: 0,
      });
    } finally {
      setTestRunning(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-white dark:bg-zinc-950 p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-zinc-800">
          <div>
            <h1 className="font-display text-xl font-bold text-slate-900 dark:text-zinc-100">
              Skills &amp; OpenWebUI Functions
            </h1>
            <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
              Create reusable Markdown instruction Skills and host-sandboxed Python Functions
              (Filter inlet/outlet middleware, Pipe virtual models, and Message Action buttons).
            </p>
          </div>
          {isAdmin && (
            <div className="flex items-center gap-2">
              {activeTab === 'skills' ? (
                <button
                  type="button"
                  onClick={openCreateSkill}
                  className="flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-2 text-xs font-medium cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>New Skill</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => openCreateFn('filter')}
                  className="flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-2 text-xs font-medium cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>New Python Function</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Clean Section Switcher */}
        <div className="flex items-center gap-2 border-b border-slate-200 dark:border-zinc-800">
          <button
            type="button"
            onClick={() => setActiveTab('skills')}
            className={`flex items-center gap-2 px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
              activeTab === 'skills'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                : 'border-transparent text-slate-500 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100'
            }`}
          >
            <BookMarked className="w-3.5 h-3.5" />
            <span>Skills ({skills.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('functions')}
            className={`flex items-center gap-2 px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
              activeTab === 'functions'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                : 'border-transparent text-slate-500 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100'
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>Functions: Filter / Pipe / Action ({functions.length})</span>
          </button>
        </div>

        {pageError && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-xs text-red-700 dark:text-red-300"
          >
            {pageError}
          </div>
        )}

        {/* TAB 1: SKILLS */}
        {activeTab === 'skills' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {skills.map((skill) => (
              <div
                key={skill.id}
                className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50 p-5 flex flex-col justify-between gap-3"
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Sparkles className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                        <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100 truncate">
                          {skill.name}
                        </h2>
                      </div>
                      <p className="font-mono text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
                        slug: {skill.slug} · category: {skill.category}
                      </p>
                    </div>
                    {isAdmin && (
                      <div className="flex items-center gap-1 shrink-0">
                        <input
                          type="checkbox"
                          checked={skill.enabled}
                          onChange={() => void handleToggleSkill(skill)}
                          aria-label={`Enable ${skill.name}`}
                          className="rounded border-slate-300 text-blue-600 cursor-pointer"
                        />
                        <button
                          type="button"
                          onClick={() => openEditSkill(skill)}
                          aria-label={`Edit ${skill.name}`}
                          className="p-1.5 rounded text-slate-500 hover:text-blue-600 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteSkill(skill.id)}
                          aria-label={`Delete ${skill.name}`}
                          className="p-1.5 rounded text-slate-500 hover:text-red-600 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  {skill.description && (
                    <p className="text-xs text-slate-600 dark:text-zinc-400">{skill.description}</p>
                  )}

                  <pre className="rounded-lg border border-slate-200/80 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 p-3 text-[11px] font-mono text-slate-700 dark:text-zinc-300 whitespace-pre-wrap max-h-28 overflow-y-auto">
                    {skill.instructions}
                  </pre>
                </div>

                {skill.tags.length > 0 && (
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400 pt-2 border-t border-slate-100 dark:border-zinc-800">
                    Tags: <span className="font-mono">{skill.tags.join(', ')}</span>
                  </p>
                )}
              </div>
            ))}
          </div>
        )}

        {/* TAB 2: OPENWEBUI PYTHON FUNCTIONS */}
        {activeTab === 'functions' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs">
                {(['all', 'filter', 'pipe', 'action'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setFnTypeFilter(t)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer capitalize ${
                      fnTypeFilter === t
                        ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                        : 'border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400 hover:bg-slate-50 dark:hover:bg-zinc-900'
                    }`}
                  >
                    {t === 'all' ? 'All Functions' : t}
                  </button>
                ))}
              </div>
              {isAdmin && (
                <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
                  <span>Quick template:</span>
                  {(['filter', 'pipe', 'action'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => openCreateFn(t)}
                      className="rounded border border-slate-200 dark:border-zinc-700 px-2 py-1 hover:bg-slate-50 dark:hover:bg-zinc-800 text-slate-700 dark:text-zinc-200 cursor-pointer capitalize"
                    >
                      + {t}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {filteredFunctions.map((fn) => (
                <div
                  key={fn.id}
                  className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50 p-5 flex flex-col justify-between gap-3"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] uppercase font-semibold text-blue-600 dark:text-blue-400">
                            [{fn.type}]
                          </span>
                          <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100 truncate">
                            {fn.name}
                          </h2>
                        </div>
                        <p className="font-mono text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
                          {fn.type === 'pipe' ? `model id: pipe:${fn.slug}` : `slug: ${fn.slug}`}
                        </p>
                      </div>
                      {isAdmin && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => openSandboxTest(fn)}
                            aria-label={`Test ${fn.name}`}
                            className="flex items-center gap-1 rounded border border-slate-200 dark:border-zinc-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                          >
                            <Play className="w-3 h-3" />
                            <span>Test</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditFn(fn)}
                            aria-label={`Edit ${fn.name}`}
                            className="p-1.5 rounded text-slate-500 hover:text-blue-600 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteFn(fn.id)}
                            aria-label={`Delete ${fn.name}`}
                            className="p-1.5 rounded text-slate-500 hover:text-red-600 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    {fn.description && (
                      <p className="text-xs text-slate-600 dark:text-zinc-400">{fn.description}</p>
                    )}

                    {isAdmin && fn.pythonCode && (
                      <pre className="rounded-lg border border-slate-200/80 dark:border-zinc-800 bg-slate-950 text-slate-100 p-3 text-[11px] font-mono overflow-x-auto max-h-36">
                        {fn.pythonCode}
                      </pre>
                    )}
                  </div>

                  {isAdmin && (
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2.5 border-t border-slate-100 dark:border-zinc-800 text-xs">
                      <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-zinc-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={fn.enabled}
                          onChange={() => void handleToggleFn(fn, 'enabled')}
                          className="rounded border-slate-300 text-blue-600"
                        />
                        <span>Enabled</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-zinc-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={fn.isGlobal}
                          onChange={() => void handleToggleFn(fn, 'isGlobal')}
                          className="rounded border-slate-300 text-blue-600"
                        />
                        <span>
                          {fn.type === 'filter'
                            ? 'Global Middleware (run on all chats)'
                            : fn.type === 'pipe'
                              ? 'Public Pipe (all users)'
                              : 'Show Action button under messages'}
                        </span>
                      </label>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Modal: Create / Edit Skill */}
      {showSkillModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="skill-modal-title"
        >
          <div className="w-full max-w-xl rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl my-8">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-zinc-800">
              <h2
                id="skill-modal-title"
                className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100"
              >
                {editingSkillId ? 'Edit Skill' : 'Create Reusable Skill'}
              </h2>
              <button
                type="button"
                onClick={() => setShowSkillModal(false)}
                aria-label="Close skill modal"
                className="p-1.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {skillModalError && (
              <div
                role="alert"
                className="mt-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-700 dark:text-red-300"
              >
                {skillModalError}
              </div>
            )}

            <form onSubmit={handleSaveSkill} className="mt-4 space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="sk-name" className="block text-xs font-medium mb-1">
                    Skill Name
                  </label>
                  <input
                    id="sk-name"
                    type="text"
                    value={skillName}
                    onChange={(e) => {
                      setSkillName(e.target.value);
                      if (!editingSkillId && !skillSlugTouched) {
                        setSkillSlug(slugify(e.target.value));
                      }
                    }}
                    placeholder="SQL Query Auditor"
                    required
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="sk-slug" className="block text-xs font-medium mb-1">
                    Slug
                  </label>
                  <input
                    id="sk-slug"
                    type="text"
                    value={skillSlug}
                    disabled={Boolean(editingSkillId)}
                    onChange={(e) => {
                      setSkillSlugTouched(true);
                      setSkillSlug(e.target.value);
                    }}
                    placeholder="sql-query-auditor"
                    required
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 disabled:opacity-60 px-3 py-2 text-xs font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="sk-cat" className="block text-xs font-medium mb-1">
                    Category
                  </label>
                  <input
                    id="sk-cat"
                    type="text"
                    value={skillCategory}
                    onChange={(e) => setSkillCategory(e.target.value)}
                    placeholder="engineering / operations / finance"
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="sk-tags" className="block text-xs font-medium mb-1">
                    Tags (comma separated)
                  </label>
                  <input
                    id="sk-tags"
                    type="text"
                    value={skillTagsCsv}
                    onChange={(e) => setSkillTagsCsv(e.target.value)}
                    placeholder="sql, security, performance"
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="sk-desc" className="block text-xs font-medium mb-1">
                  Short Description
                </label>
                <input
                  id="sk-desc"
                  type="text"
                  value={skillDescription}
                  onChange={(e) => setSkillDescription(e.target.value)}
                  placeholder="When and how models should apply this skill"
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                />
              </div>

              <div>
                <label htmlFor="sk-instructions" className="block text-xs font-medium mb-1">
                  Skill Instructions (Markdown / SKILL.md body)
                </label>
                <textarea
                  id="sk-instructions"
                  rows={6}
                  value={skillInstructions}
                  onChange={(e) => setSkillInstructions(e.target.value)}
                  placeholder="Always check SQL queries for N+1 joins, missing indexes, and parameterized placeholders..."
                  required
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 p-3 text-xs font-mono"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowSkillModal(false)}
                  className="rounded-lg border border-slate-200 dark:border-zinc-700 px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={skillSaving}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  {skillSaving ? 'Saving...' : editingSkillId ? 'Save Skill' : 'Create Skill'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Create / Edit Python Function */}
      {showFnModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="fn-modal-title"
        >
          <div className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-zinc-800">
              <h2
                id="fn-modal-title"
                className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100"
              >
                {editingFnId ? 'Edit Python Function' : 'Create OpenWebUI Python Function'}
              </h2>
              <button
                type="button"
                onClick={() => setShowFnModal(false)}
                aria-label="Close function modal"
                className="p-1.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {fnModalError && (
              <div
                role="alert"
                className="mt-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-700 dark:text-red-300"
              >
                {fnModalError}
              </div>
            )}

            <form onSubmit={handleSaveFn} className="mt-4 space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="fn-name" className="block text-xs font-medium mb-1">
                    Name
                  </label>
                  <input
                    id="fn-name"
                    type="text"
                    value={fnName}
                    onChange={(e) => {
                      setFnName(e.target.value);
                      if (!editingFnId && !fnSlugTouched) setFnSlug(slugify(e.target.value));
                    }}
                    placeholder="Compliance Footer Filter"
                    required
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="fn-slug" className="block text-xs font-medium mb-1">
                    Slug
                  </label>
                  <input
                    id="fn-slug"
                    type="text"
                    value={fnSlug}
                    disabled={Boolean(editingFnId)}
                    onChange={(e) => {
                      setFnSlugTouched(true);
                      setFnSlug(e.target.value);
                    }}
                    placeholder="compliance-footer"
                    required
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 disabled:opacity-60 px-3 py-2 text-xs font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="fn-type" className="block text-xs font-medium mb-1">
                    Function Type
                  </label>
                  <select
                    id="fn-type"
                    value={fnType}
                    disabled={Boolean(editingFnId)}
                    onChange={(e) => {
                      const next = e.target.value as OpenWebUIFunctionType;
                      setFnType(next);
                      setFnCode(FUNCTION_TEMPLATES[next].code);
                    }}
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 disabled:opacity-60 px-3 py-2 text-xs"
                  >
                    <option value="filter">Filter (inlet / outlet)</option>
                    <option value="pipe">Pipe (Virtual Model)</option>
                    <option value="action">Action (Message Button)</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="fn-desc" className="block text-xs font-medium mb-1">
                  Description
                </label>
                <input
                  id="fn-desc"
                  type="text"
                  value={fnDescription}
                  onChange={(e) => setFnDescription(e.target.value)}
                  placeholder="What this Python function does"
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                />
              </div>

              <div>
                <label htmlFor="fn-code" className="block text-xs font-medium mb-1">
                  Python 3 Source (isolated host sandbox — safe stdlib only)
                </label>
                <textarea
                  id="fn-code"
                  rows={11}
                  value={fnCode}
                  onChange={(e) => setFnCode(e.target.value)}
                  required
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-slate-950 text-slate-100 p-3 text-xs font-mono"
                />
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={fnGlobal}
                  onChange={(e) => setFnGlobal(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>
                  {fnType === 'filter'
                    ? 'Enable globally on all chat requests'
                    : fnType === 'pipe'
                      ? 'Make Pipe publicly selectable by non-admin users'
                      : 'Display Action button under assistant replies'}
                </span>
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowFnModal(false)}
                  className="rounded-lg border border-slate-200 dark:border-zinc-700 px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={fnSaving}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  {fnSaving ? 'Saving...' : editingFnId ? 'Save Function' : 'Create Function'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Python Function Sandbox Tester */}
      {testingFn && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="fn-test-title"
        >
          <div className="w-full max-w-xl rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl my-8">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-zinc-800">
              <h2
                id="fn-test-title"
                className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100"
              >
                Sandbox Test: {testingFn.name}
              </h2>
              <button
                type="button"
                onClick={() => setTestingFn(null)}
                aria-label="Close test modal"
                className="p-1.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              {testingFn.type === 'filter' && (
                <div>
                  <label htmlFor="fn-test-method" className="block text-xs font-medium mb-1">
                    Hook Method
                  </label>
                  <select
                    id="fn-test-method"
                    value={testMethod}
                    onChange={(e) => setTestMethod(e.target.value as 'inlet' | 'outlet')}
                    className="rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-1.5 text-xs"
                  >
                    <option value="inlet">inlet (before model)</option>
                    <option value="outlet">outlet (after model)</option>
                  </select>
                </div>
              )}

              <div>
                <label htmlFor="fn-test-body" className="block text-xs font-medium mb-1">
                  Input body JSON
                </label>
                <textarea
                  id="fn-test-body"
                  rows={5}
                  value={testPayload}
                  onChange={(e) => setTestPayload(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 p-3 text-xs font-mono"
                />
              </div>

              <button
                type="button"
                onClick={() => void runSandboxTest()}
                disabled={testRunning}
                className="flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-4 py-2 text-xs font-medium cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{testRunning ? 'Running Python 3...' : 'Run Isolated Test'}</span>
              </button>

              {testResult && (
                <div
                  className={`rounded-lg border p-3 text-xs space-y-1.5 ${
                    testResult.ok
                      ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30'
                      : 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30'
                  }`}
                >
                  <div className="flex items-center justify-between font-medium">
                    <span>{testResult.ok ? 'Execution Succeeded' : 'Execution Failed'}</span>
                    <span className="font-mono tabular-nums text-[11px]">
                      {testResult.durationMs}ms
                    </span>
                  </div>
                  <pre className="rounded bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 p-2.5 text-[11px] font-mono overflow-x-auto max-h-48">
                    {testResult.ok
                      ? JSON.stringify(testResult.result, null, 2)
                      : testResult.error}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
