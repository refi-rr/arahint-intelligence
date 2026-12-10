import React, { useMemo, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Cloud,
  Database,
  Globe,
  Layers,
  Search,
} from 'lucide-react';
import type { IntegrationPresetItem } from '../types';

interface IntegrationCatalogPanelProps {
  presets: IntegrationPresetItem[];
  isAdmin: boolean;
  onSelectPreset: (preset: IntegrationPresetItem) => void;
}

const CATEGORIES = [
  'All',
  'Databases',
  'NoSQL & Cache',
  'Search & Observability',
  'Cloud & Data Lake',
  'SaaS & APIs',
] as const;

function CategoryIcon({ category }: { category: IntegrationPresetItem['category'] }) {
  switch (category) {
    case 'Databases':
      return <Database className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />;
    case 'NoSQL & Cache':
      return <Layers className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />;
    case 'Search & Observability':
      return <Activity className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />;
    case 'Cloud & Data Lake':
      return <Cloud className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />;
    default:
      return <Globe className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />;
  }
}

export const IntegrationCatalogPanel: React.FC<IntegrationCatalogPanelProps> = ({
  presets,
  isAdmin,
  onSelectPreset,
}) => {
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<(typeof CATEGORIES)[number]>('All');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return presets.filter((p) => {
      if (selectedCategory !== 'All' && p.category !== selectedCategory) return false;
      if (!q) return true;
      const hay = `${p.name} ${p.kind} ${p.shortDesc} ${p.defaultTags.join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }, [presets, search, selectedCategory]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                selectedCategory === cat
                  ? 'bg-slate-900 dark:bg-zinc-100 text-white dark:text-zinc-900'
                  : 'border border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400 hover:bg-slate-50 dark:hover:bg-zinc-900'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="relative w-64">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search connectors (Mongo, Stripe...)"
            aria-label="Search integration catalog"
            className="w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 pl-8 pr-3 py-1.5 text-xs"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {filtered.map((preset) => (
          <div
            key={preset.id}
            className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-4 flex flex-col justify-between gap-3 hover:border-slate-300 dark:hover:border-zinc-700 transition-colors"
          >
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <CategoryIcon category={preset.category} />
                  <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-zinc-100 truncate">
                    {preset.name}
                  </h3>
                </div>
                <span className="font-mono text-[10px] uppercase text-slate-500 dark:text-zinc-400 shrink-0">
                  {preset.kind.replace('_', ' ')}
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-zinc-400 leading-relaxed">
                {preset.shortDesc}
              </p>
            </div>

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-zinc-800/80">
              <span className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">
                Strict Read-Only
              </span>
              {isAdmin ? (
                <button
                  type="button"
                  onClick={() => onSelectPreset(preset)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  <span>Use Preset</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              ) : (
                <span className="text-[11px] text-slate-400">Admin setup</span>
              )}
            </div>
          </div>
        ))}
      </div>

      {filtered.length === 0 && (
        <div className="py-12 text-center text-xs text-slate-500 dark:text-zinc-400">
          No integrations match "{search}".
        </div>
      )}
    </div>
  );
};
