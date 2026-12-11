import React, { useRef, useState } from 'react';
import { FileText, Loader2, Paperclip, Send, X } from 'lucide-react';
import type { ChatAttachment } from '../types';

interface ChatComposerProps {
  disabledNoModels: boolean;
  streaming: boolean;
  uploadingAttachments: boolean;
  pendingAttachments: ChatAttachment[];
  onRemoveAttachment: (id: string) => void;
  onFilesSelected: (files: FileList | File[]) => void;
  onSubmitPrompt: (text: string) => Promise<boolean> | boolean;
  formatAttachmentBytes: (bytes: number) => string;
}

export const ChatComposer: React.FC<ChatComposerProps> = React.memo(
  ({
    disabledNoModels,
    streaming,
    uploadingAttachments,
    pendingAttachments,
    onRemoveAttachment,
    onFilesSelected,
    onSubmitPrompt,
    formatAttachmentBytes,
  }) => {
    const [input, setInput] = useState('');
    const fileInputRef = useRef<HTMLInputElement>(null);

    const handleSubmit = async () => {
      const trimmed = input.trim();
      if (
        (!trimmed && pendingAttachments.length === 0) ||
        streaming ||
        uploadingAttachments ||
        disabledNoModels
      ) {
        return;
      }
      const prevInput = input;
      setInput('');
      const accepted = await onSubmitPrompt(trimmed);
      if (!accepted) {
        setInput(prevInput);
      }
    };

    return (
      <div className="shrink-0 px-4 sm:px-6 pb-4 pt-2 border-t border-slate-100 dark:border-zinc-900 bg-white dark:bg-zinc-950">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSubmit();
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
                      onClick={() => onRemoveAttachment(att.id)}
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
                      onClick={() => onRemoveAttachment(att.id)}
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
              if (e.target.files) {
                onFilesSelected(e.target.files);
                e.target.value = '';
              }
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
                disabledNoModels ||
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
              disabled={disabledNoModels}
              onChange={(e) => setInput(e.target.value)}
              onPaste={(e) => {
                const files = e.clipboardData?.files;
                if (files && files.length > 0) {
                  e.preventDefault();
                  onFilesSelected(files);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
              placeholder={
                disabledNoModels
                  ? 'No authorized models assigned yet...'
                  : 'Send a message, or attach / paste files & images... (Shift+Enter for new line)'
              }
              className="flex-1 min-w-0 resize-none bg-transparent px-2 py-1.5 text-base sm:text-sm text-slate-900 dark:text-zinc-100 caret-slate-900 dark:caret-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none max-h-48 disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={
                streaming ||
                uploadingAttachments ||
                (!input.trim() && pendingAttachments.length === 0) ||
                disabledNoModels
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
    );
  }
);

ChatComposer.displayName = 'ChatComposer';
