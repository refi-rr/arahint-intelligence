import React, { useEffect, useMemo, useState } from 'react';
import { BarChart3, Download, Image as ImageIcon, Maximize2, X } from 'lucide-react';
import { buildSandboxedChartDocument, type ToolVisualOutput } from '../utils/toolRichOutput';

interface ToolVisualEmbedProps {
  visuals: ToolVisualOutput[];
  compact?: boolean;
}

function slugifyFilename(title: string, ext: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${base || 'chart'}.${ext}`;
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const ToolVisualEmbed: React.FC<ToolVisualEmbedProps> = React.memo(
  ({ visuals, compact = false }) => {
    const [expanded, setExpanded] = useState<ToolVisualOutput | null>(null);

    const preparedVisuals = useMemo(
      () =>
        visuals.map((visual) => {
          const isHtml = visual.kind === 'html' && Boolean(visual.html);
          return {
            visual,
            isHtml,
            srcDoc: isHtml ? buildSandboxedChartDocument(visual.html!, visual.title) : '',
          };
        }),
      [visuals]
    );

    useEffect(() => {
      if (!expanded) return;
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          setExpanded(null);
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, [expanded]);

    if (!preparedVisuals.length) return null;

  const handleDownload = (visual: ToolVisualOutput) => {
    if (visual.kind === 'html' && visual.html) {
      const fullDoc = buildSandboxedChartDocument(visual.html, visual.title);
      const blob = new Blob([fullDoc], { type: 'text/html;charset=utf-8' });
      triggerDownload(blob, slugifyFilename(visual.title, 'html'));
      return;
    }
    if (visual.kind === 'image' && visual.imageSrc) {
      const link = document.createElement('a');
      link.href = visual.imageSrc;
      const mimeMatch = visual.imageSrc.match(/^data:image\/([a-z0-9]+);/i);
      const ext = mimeMatch?.[1]?.replace('jpeg', 'jpg') || 'png';
      link.download = slugifyFilename(visual.title, ext);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }
  };

  return (
    <>
      <div className="mt-2.5 space-y-3" data-testid="tool-visual-embeds">
        {preparedVisuals.map(({ visual, isHtml, srcDoc }) => {

          return (
            <div
              key={visual.id}
              className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-950 overflow-hidden shadow-sm"
              data-testid="tool-visual-card"
            >
              <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-zinc-900/95 border-b border-zinc-800">
                <div className="flex items-center gap-2 min-w-0">
                  {isHtml ? (
                    <BarChart3 className="w-4 h-4 text-indigo-400 shrink-0" />
                  ) : (
                    <ImageIcon className="w-4 h-4 text-emerald-400 shrink-0" />
                  )}
                  <span className="text-xs font-semibold text-zinc-100 truncate">
                    {visual.title}
                  </span>
                  <span className="text-[10px] font-mono text-zinc-400 shrink-0 hidden sm:inline">
                    {isHtml ? 'Interactive Chart' : 'Generated Image'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleDownload(visual)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-zinc-300 hover:text-white hover:bg-zinc-800 transition-colors"
                    title={isHtml ? 'Download standalone HTML chart' : 'Download image'}
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">{isHtml ? 'HTML' : 'Save'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setExpanded(visual)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-zinc-300 hover:text-white hover:bg-zinc-800 transition-colors"
                    title="Expand full view"
                    data-testid="tool-visual-expand-btn"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Expand</span>
                  </button>
                </div>
              </div>

              {isHtml ? (
                <iframe
                  title={visual.title}
                  srcDoc={srcDoc}
                  sandbox="allow-scripts"
                  referrerPolicy="no-referrer"
                  loading="lazy"
                  data-testid="tool-visual-iframe"
                  className={`w-full border-0 bg-zinc-950 block ${
                    compact ? 'h-[360px]' : 'h-[460px] sm:h-[520px]'
                  }`}
                />
              ) : visual.imageSrc ? (
                <div className="bg-zinc-950 p-2 flex items-center justify-center">
                  <img
                    src={visual.imageSrc}
                    alt={visual.title}
                    onClick={() => setExpanded(visual)}
                    data-testid="tool-visual-image"
                    className={`w-full object-contain rounded cursor-zoom-in ${
                      compact ? 'max-h-[340px]' : 'max-h-[520px]'
                    }`}
                  />
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {expanded && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label={expanded.title}
          data-testid="tool-visual-modal"
          onClick={() => setExpanded(null)}
        >
          <div
            className="w-[94vw] max-w-6xl h-[88vh] rounded-2xl border border-zinc-700 bg-zinc-950 shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 px-4 py-3 bg-zinc-900 border-b border-zinc-800 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                {expanded.kind === 'html' ? (
                  <BarChart3 className="w-4 h-4 text-indigo-400 shrink-0" />
                ) : (
                  <ImageIcon className="w-4 h-4 text-emerald-400 shrink-0" />
                )}
                <h3 className="text-sm font-semibold text-zinc-100 truncate">
                  {expanded.title}
                </h3>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleDownload(expanded)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-200 bg-zinc-800 hover:bg-zinc-700 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download
                </button>
                <button
                  type="button"
                  onClick={() => setExpanded(null)}
                  className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors"
                  aria-label="Close chart preview"
                  data-testid="tool-visual-modal-close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 min-h-0 bg-zinc-950">
              {expanded.kind === 'html' && expanded.html ? (
                <iframe
                  title={`${expanded.title} (Expanded)`}
                  srcDoc={buildSandboxedChartDocument(expanded.html, expanded.title)}
                  sandbox="allow-scripts"
                  referrerPolicy="no-referrer"
                  className="w-full h-full border-0 bg-zinc-950 block"
                />
              ) : expanded.imageSrc ? (
                <div className="w-full h-full flex items-center justify-center p-4">
                  <img
                    src={expanded.imageSrc}
                    alt={expanded.title}
                    className="max-w-full max-h-full object-contain"
                  />
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </>
    );
  }
);

ToolVisualEmbed.displayName = 'ToolVisualEmbed';
