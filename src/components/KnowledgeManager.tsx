import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Database,
  Download,
  Eye,
  FileText,
  FolderPlus,
  HardDrive,
  Layers,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { api } from '../services/api';
import type {
  DocumentChunkView,
  KnowledgeCollection,
  KnowledgeDocument,
  PgVectorRuntimeSettings,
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
  const [subTab, setSubTab] = useState<'documents' | 'search' | 'flow' | 'storage'>('documents');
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
  const [searchLatencyMs, setSearchLatencyMs] = useState<number | null>(null);
  const [searchEngineUsed, setSearchEngineUsed] = useState<string>('embedded-hybrid');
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

  // PostgreSQL pgvector state
  const [pgvector, setPgvector] = useState<PgVectorRuntimeSettings | null>(null);
  const [pgEnabled, setPgEnabled] = useState(false);
  const [pgHost, setPgHost] = useState('host.docker.internal');
  const [pgPort, setPgPort] = useState(5432);
  const [pgDatabase, setPgDatabase] = useState('arahint');
  const [pgUser, setPgUser] = useState('arahint');
  const [pgPassword, setPgPassword] = useState('');
  const [pgSsl, setPgSsl] = useState(false);
  const [pgNotice, setPgNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [pgBusy, setPgBusy] = useState(false);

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
      .then(({ storage: cfg, pgvector: pgCfg }) => {
        setStorage(cfg);
        setS3Enabled(cfg.backend === 's3');
        setS3Endpoint(cfg.s3Endpoint);
        setS3Region(cfg.s3Region || 'us-east-1');
        setS3Bucket(cfg.s3Bucket);
        setS3ForcePathStyle(cfg.s3ForcePathStyle);
        if (pgCfg) {
          setPgvector(pgCfg);
          setPgEnabled(pgCfg.enabled);
          setPgHost(pgCfg.host || 'host.docker.internal');
          setPgPort(pgCfg.port || 5432);
          setPgDatabase(pgCfg.database || 'arahint');
          setPgUser(pgCfg.user || 'arahint');
          setPgSsl(pgCfg.ssl);
        }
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
      setSearchLatencyMs(res.latencyMs ?? null);
      setSearchEngineUsed(res.vectorEngine || 'embedded-hybrid');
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
        text: `S3 Object Storage settings saved. Active file archive: ${updated.backend.toUpperCase()}.`,
      });
    } catch (err) {
      setStorageNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to save S3 storage settings.',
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

  const handleSavePgVector = async (e: React.FormEvent) => {
    e.preventDefault();
    setPgNotice(null);
    setPgBusy(true);
    try {
      const { pgvector: updated } = await api.updatePgVectorSettings({
        enabled: pgEnabled,
        host: pgHost,
        port: pgPort,
        database: pgDatabase,
        user: pgUser,
        password: pgPassword || undefined,
        ssl: pgSsl,
      });
      setPgvector(updated);
      setPgPassword('');
      setPgNotice({
        ok: true,
        text: updated.pgvectorExtensionReady
          ? `PostgreSQL pgvector active (${updated.host}:${updated.port}/${updated.database}) · ${updated.indexedVectorCount} vector chunks indexed.`
          : 'PostgreSQL pgvector configuration saved. Embedded Hybrid Engine stays active until Postgres container is reachable.',
      });
    } catch (err) {
      setPgNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to save pgvector settings.',
      });
    } finally {
      setPgBusy(false);
    }
  };

  const handleTestPgVector = async () => {
    setPgNotice(null);
    setPgBusy(true);
    try {
      const res = await api.testPgVectorConnection();
      setPgvector(res.pgvectorStatus);
      setPgNotice({ ok: res.ok, text: res.message });
    } catch (err) {
      setPgNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'PostgreSQL pgvector test failed.',
      });
    } finally {
      setPgBusy(false);
    }
  };

  const handleSyncPgVector = async () => {
    setPgNotice(null);
    setPgBusy(true);
    try {
      const res = await api.syncPgVectorChunks();
      setPgvector(res.pgvector);
      setPgNotice({ ok: res.ok, text: res.message });
    } catch (err) {
      setPgNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Vector sync failed.',
      });
    } finally {
      setPgBusy(false);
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
              {collections.length} {collections.length === 1 ? 'folder' : 'folders'} · File Archive:{' '}
              <span className="font-medium text-slate-700 dark:text-zinc-300">
                {storage?.backend === 's3'
                  ? `S3 Bucket (${storage.s3Bucket})`
                  : 'Local Server Archive'}
              </span>{' '}
              · Vector Index:{' '}
              <span className="font-medium text-slate-700 dark:text-zinc-300">
                {pgvector?.activeBackend === 'pgvector'
                  ? `PostgreSQL pgvector (${pgvector.indexedVectorCount} vectors)`
                  : 'Hybrid Vector + Keyword Engine (768-dim)'}
              </span>
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-zinc-900 border border-slate-200/80 dark:border-zinc-800">
            {(
              [
                { id: 'documents', label: 'Files & Folders' },
                { id: 'search', label: 'Search Documents' },
                { id: 'flow', label: 'How It Works (S3 + PG Vector)' },
                { id: 'storage', label: 'S3 & Vector DB Setup' },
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
                  Document Folders
                </h2>
                <button
                  type="button"
                  onClick={() => setShowNewCol((v) => !v)}
                  className="flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 text-xs font-medium cursor-pointer"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  <span>New Folder</span>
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
                      Folder Name
                    </label>
                    <input
                      id="col-name"
                      type="text"
                      value={colName}
                      onChange={(e) => setColName(e.target.value)}
                      placeholder="e.g. Company SOP & Policies"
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
                      placeholder="Short summary of documents in this folder"
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label
                        htmlFor="col-chunk-size"
                        className="block text-[11px] font-medium text-slate-600 dark:text-zinc-400 mb-1"
                      >
                        Passage Size (chars)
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
                        Context Overlap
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
                    Create your first document folder to start uploading files.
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
                            {col.documentCount} files · {col.chunkCount} vector passages
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteCollection(col.id)}
                          aria-label={`Delete folder ${col.name}`}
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
                        Every uploaded file is archived to S3 and immediately converted into 768-dim
                        vectors with section headings preserved.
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
                        <span>{uploading ? 'Converting to Vector...' : 'Upload File'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowTextModal(true)}
                        className="flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90 px-3 py-1.5 text-xs font-medium cursor-pointer"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>Add Note / Document</span>
                      </button>
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 dark:border-zinc-800 overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-slate-500 dark:text-zinc-400">
                          <th className="py-2.5 px-4 font-medium">Document</th>
                          <th className="py-2.5 px-3 font-medium">File Archive</th>
                          <th className="py-2.5 px-3 font-medium">Vector Status</th>
                          <th className="py-2.5 px-3 font-medium text-right">Size</th>
                          <th className="py-2.5 px-3 font-medium text-right">Passages</th>
                          <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200/80 dark:divide-zinc-800">
                        {loadingDocs ? (
                          <tr>
                            <td colSpan={6} className="py-8 text-center text-slate-400">
                              Loading documents...
                            </td>
                          </tr>
                        ) : documents.length === 0 ? (
                          <tr>
                            <td
                              colSpan={6}
                              className="py-10 text-center text-slate-500 dark:text-zinc-400"
                            >
                              No documents in this folder yet. Upload a file or add a note to
                              convert it into searchable vectors.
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
                                {doc.storageBackend === 's3' ? 'S3 Bucket' : 'Local Archive'}
                              </td>
                              <td className="py-3 px-3 text-emerald-700 dark:text-emerald-400 font-medium">
                                768-dim Vector Ready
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
                                    aria-label={`Inspect passages for ${doc.filename}`}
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
                  Select or create a folder to manage documents.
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
                  Test Smart Document Search (Hybrid Meaning Vector + Exact Keyword Match)
                </label>
                <input
                  id="rag-search-query"
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Ask a question to see the exact passages sent to the AI..."
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3.5 py-2.5 text-sm text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
                />
              </div>
              <div className="w-full sm:w-28">
                <label
                  htmlFor="rag-top-k"
                  className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                >
                  Max Results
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
                <span>{searching ? 'Searching...' : 'Search Passages'}</span>
              </button>
            </form>

            {hasSearched && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-zinc-400">
                <span>
                  Found <strong className="text-slate-900 dark:text-zinc-100">{searchResults.length}</strong>{' '}
                  relevant passages above noise threshold (auto-deduplicated &amp; capped at 1,600 tokens)
                </span>
                <span className="font-mono tabular-nums">
                  Engine: {searchEngineUsed === 'pgvector-hnsw' ? 'PostgreSQL pgvector (HNSW)' : 'Hybrid Vector + Keyword'}
                  {searchLatencyMs !== null ? ` · ${searchLatencyMs} ms` : ''}
                </span>
              </div>
            )}

            {hasSearched && searchResults.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-zinc-400 py-8 text-center">
                No passages passed the strict relevance filter for that question (prevents sending unrelated noise to the AI).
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
                        Match {(hit.score * 100).toFixed(1)}% · Passage #{hit.chunkIndex + 1}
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

        {subTab === 'flow' && (
          <div className="space-y-6">
            <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-5 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100">
                    1. Alur Saat Dokumen Ditambahkan (S3 File Archive + Langsung Jadi Vector di PostgreSQL)
                  </h2>
                  <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                    Setiap kali Anda mengunggah file atau catatan, sistem langsung memisahkan penyimpanan file asli (di S3) dan indeks pencarian vektor (di PostgreSQL pgvector).
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/60 dark:bg-zinc-900/50 p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold text-blue-600 dark:text-blue-400">
                    <span>LANGKAH 1 · S3 OBJECT STORAGE</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    Simpan File Asli di S3 (MinIO / AWS S3)
                  </p>
                  <p className="text-xs text-slate-600 dark:text-zinc-400 leading-relaxed">
                    <strong>Untuk apa S3?</strong> S3 menyimpan file utuh asli Anda (<code className="font-mono">s3://arahint-knowledge/...</code>) agar database PostgreSQL tidak berat/bengkak, file asli bisa diunduh kapan saja, dan dokumen bisa di-indeks ulang tanpa upload ulang.
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/60 dark:bg-zinc-900/50 p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold text-blue-600 dark:text-blue-400">
                    <span>LANGKAH 2 · PEMOTONGAN CERDAS</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    Potong Per Bab &amp; Jaga Judul Topik
                  </p>
                  <p className="text-xs text-slate-600 dark:text-zinc-400 leading-relaxed">
                    Teks dipecah menjadi potongan rapi sambil otomatis menempelkan judul bab (<code className="font-mono">[Section: Judul Bab]</code>) di setiap potongan. Hasilnya, potongan kalimat tidak pernah kehilangan konteks topiknya.
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/60 dark:bg-zinc-900/50 p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                    <span>LANGKAH 3 · POSTGRESQL PGVECTOR</span>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  </div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    Langsung Diubah Jadi Vector 768-Dimensi
                  </p>
                  <p className="text-xs text-slate-600 dark:text-zinc-400 leading-relaxed">
                    Saat itu juga, setiap potongan langsung dikonversi menjadi vektor <strong>768 dimensi</strong> dan disimpan ke tabel <code className="font-mono">arahint_knowledge_vectors</code> di PostgreSQL (<code className="font-mono">pgvector</code>) lengkap dengan indeks cepat <strong>HNSW</strong>.
                  </p>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-5 space-y-4">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900 dark:text-zinc-100">
                  2. Alur Best-Practice Saat Bertanya ke AI (Agar AI Tidak Bingung, Sesuai Konteks &amp; Minim Latensi)
                </h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                  Empat pengaman otomatis dijalankan dalam hitungan milidetik sebelum jawaban dikirim ke layar Anda.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-1.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-zinc-100">
                    <Zap className="w-4 h-4 text-amber-500" />
                    <span>1. Filter Sapaan &amp; Memori Cache Pertanyaan (&lt; 1 ms)</span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-zinc-400 leading-relaxed">
                    Sapaan singkat seperti <em>&ldquo;Halo&rdquo;</em> atau <em>&ldquo;Terima kasih&rdquo;</em> otomatis melewati pencarian dokumen agar respons instan dan tidak kemasukan dokumen acak. Pertanyaan yang sama juga mengambil vektor dari memori cache secara instan.
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-1.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-zinc-100">
                    <Layers className="w-4 h-4 text-blue-600" />
                    <span>2. Pencarian Hybrid (Makna Vektor 68% + Kata Kunci Eksak 32%)</span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-zinc-400 leading-relaxed">
                    PostgreSQL <code className="font-mono">pgvector</code> menggabungkan indeks <strong>HNSW Cosine</strong> (memahami maksud kalimat walau beda istilah) dengan <strong>GIN Full-Text</strong> (mencocokkan nomor pasal, kode produk, atau angka secara persis).
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-1.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-zinc-100">
                    <Sparkles className="w-4 h-4 text-emerald-600" />
                    <span>3. Saringan Anti-Noise &amp; Hapus Potongan Kembar (MMR)</span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-zinc-400 leading-relaxed">
                    Potongan dokumen yang skor kecocokannya rendah langsung dibuang (tidak dikirim ke AI), dan potongan paragraf yang beririsan/kembar disaring agar AI tidak membaca teks berulang-ulang.
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-1.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-zinc-100">
                    <Database className="w-4 h-4 text-indigo-600" />
                    <span>4. Batas Maksimal 1.600 Token &amp; Penguncian Sumber Kutipan</span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-zinc-400 leading-relaxed">
                    Konteks dibatasi maksimal 1.600 token paling relevan dan dibungkus tag terstruktur <code className="font-mono">&lt;knowledge_context&gt;</code> dengan instruksi ketat: wajib menjawab sesuai dokumen dan menyertakan <code className="font-mono">[Source 1]</code>.
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}

        {subTab === 'storage' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* PostgreSQL pgvector Configuration */}
            <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-5 space-y-5">
              <div className="flex items-start gap-3 pb-4 border-b border-slate-200 dark:border-zinc-800">
                <Database className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-zinc-100">
                    1. Host PostgreSQL + pgvector Database (Vector Index)
                  </h2>
                  <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400 leading-relaxed">
                    Connects directly to PostgreSQL (<code className="font-mono">pgvector</code>) already running on your host server (<code className="font-mono">host.docker.internal:5432</code> from Docker or <code className="font-mono">127.0.0.1:5432</code> on native host).
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 rounded-lg bg-slate-50 dark:bg-zinc-900 p-3 text-xs">
                <div>
                  <span className="text-slate-500 dark:text-zinc-400">Active Search Engine</span>
                  <p className="font-semibold text-slate-900 dark:text-zinc-100 mt-0.5">
                    {pgvector?.activeBackend === 'pgvector'
                      ? 'PostgreSQL pgvector (HNSW)'
                      : 'Embedded Hybrid Engine'}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-zinc-400">Indexed Vectors (768-dim)</span>
                  <p className="font-mono font-semibold text-slate-900 dark:text-zinc-100 mt-0.5">
                    {pgvector?.indexedVectorCount ?? 0} passages
                  </p>
                </div>
              </div>

              {user.role !== 'admin' ? (
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  Only administrators can modify PostgreSQL pgvector connection settings.
                </p>
              ) : (
                <form onSubmit={handleSavePgVector} className="space-y-4">
                  <label className="flex items-center gap-2.5 text-sm font-medium text-slate-900 dark:text-zinc-100 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pgEnabled}
                      onChange={(e) => setPgEnabled(e.target.checked)}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                    />
                    <span>Enable Host PostgreSQL pgvector for vector indexing</span>
                  </label>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="pg-host"
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                      >
                        Host Postgres Address
                      </label>
                      <input
                        id="pg-host"
                        type="text"
                        value={pgHost}
                        onChange={(e) => setPgHost(e.target.value)}
                        placeholder="host.docker.internal or 127.0.0.1"
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="pg-port"
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                      >
                        Port
                      </label>
                      <input
                        id="pg-port"
                        type="number"
                        value={pgPort}
                        onChange={(e) => setPgPort(Number(e.target.value))}
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="pg-db"
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                      >
                        Database Name
                      </label>
                      <input
                        id="pg-db"
                        type="text"
                        value={pgDatabase}
                        onChange={(e) => setPgDatabase(e.target.value)}
                        placeholder="arahint"
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="pg-user"
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                      >
                        User
                      </label>
                      <input
                        id="pg-user"
                        type="text"
                        value={pgUser}
                        onChange={(e) => setPgUser(e.target.value)}
                        placeholder="arahint"
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs font-mono"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="pg-pass"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                    >
                      Password (stored server-side only)
                    </label>
                    <input
                      id="pg-pass"
                      type="password"
                      value={pgPassword}
                      onChange={(e) => setPgPassword(e.target.value)}
                      placeholder={
                        pgvector?.configured
                          ? 'Leave blank to keep saved password'
                          : 'arahint_pg_secret'
                      }
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs font-mono"
                    />
                  </div>

                  {pgNotice && (
                    <div
                      role="status"
                      className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                        pgNotice.ok
                          ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
                          : 'border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200'
                      }`}
                    >
                      {pgNotice.text}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="submit"
                      disabled={pgBusy}
                      className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-3.5 py-2 text-xs font-medium cursor-pointer"
                    >
                      Save pgvector Settings
                    </button>
                    <button
                      type="button"
                      disabled={pgBusy}
                      onClick={() => void handleTestPgVector()}
                      className="rounded-lg border border-slate-200 dark:border-zinc-700 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-900 cursor-pointer"
                    >
                      Test Postgres Connection
                    </button>
                    <button
                      type="button"
                      disabled={pgBusy}
                      onClick={() => void handleSyncPgVector()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-900 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Sync All Passages to PG</span>
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* S3 Object Storage Configuration */}
            <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-5 space-y-5">
              <div className="flex items-start gap-3 pb-4 border-b border-slate-200 dark:border-zinc-800">
                <HardDrive className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-zinc-100">
                    2. Host S3 Object Storage (Raw Document File Archive)
                  </h2>
                  <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400 leading-relaxed">
                    Connects directly to your existing Host S3 service (<code className="font-mono">http://host.docker.internal:9000</code> or custom S3 URL) so raw uploaded files never bloat your PostgreSQL database.
                  </p>
                </div>
              </div>

              {user.role !== 'admin' ? (
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  Only administrators can modify S3 object storage configuration.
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
                    <span>Enable S3 Object Storage for raw document files</span>
                  </label>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="s3-endpoint"
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                      >
                        S3 Endpoint (MinIO / R2 / AWS)
                      </label>
                      <input
                        id="s3-endpoint"
                        type="url"
                        value={s3Endpoint}
                        onChange={(e) => setS3Endpoint(e.target.value)}
                        placeholder="http://host.docker.internal:9000"
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="s3-region"
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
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
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                      >
                        Bucket Name
                      </label>
                      <input
                        id="s3-bucket"
                        type="text"
                        value={s3Bucket}
                        onChange={(e) => setS3Bucket(e.target.value)}
                        placeholder="arahint-knowledge"
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="s3-access-key"
                        className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                      >
                        Access Key ID
                      </label>
                      <input
                        id="s3-access-key"
                        type="text"
                        value={s3AccessKeyId}
                        onChange={(e) => setS3AccessKeyId(e.target.value)}
                        placeholder={storage?.s3Configured ? 'Saved on server' : 'arahintadmin'}
                        className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs font-mono"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="s3-secret-key"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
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
                          : 'arahintsecret123'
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
                    <span>Force Path-Style URLs (required for Docker MinIO)</span>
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

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="submit"
                      className="rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-2 text-xs font-medium cursor-pointer"
                    >
                      Save S3 Settings
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleTestS3()}
                      className="rounded-lg border border-slate-200 dark:border-zinc-700 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-900 cursor-pointer"
                    >
                      Test Bucket Connection
                    </button>
                  </div>
                </form>
              )}
            </div>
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
                Add Note or Document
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
                  placeholder="company-policy.md"
                  required
                  className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor="doc-content"
                  className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1"
                >
                  Content (Use # Heading to keep section context on every passage)
                </label>
                <textarea
                  id="doc-content"
                  rows={8}
                  value={docContent}
                  onChange={(e) => setDocContent(e.target.value)}
                  placeholder="# Refund Policy&#10;Customers can request a full refund within 14 days..."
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
                  {uploading ? 'Indexing to Vector...' : 'Save & Convert to Vector'}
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
                  {inspectDoc.chunks.length} vector passages · File Archive:{' '}
                  {inspectDoc.document.storageBackend.toUpperCase()}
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
                    Passage #{ch.chunkIndex + 1} · ~{ch.tokenEstimate} tokens ·{' '}
                    {ch.hasEmbedding ? '768-dim Vector + Keyword Indexed' : 'Keyword Indexed'}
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
