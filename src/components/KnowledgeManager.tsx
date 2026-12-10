import React, { useEffect, useRef, useState } from 'react';
import {
  Database,
  Download,
  Eye,
  FileText,
  FolderPlus,
  HardDrive,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../services/api';
import type {
  DocumentChunkView,
  KnowledgeCollection,
  KnowledgeDocument,
  PublicUser,
  RagCitation,
  StorageRuntimeSettings,
} from '../types';

interface KnowledgeManagerProps {
  user: PublicUser;
  collections: KnowledgeCollection[];
  onRefreshCollections: () => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const KnowledgeManager: React.FC<KnowledgeManagerProps> = ({
  user,
  collections,
  onRefreshCollections,
}) => {
  const [subTab, setSubTab] = useState<'documents' | 'search' | 'storage'>('documents');
  const [selectedColId, setSelectedColId] = useState<string>(collections[0]?.id || '');
  const [documents, setDocuments] = useState<KnowledgeDocument[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(false);

  // Create collection state
  const [showNewCol, setShowNewCol] = useState(false);
  const [colName, setColName] = useState('');
  const [colDesc, setColDesc] = useState('');
  const [chunkSize, setChunkSize] = useState(700);
  const [chunkOverlap, setChunkOverlap] = useState(120);

  // Add text document state
  const [showTextModal, setShowTextModal] = useState(false);
  const [docFilename, setDocFilename] = useState('');
  const [docContent, setDocContent] = useState('');
  const [uploading, setUploading] = useState(false);

  // Inspect chunks modal
  const [inspectDoc, setInspectDoc] = useState<{
    document: KnowledgeDocument;
    chunks: DocumentChunkView[];
  } | null>(null);

  // RAG search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchTopK, setSearchTopK] = useState(5);
  const [searchResults, setSearchResults] = useState<RagCitation[]>([]);
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);

  // Storage S3 state
  const [storage, setStorage] = useState<StorageRuntimeSettings | null>(null);
  const [s3Enabled, setS3Enabled] = useState(false);
  const [s3Endpoint, setS3Endpoint] = useState('');
  const [s3Region, setS3Region] = useState('us-east-1');
  const [s3Bucket, setS3Bucket] = useState('');
  const [s3AccessKeyId, setS3AccessKeyId] = useState('');
  const [s3SecretKey, setS3SecretKey] = useState('');
  const [s3ForcePathStyle, setS3ForcePathStyle] = useState(true);
  const [storageNotice, setStorageNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!selectedColId && collections.length > 0) {
      setSelectedColId(collections[0].id);
    } else if (selectedColId && !collections.some((c) => c.id === selectedColId)) {
      setSelectedColId(collections[0]?.id || '');
    }
  }, [collections, selectedColId]);

  const loadDocuments = async (colId: string) => {
    if (!colId) {
      setDocuments([]);
      return;
    }
    setLoadingDocs(true);
    try {
      const { documents: list } = await api.listDocuments(colId);
      setDocuments(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load documents.');
    } finally {
      setLoadingDocs(false);
    }
  };

  useEffect(() => {
    void loadDocuments(selectedColId);
  }, [selectedColId]);

  useEffect(() => {
    api
      .getStorageSettings()
      .then(({ storage: cfg }) => {
        setStorage(cfg);
        setS3Enabled(cfg.backend === 's3');
        setS3Endpoint(cfg.s3Endpoint);
        setS3Region(cfg.s3Region || 'us-east-1');
        setS3Bucket(cfg.s3Bucket);
        setS3ForcePathStyle(cfg.s3ForcePathStyle);
      })
      .catch(() => {});
  }, []);

  const handleCreateCollection = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (colName.trim().length < 2) {
      setError('Collection name must be at least 2 characters.');
      return;
    }
    try {
      const { collection } = await api.createCollection({
        name: colName.trim(),
        description: colDesc.trim(),
        chunkSize,
        chunkOverlap,
      });
      await onRefreshCollections();
      setSelectedColId(collection.id);
      setColName('');
      setColDesc('');
      setShowNewCol(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create collection.');
    }
  };

  const handleDeleteCollection = async (id: string) => {
    setError(null);
    try {
      await api.deleteCollection(id);
      await onRefreshCollections();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete collection.');
    }
  };

  const handleFileUpload = async (files: FileList | null) => {
    if (!files || files.length === 0 || !selectedColId) return;
    setUploading(true);
    setError(null);
    try {
      for (const file of Array.from(files)) {
        await api.uploadDocumentFile(selectedColId, file);
      }
      await Promise.all([loadDocuments(selectedColId), onRefreshCollections()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload document.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleCreateTextDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedColId) return;
    setError(null);
    if (!docFilename.trim() || docContent.trim().length < 10) {
      setError('Provide a document filename and at least 10 characters of text.');
      return;
    }
    setUploading(true);
    try {
      await api.createTextDocument(selectedColId, {
        filename: docFilename.trim(),
        content: docContent.trim(),
        mimeType: docFilename.endsWith('.json') ? 'application/json' : 'text/markdown',
      });
      await Promise.all([loadDocuments(selectedColId), onRefreshCollections()]);
      setDocFilename('');
      setDocContent('');
      setShowTextModal(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to index document.');
    } finally {
      setUploading(false);
    }
  };

  const handleInspectChunks = async (docId: string) => {
    try {
      const data = await api.getDocumentChunks(docId);
      setInspectDoc(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load chunks.');
    }
  };

  const handleDeleteDoc = async (docId: string) => {
    try {
      await api.deleteDocument(docId);
      await Promise.all([loadDocuments(selectedColId), onRefreshCollections()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete document.');
    }
  };

  const handleRagSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    setError(null);
    try {
      const res = await api.searchKnowledge({
        query: searchQuery.trim(),
        collectionIds: selectedColId ? [selectedColId] : undefined,
        topK: searchTopK,
      });
      setSearchResults(res.matches);
      setHasSearched(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed.');
    } finally {
      setSearching(false);
    }
  };

  const handleSaveStorage = async (e: React.FormEvent) => {
    e.preventDefault();
    setStorageNotice(null);
    try {
      const { storage: updated } = await api.updateStorageSettings({
        enabled: s3Enabled,
        endpoint: s3Endpoint,
        region: s3Region,
        bucket: s3Bucket,
        accessKeyId: s3AccessKeyId,
        secretAccessKey: s3SecretKey || undefined,
        forcePathStyle: s3ForcePathStyle,
      });
      setStorage(updated);
      setS3SecretKey('');
      setStorageNotice({
        ok: true,
        text: `Storage settings saved. Active backend: ${updated.backend.toUpperCase()}.`,
      });
    } catch (err) {
      setStorageNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to save storage settings.',
      });
    }
  };

  const handleTestS3 = async () => {
    setStorageNotice(null);
    try {
      const res = await api.testStorageConnection();
      setStorageNotice({ ok: res.ok, text: res.message });
    } catch (err) {
      setStorageNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Connection test failed.',
      });
    }
  };

  const activeCollection = collections.find((c) => c.id === selectedColId) || null;

  return (
    <div className="flex-1 overflow-y-auto bg-white dark:bg-zinc-950 p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-zinc-800">
          <div>
            <h1 className="font-display text-xl font-bold text-slate-900 dark:text-zinc-100">
              Documents &amp; File Library
            </h1>
            <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
              {collections.length} {collections.length === 1 ? 'folder' : 'folders'} · Storage location:{' '}
              {storage?.backend === 's3'
                ? `Cloud Storage (${storage.s3Bucket})`
                : 'Local Server Storage'}
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-zinc-900 border border-slate-200/80 dark:border-zinc-800">
            {(
              [
                { id: 'documents', label: 'Files & Folders' },
                { id: 'search', label: 'Search Documents' },
                { id: 'storage', label: 'Cloud Storage' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  subTab === tab.id
                    ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 shadow-2xs'
                    : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-xs text-red-700 dark:text-red-300"
          >
            {error}
          </div>
        )}

        {subTab === 'documents' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Collections Rail */}
            <div className="lg:col-span-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  Collections
                </h2>
                <button
                  type="button"
                  onClick={() => setShowNewCol((v) => !v)}
                  className="flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 text-xs font-medium cursor-pointer"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  <span>New Collection</span>
                </button>
              </div>

              {showNewCol && (
                <form
                  onSubmit={handleCreateCollection}
                  className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 p-4 space-y-3"
                >
                  <div>
                    <label
                      htmlFor="col-name"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                    >
                      Collection Name
                    </label>
                    <input
                      id="col-name"
                      type="text"
                      value={colName}
                      onChange={(e) => setColName(e.target.value)}
                      placeholder="e.g. Engineering Runbooks"
                      required
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="col-desc"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                    >
                      Description
                    </label>
                    <input
                      id="col-desc"
                      type="text"
                      value={colDesc}
                      onChange={(e) => setColDesc(e.target.value)}
                      placeholder="Short summary of indexed docs"
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label
                        htmlFor="col-chunk-size"
                        className="block text-[11px] font-medium text-slate-600 dark:text-zinc-400 mb-1"
                      >
                        Chunk Size
                      </label>
                      <input
                        id="col-chunk-size"
                        type="number"
                        min={150}
                        max={3000}
                        value={chunkSize}
                        onChange={(e) => setChunkSize(Number(e.target.value))}
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="col-chunk-overlap"
                        className="block text-[11px] font-medium text-slate-600 dark:text-zinc-400 mb-1"
                      >
                        Overlap
                      </label>
                      <input
                        id="col-chunk-overlap"
                        type="number"
                        min={0}
                        max={600}
                        value={chunkOverlap}
                        onChange={(e) => setChunkOverlap(Number(e.target.value))}
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowNewCol(false)}
                      className="rounded-lg border border-slate-200 dark:border-zinc-700 px-3 py-1.5 text-xs text-slate-600 dark:text-zinc-300 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 text-xs font-medium cursor-pointer"
                    >
                      Create
                    </button>
                  </div>
                </form>
              )}

              <div className="divide-y divide-slate-200/80 dark:divide-zinc-800 rounded-xl border border-slate-200 dark:border-zinc-800 overflow-hidden">
                {collections.length === 0 ? (
                  <p className="p-4 text-xs text-slate-500 dark:text-zinc-400">
                    Create your first knowledge collection to start indexing documents.
                  </p>
                ) : (
                  collections.map((col) => {
                    const active = col.id === selectedColId;
                    return (
                      <div
                        key={col.id}
                        className={`flex items-start justify-between gap-2 p-3.5 transition-colors ${
                          active
                            ? 'bg-blue-50/60 dark:bg-blue-950/30'
                            : 'bg-white dark:bg-zinc-950 hover:bg-slate-50 dark:hover:bg-zinc-900/70'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedColId(col.id)}
                          className="flex-1 text-left min-w-0 cursor-pointer"
                        >
                          <p
                            className={`text-sm font-semibold truncate ${
                              active
                                ? 'text-blue-700 dark:text-blue-400'
                                : 'text-slate-900 dark:text-zinc-100'
                            }`}
                          >
                            {col.name}
                          </p>
                          {col.description && (
                            <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400 line-clamp-2">
                              {col.description}
                            </p>
                          )}
                          <p className="mt-1.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                            {col.documentCount} docs · {col.chunkCount} chunks · {col.chunkSize}c
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteCollection(col.id)}
                          aria-label={`Delete collection ${col.name}`}
                          className="p-1.5 rounded text-slate-400 hover:text-red-600 dark:hover:text-red-400 cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Documents Table */}
            <div className="lg:col-span-8 space-y-4">
              {activeCollection ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900 dark:text-zinc-100">
                        {activeCollection.name}
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-zinc-400">
                        Upload Markdown, text, code, CSV, or JSON files for automatic chunking and
                        embedding.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        ref={fileInputRef}
                        type="file"
                        multiple
                        accept=".txt,.md,.markdown,.json,.csv,.ts,.tsx,.js,.py,.html,.yml,.yaml"
                        onChange={(e) => void handleFileUpload(e.target.files)}
                        className="hidden"
                        id="rag-file-upload"
                      />
                      <button
                        type="button"
                        disabled={uploading}
                        onClick={() => fileInputRef.current?.click()}
                        className="flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-200 cursor-pointer"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        <span>{uploading ? 'Indexing...' : 'Upload File'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowTextModal(true)}
                        className="flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90 px-3 py-1.5 text-xs font-medium cursor-pointer"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>Add Markdown</span>
                      </button>
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 dark:border-zinc-800 overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-slate-500 dark:text-zinc-400">
                          <th className="py-2.5 px-4 font-medium">Document</th>
                          <th className="py-2.5 px-3 font-medium">Storage</th>
                          <th className="py-2.5 px-3 font-medium text-right">Size</th>
                          <th className="py-2.5 px-3 font-medium text-right">Chunks</th>
                          <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200/80 dark:divide-zinc-800">
                        {loadingDocs ? (
                          <tr>
                            <td colSpan={5} className="py-8 text-center text-slate-400">
                              Loading documents...
                            </td>
                          </tr>
                        ) : documents.length === 0 ? (
                          <tr>
                            <td
                              colSpan={5}
                              className="py-10 text-center text-slate-500 dark:text-zinc-400"
                            >
                              No documents in this collection yet. Upload a file or paste Markdown
                              to index it for RAG.
                            </td>
                          </tr>
                        ) : (
                          documents.map((doc) => (
                            <tr
                              key={doc.id}
                              className="hover:bg-slate-50/70 dark:hover:bg-zinc-900/60"
                            >
                              <td className="py-3 px-4 font-medium text-slate-900 dark:text-zinc-100">
                                {doc.filename}
                              </td>
                              <td className="py-3 px-3 text-slate-600 dark:text-zinc-400 font-mono">
                                {doc.storageBackend === 's3' ? 'S3' : 'Local'}
                              </td>
                              <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-zinc-400">
                                {formatBytes(doc.sizeBytes)}
                              </td>
                              <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-zinc-100">
                                {doc.chunkCount}
                              </td>
                              <td className="py-3 px-4 text-right">
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => void handleInspectChunks(doc.id)}
                                    aria-label={`Inspect chunks for ${doc.filename}`}
                                    className="p-1.5 rounded text-slate-500 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                                  >
                                    <Eye className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void api.downloadDocument(doc.id, doc.filename)}
                                    aria-label={`Download ${doc.filename}`}
                                    className="p-1.5 rounded text-slate-500 hover:text-slate-900 dark:hover:text-zinc-100 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                                  >
                                    <Download className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteDoc(doc.id)}
                                    aria-label={`Delete ${doc.filename}`}
                                    className="p-1.5 rounded text-slate-500 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-10 text-center text-sm text-slate-500 dark:text-zinc-400">
                  Select or create a collection to manage documents.
                </div>
              )}
            </div>
          </div>
        )}

        {subTab === 'search' && (
          <div className="space-y-5">
            <form
              onSubmit={handleRagSearch}
              className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-end"
            >
              <div className="flex-1">
                <label
                  htmlFor="rag-search-query"
                  className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                >
                  Test Hybrid Semantic + BM25 Retrieval
                </label>
                <input
                  id="rag-search-query"
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Ask a question or enter keywords to inspect top ranked chunks..."
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3.5 py-2.5 text-sm text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
                />
              </div>
              <div className="w-full sm:w-28">
                <label
                  htmlFor="rag-top-k"
                  className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                >
                  Top K
                </label>
                <input
                  id="rag-top-k"
                  type="number"
                  min={1}
                  max={12}
                  value={searchTopK}
                  onChange={(e) => setSearchTopK(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2.5 text-sm font-mono tabular-nums"
                />
              </div>
              <button
                type="submit"
                disabled={searching || !searchQuery.trim()}
                className="flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-5 py-2.5 text-sm font-medium cursor-pointer"
              >
                <Search className="w-4 h-4" />
                <span>{searching ? 'Searching...' : 'Run Retrieval'}</span>
              </button>
            </form>

            {hasSearched && searchResults.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-zinc-400 py-8 text-center">
                No chunks matched that query above threshold.
              </p>
            ) : (
              <div className="space-y-3">
                {searchResults.map((hit, idx) => (
                  <div
                    key={`${hit.chunkId}-${idx}`}
                    className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/70 p-4 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-900 dark:text-zinc-100">
                        #{idx + 1} · {hit.documentName} · {hit.collectionName}
                      </span>
                      <span className="font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                        Score {(hit.score * 100).toFixed(1)}% · Chunk #{hit.chunkIndex + 1}
                      </span>
                    </div>
                    <p className="text-xs sm:text-sm leading-relaxed text-slate-700 dark:text-zinc-300 whitespace-pre-wrap">
                      {hit.excerpt}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {subTab === 'storage' && (
          <div className="max-w-2xl space-y-5">
            <div className="flex items-start gap-3 pb-4 border-b border-slate-200 dark:border-zinc-800">
              {storage?.backend === 's3' ? (
                <Database className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
              ) : (
                <HardDrive className="w-5 h-5 text-slate-600 dark:text-zinc-400 shrink-0 mt-0.5" />
              )}
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-zinc-100">
                  S3-Compatible Object Storage
                </h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400 leading-relaxed">
                  Persist uploaded knowledge documents to AWS S3, MinIO, Cloudflare R2, or
                  DigitalOcean Spaces using presigned downloads. Falls back to confined local host
                  storage under DATA_DIR/uploads when disabled.
                </p>
              </div>
            </div>

            {user.role !== 'admin' ? (
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Only Host Administrators can modify S3 object storage configuration.
              </p>
            ) : (
              <form onSubmit={handleSaveStorage} className="space-y-4">
                <label className="flex items-center gap-2.5 text-sm font-medium text-slate-900 dark:text-zinc-100 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={s3Enabled}
                    onChange={(e) => setS3Enabled(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                  />
                  <span>Enable S3-Compatible Object Storage for new uploads</span>
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="s3-endpoint"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                    >
                      Custom Endpoint (MinIO / R2 / Spaces)
                    </label>
                    <input
                      id="s3-endpoint"
                      type="url"
                      value={s3Endpoint}
                      onChange={(e) => setS3Endpoint(e.target.value)}
                      placeholder="https://s3.us-east-1.amazonaws.com"
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="s3-region"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                    >
                      Region
                    </label>
                    <input
                      id="s3-region"
                      type="text"
                      value={s3Region}
                      onChange={(e) => setS3Region(e.target.value)}
                      placeholder="us-east-1"
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="s3-bucket"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                    >
                      Bucket Name
                    </label>
                    <input
                      id="s3-bucket"
                      type="text"
                      value={s3Bucket}
                      onChange={(e) => setS3Bucket(e.target.value)}
                      placeholder="arahint-knowledge-docs"
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="s3-access-key"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                    >
                      Access Key ID
                    </label>
                    <input
                      id="s3-access-key"
                      type="text"
                      value={s3AccessKeyId}
                      onChange={(e) => setS3AccessKeyId(e.target.value)}
                      placeholder={storage?.s3Configured ? 'Saved on host server' : 'AKIA...'}
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs font-mono"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="s3-secret-key"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                  >
                    Secret Access Key (stored server-side only)
                  </label>
                  <input
                    id="s3-secret-key"
                    type="password"
                    value={s3SecretKey}
                    onChange={(e) => setS3SecretKey(e.target.value)}
                    placeholder={
                      storage?.s3Configured
                        ? 'Leave blank to keep saved secret'
                        : 'Enter S3 secret access key'
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs font-mono"
                  />
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-zinc-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={s3ForcePathStyle}
                    onChange={(e) => setS3ForcePathStyle(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  <span>Force Path-Style URLs (recommended for self-hosted MinIO)</span>
                </label>

                {storageNotice && (
                  <div
                    role="status"
                    className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                      storageNotice.ok
                        ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
                        : 'border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
                    }`}
                  >
                    {storageNotice.text}
                  </div>
                )}

                <div className="flex items-center gap-2 pt-2">
                  <button
                    type="submit"
                    className="rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 text-xs font-medium cursor-pointer"
                  >
                    Save Storage Settings
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleTestS3()}
                    className="rounded-lg border border-slate-200 dark:border-zinc-700 px-4 py-2 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-900 cursor-pointer"
                  >
                    Test Bucket Connection
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>

      {/* Add Markdown / Text Document Modal */}
      {showTextModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-doc-title"
        >
          <div className="w-full max-w-xl rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <h2
                id="add-doc-title"
                className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100"
              >
                Add Markdown or Text Document
              </h2>
              <button
                type="button"
                onClick={() => setShowTextModal(false)}
                aria-label="Close document modal"
                className="p-1.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateTextDoc} className="mt-4 space-y-4">
              <div>
                <label
                  htmlFor="doc-filename"
                  className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                >
                  Document Filename
                </label>
                <input
                  id="doc-filename"
                  type="text"
                  value={docFilename}
                  onChange={(e) => setDocFilename(e.target.value)}
                  placeholder="deployment-checklist.md"
                  required
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor="doc-content"
                  className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                >
                  Content
                </label>
                <textarea
                  id="doc-content"
                  rows={8}
                  value={docContent}
                  onChange={(e) => setDocContent(e.target.value)}
                  placeholder="Paste technical documentation, architecture notes, or JSON specs..."
                  required
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 p-3 text-sm font-mono"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowTextModal(false)}
                  className="rounded-lg border border-slate-200 dark:border-zinc-700 px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={uploading}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  {uploading ? 'Indexing...' : 'Save & Index'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Chunk Inspector Modal */}
      {inspectDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="inspect-chunks-title"
        >
          <div className="w-full max-w-2xl max-h-[82vh] flex flex-col rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-xl">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-zinc-800">
              <div>
                <h2
                  id="inspect-chunks-title"
                  className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100"
                >
                  {inspectDoc.document.filename}
                </h2>
                <p className="text-xs text-slate-500 dark:text-zinc-400 font-mono tabular-nums">
                  {inspectDoc.chunks.length} chunks · {inspectDoc.document.storageBackend.toUpperCase()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectDoc(null)}
                aria-label="Close chunk inspector"
                className="p-1.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-6 space-y-3">
              {inspectDoc.chunks.map((ch) => (
                <div
                  key={ch.id}
                  className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 p-3.5 space-y-1.5"
                >
                  <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                    Chunk #{ch.chunkIndex + 1} · ~{ch.tokenEstimate} tokens ·{' '}
                    {ch.hasEmbedding ? 'Vector + BM25' : 'BM25 Lexical'}
                  </p>
                  <p className="text-xs leading-relaxed text-slate-800 dark:text-zinc-200 whitespace-pre-wrap">
                    {ch.content}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
