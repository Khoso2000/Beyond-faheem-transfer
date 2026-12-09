import React, { useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  File as FileIcon,
  FileArchive,
  FileText,
  Film,
  FolderPlus,
  Image as ImageIcon,
  Layers,
  Plus,
  Send,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { FileCategory, PeerVerificationState, QueuedFile } from '../types/transfer';
import { formatBytes, formatFileTypeLabel } from '../utils/formatters';
import {
  extractFromDataTransfer,
  pickDirectoryWithFallback,
  scanFileListWithPaths,
} from '../utils/folderScanner';

interface SendFilesPanelProps {
  files: QueuedFile[];
  emptyFolders: string[];
  roomCode: string | null;
  isChannelOpen: boolean;
  peerVerification: PeerVerificationState;
  requirePeerVerification: boolean;
  chunkSizeBytes: number;
  speedLimitBps: number | null;
  onChangeChunkSize: (bytes: number) => void;
  onChangeSpeedLimit: (bps: number | null) => void;
  onAddFiles: (files: QueuedFile[], emptyFolders?: string[]) => void;
  onMoveStagedFile: (id: string, direction: 'up' | 'down') => void;
  onRemoveFile: (id: string) => void;
  onClearAll: () => void;
  onPrepareTransfer: (startImmediately?: boolean) => void;
}

function getCategoryIcon(category: FileCategory) {
  switch (category) {
    case 'image':
      return ImageIcon;
    case 'video':
      return Film;
    case 'document':
      return FileText;
    case 'archive':
      return FileArchive;
    default:
      return FileIcon;
  }
}

export const SendFilesPanel: React.FC<SendFilesPanelProps> = ({
  files,
  emptyFolders,
  roomCode,
  isChannelOpen,
  peerVerification,
  requirePeerVerification,
  chunkSizeBytes,
  speedLimitBps,
  onChangeChunkSize,
  onChangeSpeedLimit,
  onAddFiles,
  onMoveStagedFile,
  onRemoveFile,
  onClearAll,
  onPrepareTransfer,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const totalSize = files.reduce((acc, item) => acc + item.size, 0);
  const hasLargeFileWarning = files.some(
    (item) => item.size > 1.5 * 1024 * 1024 * 1024
  );
  const folderNames = Array.from(
    new Set(files.map((f) => f.folderName).filter(Boolean) as string[])
  );

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const result = await extractFromDataTransfer(e.dataTransfer);
    if (result.files.length > 0 || result.emptyFolders.length > 0) {
      onAddFiles(result.files, result.emptyFolders);
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      onAddFiles(scanFileListWithPaths(e.target.files), []);
      e.target.value = '';
    }
  };

  const handleAddFolderClick = async () => {
    const result = await pickDirectoryWithFallback();
    if (result.cancelled) return;
    if (result.unsupported) {
      folderInputRef.current?.click();
      return;
    }
    if (result.files.length > 0 || result.emptyFolders.length > 0) {
      onAddFiles(result.files, result.emptyFolders);
    }
  };

  const handleFolderInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      onAddFiles(scanFileListWithPaths(e.target.files), []);
      e.target.value = '';
    }
  };

  return (
    <div className="space-y-6">
      {/* Dropzone & Multi-file + Folder Picker */}
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`rounded-2xl border-2 border-dashed p-6 sm:p-8 transition-colors ${
          isDragging
            ? 'border-violet-500 bg-violet-500/10 dark:border-[#C49BFF] dark:bg-violet-500/15'
            : 'border-violet-300/80 dark:border-white/15 bg-violet-50/40 dark:bg-[#0D0A1A]/85 hover:border-violet-500 dark:hover:border-[#C49BFF]/70'
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          onChange={handleInputChange}
          className="hidden"
          aria-label="Choose multiple files to send"
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          webkitdirectory=""
          onChange={handleFolderInputChange}
          className="hidden"
          aria-label="Choose a complete folder to send"
        />

        <div className="flex flex-col sm:flex-row items-center justify-between gap-5">
          <div className="flex items-center gap-4 text-center sm:text-left flex-col sm:flex-row">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-violet-500/12 dark:bg-white/[0.08] text-violet-700 dark:text-[#D6B4FC] border border-violet-400/25 dark:border-white/10">
              <UploadCloud className="h-6 w-6" />
            </div>
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                {isDragging
                  ? 'Drop files or folders to add them to your queue'
                  : 'Select or drop files & complete folders'}
              </h3>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                Preserves nested folder structure ·{' '}
                {roomCode ? (
                  <>
                    Active room{' '}
                    <span className="font-mono text-slate-800 dark:text-slate-200">
                      {roomCode}
                    </span>
                    {isChannelOpen
                      ? ' · WebRTC DataChannel Open'
                      : ' · Waiting for peer DataChannel'}
                  </>
                ) : (
                  <span>A server room will open automatically when you queue files</span>
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleAddFolderClick}
              className="inline-flex items-center justify-center gap-2 rounded-full border border-violet-300/80 dark:border-white/18 bg-white/90 dark:bg-white/[0.06] hover:bg-violet-50 dark:hover:bg-white/10 px-4 py-2.5 text-sm font-semibold text-slate-800 dark:text-slate-100 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
            >
              <FolderPlus className="h-4 w-4 text-violet-600 dark:text-[#D6B4FC]" />
              Add Folder
            </button>
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="inline-flex items-center justify-center gap-2 rounded-full bg-[#140F29] hover:bg-[#231B45] text-white dark:bg-white dark:text-[#0D0A1A] dark:hover:bg-[#F3EAFF] px-5 py-2.5 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
            >
              <Plus className="h-4 w-4" />
              Add Files
            </button>
          </div>
        </div>
      </div>

      {/* File List & Empty State */}
      {files.length === 0 && emptyFolders.length === 0 ? (
        <div className="rounded-xl border border-violet-200/80 dark:border-white/10 bg-violet-50/40 dark:bg-[#0D0A1A]/75 p-8 text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-violet-500/10 dark:bg-white/[0.06] text-violet-600 dark:text-[#D6B4FC] mb-3">
            <Layers className="h-5 w-5" />
          </div>
          <p className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
            No files or folders staged yet
          </p>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400 max-w-lg mx-auto">
            Add multiple files or complete folders above. Transfers stream chunk-by-chunk via WebRTC DataChannels with SHA-256 verification and IndexedDB recovery checkpoints.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Summary Bar */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-violet-200/80 dark:border-white/10 pb-3.5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-600 dark:text-slate-300">
              <span>
                <strong className="font-semibold text-slate-900 dark:text-white tabular-nums">
                  {files.length}
                </strong>{' '}
                {files.length === 1 ? 'file' : 'files'}
                {folderNames.length > 0 && (
                  <>
                    {' '}
                    across{' '}
                    <strong className="font-semibold text-slate-900 dark:text-white tabular-nums">
                      {folderNames.length}
                    </strong>{' '}
                    {folderNames.length === 1 ? 'folder' : 'folders'}
                  </>
                )}
              </span>
              {emptyFolders.length > 0 && (
                <>
                  <span
                    aria-hidden="true"
                    className="text-slate-400 dark:text-slate-600"
                  >
                    ·
                  </span>
                  <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                    {emptyFolders.length} empty{' '}
                    {emptyFolders.length === 1 ? 'folder' : 'folders'}
                  </span>
                </>
              )}
              <span
                aria-hidden="true"
                className="text-slate-400 dark:text-slate-600"
              >
                ·
              </span>
              <span>
                Total size:{' '}
                <strong className="font-mono font-semibold text-violet-700 dark:text-[#D6B4FC] tabular-nums">
                  {formatBytes(totalSize)}
                </strong>
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                <span>Chunk</span>
                <select
                  value={chunkSizeBytes}
                  onChange={(e) => onChangeChunkSize(Number(e.target.value))}
                  aria-label="Chunk size"
                  className="rounded-lg border border-violet-200 dark:border-white/15 bg-white dark:bg-[#0D0A1A] px-2.5 py-1 text-xs font-mono text-slate-800 dark:text-slate-200 focus:border-violet-500 focus:outline-none"
                >
                  <option value={16384}>16 KB</option>
                  <option value={32768}>32 KB</option>
                  <option value={65536}>64 KB</option>
                </select>
              </label>

              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                <span>Speed cap</span>
                <select
                  value={speedLimitBps ?? 0}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    onChangeSpeedLimit(val > 0 ? val : null);
                  }}
                  aria-label="Transmission speed cap"
                  className="rounded-lg border border-violet-200 dark:border-white/15 bg-white dark:bg-[#0D0A1A] px-2.5 py-1 text-xs font-mono text-slate-800 dark:text-slate-200 focus:border-violet-500 focus:outline-none"
                >
                  <option value={0}>Unlimited</option>
                  <option value={4194304}>4 MB/s</option>
                  <option value={1048576}>1 MB/s</option>
                  <option value={524288}>512 KB/s</option>
                </select>
              </label>

              <button
                type="button"
                onClick={onClearAll}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear All
              </button>
            </div>
          </div>

          {hasLargeFileWarning && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-300">
              Large file notice: Browser storage and Blob assembly limits vary by device RAM and available disk quota (typically up to ~2 GB on mobile devices). Keep both tabs open during transfer.
            </div>
          )}

          {/* Selected Files Grid/List */}
          {files.length > 0 && (
            <ul className="divide-y divide-violet-200/70 dark:divide-white/10 rounded-xl border border-violet-200/80 dark:border-white/10 bg-white/85 dark:bg-[#0D0A1A]/85 overflow-hidden max-h-96 overflow-y-auto">
              {files.map((item, idx) => {
                const Icon = getCategoryIcon(item.category);
                return (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-4 px-4 py-3.5 hover:bg-violet-50/50 dark:hover:bg-white/[0.04] transition-colors"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      {item.previewUrl ? (
                        <img
                          src={item.previewUrl}
                          alt={`Preview of ${item.name}`}
                          className="h-11 w-11 shrink-0 rounded-lg object-cover border border-violet-200 dark:border-white/15 bg-slate-100 dark:bg-[#141026]"
                        />
                      ) : (
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-violet-200/80 dark:border-white/12 bg-violet-500/10 dark:bg-white/[0.06] text-violet-700 dark:text-[#D6B4FC]">
                          <Icon className="h-5 w-5" />
                        </div>
                      )}

                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                          {item.name}
                        </p>
                        {item.relativePath && (
                          <p className="truncate text-xs font-mono text-violet-700 dark:text-[#C49BFF] mt-0.5">
                            {item.relativePath}
                          </p>
                        )}
                        <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                          <span className="font-mono">
                            {formatFileTypeLabel(item.type, item.name)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {formatBytes(item.size)}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => onMoveStagedFile(item.id, 'up')}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-violet-100 dark:hover:bg-white/10 disabled:opacity-30 transition-colors"
                        aria-label={`Move ${item.name} up in queue`}
                        title="Move up"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === files.length - 1}
                        onClick={() => onMoveStagedFile(item.id, 'down')}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-violet-100 dark:hover:bg-white/10 disabled:opacity-30 transition-colors"
                        aria-label={`Move ${item.name} down in queue`}
                        title="Move down"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveFile(item.id)}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-violet-100 dark:hover:bg-white/10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                        aria-label={`Remove ${item.name}`}
                        title={`Remove ${item.name}`}
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {/* Prepare / Send Footer */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2">
            <div className="space-y-1 text-xs">
              <p className="text-slate-500 dark:text-slate-400">
                {isChannelOpen
                  ? 'Peer DataChannel is open. Files stream sequentially (1 active stream) to protect device memory.'
                  : 'Files will wait in the Transfer Dashboard and start automatically once a peer connects.'}
              </p>
              <p
                className={`font-medium ${
                  peerVerification.identityChangedWarning ||
                  peerVerification.status === 'failed'
                    ? 'text-rose-600 dark:text-rose-400'
                    : peerVerification.status === 'encrypted_verified'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : requirePeerVerification &&
                          isChannelOpen &&
                          peerVerification.peerTrust !== 'trusted'
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-violet-700 dark:text-[#C49BFF]'
                }`}
              >
                {peerVerification.identityChangedWarning
                  ? 'Security hold: Peer identity key changed. Verify the Safety Number in Section 02 before sending.'
                  : peerVerification.status === 'failed'
                    ? 'E2EE handshake failed. Re-establish connection before transferring.'
                    : requirePeerVerification &&
                        isChannelOpen &&
                        peerVerification.peerTrust !== 'trusted'
                      ? 'Verification gate enabled: Compare Safety Number and click "Verify & Trust Peer" in Section 02 before sending.'
                      : peerVerification.status === 'encrypted_verified'
                        ? 'AES-256-GCM End-to-End Encrypted · Peer Verified'
                        : peerVerification.status === 'encrypted_unverified'
                          ? 'AES-256-GCM End-to-End Encrypted (Unverified Peer — Compare Safety Number in Section 02)'
                          : 'Transfers use ephemeral ECDH P-256 + AES-256-GCM encryption once paired.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => onPrepareTransfer(false)}
                className="inline-flex items-center justify-center gap-2 rounded-full border border-violet-300/80 dark:border-white/18 bg-white/90 dark:bg-white/[0.06] hover:bg-violet-50 dark:hover:bg-white/10 px-4 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100 transition-colors whitespace-nowrap shrink-0"
              >
                Add to Queue (Paused)
              </button>
              <button
                type="button"
                onClick={() => onPrepareTransfer(true)}
                className="inline-flex items-center justify-center gap-2 rounded-full bg-[#140F29] hover:bg-[#231B45] text-white dark:bg-white dark:text-[#0D0A1A] dark:hover:bg-[#F3EAFF] px-6 py-3 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
              >
                <Send className="h-4 w-4" />
                {isChannelOpen ? 'Send Files Now' : 'Prepare Transfer'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
