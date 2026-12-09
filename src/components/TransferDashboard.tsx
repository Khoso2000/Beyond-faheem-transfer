import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowDownLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  File as FileIcon,
  FileArchive,
  FileText,
  Film,
  History,
  Image as ImageIcon,
  Layers,
  Pause,
  Play,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  Wifi,
  XCircle,
} from 'lucide-react';
import {
  FileCategory,
  TransferHistoryEntry,
  TransferItem,
  TransferStatus,
  WorkspaceTab,
} from '../types/transfer';
import { formatBytes, formatEta, formatSpeed } from '../utils/formatters';

type DashboardFilter =
  | 'all'
  | 'active'
  | 'waiting'
  | 'paused'
  | 'completed'
  | 'failed';

type HistoryFilter = 'all' | 'completed' | 'failed' | 'cancelled';

interface TransferDashboardProps {
  transfers: TransferItem[];
  queuePaused: boolean;
  queuedIds: string[];
  history: TransferHistoryEntry[];
  onStartOrResumeQueue: () => void;
  onPauseQueue: () => void;
  onMoveQueuedItem: (id: string, direction: 'up' | 'down') => void;
  onPauseTransfer: (id: string) => void;
  onResumeTransfer: (id: string) => void;
  onRetryTransfer: (id: string) => void;
  onCancelTransfer: (id: string) => void;
  onCancelAllTransfers: () => void;
  onRemoveTransfer: (id: string) => void;
  onClearFinished: () => void;
  onClearHistory: () => void;
  onNavigateWorkspace: (tab: WorkspaceTab) => void;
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

function getStatusMeta(
  status: TransferStatus,
  paused: boolean,
  pausedByNetwork?: boolean
): {
  label: string;
  colorClass: string;
  Icon: typeof Clock;
} {
  if (paused || status === 'paused') {
    return {
      label: pausedByNetwork ? 'Paused (Reconnecting)' : 'Paused',
      colorClass: 'text-amber-600 dark:text-amber-400',
      Icon: Pause,
    };
  }
  switch (status) {
    case 'waiting':
      return {
        label: 'Waiting',
        colorClass: 'text-slate-600 dark:text-slate-400',
        Icon: Clock,
      };
    case 'connecting':
      return {
        label: 'Connecting',
        colorClass: 'text-violet-700 dark:text-[#C49BFF]',
        Icon: Wifi,
      };
    case 'connected':
      return {
        label: 'Connected',
        colorClass: 'text-violet-700 dark:text-[#C49BFF]',
        Icon: Wifi,
      };
    case 'transferring':
      return {
        label: 'Transferring',
        colorClass: 'text-violet-700 dark:text-[#D6B4FC]',
        Icon: ArrowUpRight,
      };
    case 'completed':
      return {
        label: 'Completed',
        colorClass: 'text-emerald-600 dark:text-emerald-400',
        Icon: CheckCircle2,
      };
    case 'failed':
      return {
        label: 'Failed',
        colorClass: 'text-rose-600 dark:text-rose-400',
        Icon: AlertTriangle,
      };
    case 'cancelled':
      return {
        label: 'Cancelled',
        colorClass: 'text-rose-600 dark:text-rose-400',
        Icon: XCircle,
      };
  }
}

function formatDuration(durationMs: number): string {
  if (!durationMs || durationMs < 1000) return '< 1s';
  const sec = Math.round(durationMs / 1000);
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${mins}m ${rem}s`;
}

export const TransferDashboard: React.FC<TransferDashboardProps> = ({
  transfers,
  queuePaused,
  queuedIds,
  history,
  onStartOrResumeQueue,
  onPauseQueue,
  onMoveQueuedItem,
  onPauseTransfer,
  onResumeTransfer,
  onRetryTransfer,
  onCancelTransfer,
  onCancelAllTransfers,
  onRemoveTransfer,
  onClearFinished,
  onClearHistory,
  onNavigateWorkspace,
}) => {
  const [filter, setFilter] = useState<DashboardFilter>('all');
  const [historySearch, setHistorySearch] = useState('');
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all');

  const inProgressOrWaiting = transfers.filter(
    (t) =>
      t.status === 'waiting' ||
      t.status === 'connecting' ||
      t.status === 'connected' ||
      t.status === 'transferring' ||
      t.status === 'paused'
  );
  const finishedCount = transfers.filter(
    (t) =>
      t.status === 'completed' ||
      t.status === 'failed' ||
      t.status === 'cancelled'
  ).length;

  const filteredTransfers = useMemo(() => {
    const ordered = [...transfers].sort((a, b) => {
      const qa = queuedIds.indexOf(a.id);
      const qb = queuedIds.indexOf(b.id);
      if (qa !== -1 && qb !== -1) return qa - qb;
      return 0;
    });

    if (filter === 'all') return ordered;
    if (filter === 'active') {
      return ordered.filter(
        (t) => t.status === 'transferring' && !t.paused
      );
    }
    if (filter === 'waiting') {
      return ordered.filter(
        (t) =>
          t.status === 'waiting' ||
          t.status === 'connecting' ||
          t.status === 'connected'
      );
    }
    if (filter === 'paused') {
      return ordered.filter((t) => t.status === 'paused' || t.paused);
    }
    if (filter === 'completed') {
      return ordered.filter((t) => t.status === 'completed');
    }
    return ordered.filter(
      (t) => t.status === 'failed' || t.status === 'cancelled'
    );
  }, [transfers, queuedIds, filter]);

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return history.filter((entry) => {
      if (historyFilter !== 'all' && entry.status !== historyFilter) {
        return false;
      }
      if (!q) return true;
      return (
        entry.fileName.toLowerCase().includes(q) ||
        (entry.relativePath?.toLowerCase().includes(q) ?? false) ||
        entry.deviceName.toLowerCase().includes(q)
      );
    });
  }, [history, historySearch, historyFilter]);

  const aggregateCandidates = transfers.filter((t) => t.status !== 'cancelled');
  const totalBytesAll = aggregateCandidates.reduce((acc, t) => acc + t.fileSize, 0);
  const transferredBytesAll = aggregateCandidates.reduce((acc, t) => {
    const done = t.direction === 'outgoing' ? t.bytesSent : t.bytesReceived;
    return acc + Math.min(t.fileSize, done);
  }, 0);
  const overallPercent =
    totalBytesAll > 0
      ? Math.min(100, Math.round((transferredBytesAll / totalBytesAll) * 100))
      : 0;

  return (
    <section
      id="dashboard"
      className="py-12 sm:py-16 border-t border-violet-200/75 dark:border-white/10 bg-[#F2EFFA]/80 dark:bg-[#0B0818]"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 space-y-8">
        {/* Header & Queue Controls */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-violet-700 dark:text-[#C49BFF] mb-2">
              03. Real-Time Transfer Dashboard
            </p>
            <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-950 dark:text-white">
              Live DataChannel{' '}
              <span className="bf-headline-accent">Queue &amp; Metrics</span>
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {inProgressOrWaiting.length > 0 && (
              <>
                {queuePaused ? (
                  <button
                    type="button"
                    onClick={onStartOrResumeQueue}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[#140F29] hover:bg-[#231B45] text-white dark:bg-white dark:text-[#0D0A1A] dark:hover:bg-[#F3EAFF] px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Resume Queue
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onPauseQueue}
                    className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 px-4 py-2 text-xs font-semibold text-amber-700 dark:text-amber-300 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Pause className="h-3.5 w-3.5" />
                    Pause Queue
                  </button>
                )}

                <button
                  type="button"
                  onClick={onCancelAllTransfers}
                  className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 px-4 py-2 text-xs font-semibold text-rose-600 dark:text-rose-400 transition-colors whitespace-nowrap shrink-0"
                >
                  <XCircle className="h-3.5 w-3.5" />
                  Cancel All ({inProgressOrWaiting.length})
                </button>
              </>
            )}
            {finishedCount > 0 && (
              <button
                type="button"
                onClick={onClearFinished}
                className="inline-flex items-center gap-1.5 rounded-full border border-violet-200 dark:border-white/15 bg-white dark:bg-[#141026] px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-violet-50 dark:hover:bg-white/10 transition-colors whitespace-nowrap shrink-0"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear Finished ({finishedCount})
              </button>
            )}
          </div>
        </div>

        {/* Overall Batch Progress Bar */}
        {aggregateCandidates.length > 0 && (
          <div className="bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/12 p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">
                Overall Transfer Progress ({aggregateCandidates.length}{' '}
                {aggregateCandidates.length === 1 ? 'item' : 'items'})
                {queuePaused ? ' · Queue Paused' : ''}
              </span>
              <span className="font-mono text-slate-600 dark:text-slate-300 tabular-nums">
                {formatBytes(transferredBytesAll)} / {formatBytes(totalBytesAll)} ·{' '}
                <strong className="text-violet-700 dark:text-[#D6B4FC]">
                  {overallPercent}%
                </strong>
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-violet-200/70 dark:bg-white/10">
              <div
                className="h-full rounded-full bg-gradient-to-r from-violet-600 via-[#A78BFA] to-[#E5A95E] transition-all duration-150"
                style={{ width: `${overallPercent}%` }}
              />
            </div>

            {/* Filter Tabs */}
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {(
                [
                  ['all', 'All'],
                  ['active', 'Active'],
                  ['waiting', 'Waiting'],
                  ['paused', 'Paused'],
                  ['completed', 'Completed'],
                  ['failed', 'Failed / Cancelled'],
                ] as Array<[DashboardFilter, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  className={`rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                    filter === key
                      ? 'bg-[#140F29] text-white dark:bg-white dark:text-[#0D0A1A]'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-violet-100 dark:hover:bg-white/10'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Active & Queued Transfer Rows */}
        {transfers.length === 0 ? (
          <div className="bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/12 p-10 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-violet-500/10 dark:bg-white/[0.06] text-violet-600 dark:text-[#D6B4FC] mb-3.5">
              <Layers className="h-5 w-5" />
            </div>
            <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              No active transfers
            </h3>
            <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Select files or complete folders in the Send Files panel. Real-time throughput, byte counts, chunk progress, and SHA-256 verification update live as chunks stream.
            </p>
            <button
              type="button"
              onClick={() => onNavigateWorkspace('send')}
              className="mt-5 inline-flex items-center gap-2 rounded-full bg-[#140F29] hover:bg-[#231B45] text-white dark:bg-white dark:text-[#0D0A1A] dark:hover:bg-[#F3EAFF] px-5 py-2.5 text-sm font-semibold transition-colors"
            >
              Go to Send Files
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        ) : filteredTransfers.length === 0 ? (
          <div className="bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/12 p-6 text-center text-xs text-slate-500 dark:text-slate-400">
            No transfers match the selected filter.
          </div>
        ) : (
          <div className="space-y-3">
            {filteredTransfers.map((item) => {
              const Icon = getCategoryIcon(item.category);
              const { label, colorClass, Icon: StatusIcon } = getStatusMeta(
                item.status,
                item.paused,
                item.pausedByNetwork
              );
              const isTerminal =
                item.status === 'completed' ||
                item.status === 'failed' ||
                item.status === 'cancelled';
              const isOutgoingControllable =
                item.direction === 'outgoing' &&
                (item.status === 'transferring' || item.status === 'paused') &&
                !item.pausedByNetwork;
              const queueIdx = queuedIds.indexOf(item.id);
              const isWaitingInQueue = queueIdx !== -1;
              const transferredBytes =
                item.direction === 'outgoing' ? item.bytesSent : item.bytesReceived;

              return (
                <div
                  key={item.id}
                  className={`bf-glass-card rounded-2xl border p-5 transition-colors ${
                    item.status === 'cancelled'
                      ? 'border-violet-200/60 dark:border-white/8 opacity-80'
                      : 'border-violet-200/80 dark:border-white/12'
                  }`}
                >
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
                    {/* Filename, Path, Preview, Size & Integrity */}
                    <div className="lg:col-span-4 flex items-start gap-3.5 min-w-0">
                      {item.previewUrl ? (
                        <img
                          src={item.previewUrl}
                          alt={`Preview of ${item.fileName}`}
                          className="h-10 w-10 shrink-0 rounded-lg object-cover border border-violet-200 dark:border-white/15 bg-slate-100 dark:bg-[#141026]"
                        />
                      ) : (
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-violet-200 dark:border-white/12 bg-violet-500/10 dark:bg-white/[0.06] text-violet-700 dark:text-[#D6B4FC]">
                          <Icon className="h-5 w-5" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {item.direction === 'outgoing' ? (
                            <ArrowUpRight className="h-3.5 w-3.5 text-violet-600 dark:text-[#C49BFF] shrink-0" />
                          ) : (
                            <ArrowDownLeft className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                          )}
                          <p className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                            {item.fileName}
                          </p>
                        </div>
                        {item.relativePath && (
                          <p className="truncate text-xs font-mono text-violet-700 dark:text-[#C49BFF] mt-0.5">
                            {item.relativePath}
                          </p>
                        )}
                        <p className="mt-0.5 text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                          {formatBytes(transferredBytes)} / {formatBytes(item.fileSize)} ·{' '}
                          {item.roomCode}
                          {typeof item.totalChunks === 'number' && item.totalChunks > 0
                            ? ` · ${item.verifiedChunks ?? 0}/${item.totalChunks} chunks`
                            : ''}
                        </p>
                        {item.integrityVerified && item.sha256 && (
                          <p className="mt-1 inline-flex flex-wrap items-center gap-1 text-[11px] font-mono text-emerald-600 dark:text-emerald-400">
                            <ShieldCheck className="h-3 w-3 shrink-0" />
                            <span>
                              {item.e2eeEncrypted ? 'AES-256-GCM · ' : ''}
                              SHA-256 verified: {item.sha256.slice(0, 12)}…
                            </span>
                          </p>
                        )}
                        {item.errorMessage && (
                          <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                            {item.errorMessage}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Sender & Receiver */}
                    <div className="lg:col-span-3 text-xs space-y-1">
                      <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300 truncate">
                        <span className="text-slate-400 dark:text-slate-500 shrink-0">
                          Sender:
                        </span>
                        <span className="font-medium truncate">{item.senderName}</span>
                      </div>
                      <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300 truncate">
                        <span className="text-slate-400 dark:text-slate-500 shrink-0">
                          Receiver:
                        </span>
                        <span className="font-medium truncate">{item.receiverName}</span>
                      </div>
                      <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                        <span>Avg: {formatSpeed(item.averageSpeedBps)}</span>
                        <span aria-hidden="true">·</span>
                        <span>ETA: {formatEta(item.etaSeconds)}</span>
                      </div>
                    </div>

                    {/* Progress Bar & Live Speed */}
                    <div className="lg:col-span-3 space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-mono text-slate-600 dark:text-slate-300 tabular-nums">
                          {item.status === 'transferring' && !item.paused
                            ? formatSpeed(item.currentSpeedBps)
                            : item.status === 'completed'
                              ? `Avg ${formatSpeed(item.averageSpeedBps)}`
                              : '—'}
                        </span>
                        <span className="font-mono font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                          {item.progressPercent}%
                        </span>
                      </div>
                      <div
                        className="h-2 w-full overflow-hidden rounded-full bg-violet-200/70 dark:bg-white/10"
                        role="progressbar"
                        aria-valuenow={item.progressPercent}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-label={`Transfer progress for ${item.fileName}`}
                      >
                        <div
                          className={`h-full rounded-full transition-all duration-150 ${
                            item.status === 'completed'
                              ? 'bg-emerald-500'
                              : item.status === 'failed' || item.status === 'cancelled'
                                ? 'bg-rose-500'
                                : item.paused || item.status === 'paused'
                                  ? 'bg-amber-500'
                                  : 'bg-gradient-to-r from-violet-600 via-[#A78BFA] to-[#E5A95E]'
                          }`}
                          style={{ width: `${item.progressPercent}%` }}
                        />
                      </div>
                    </div>

                    {/* Status & Queue / Pause / Resume / Retry / Cancel Controls */}
                    <div className="lg:col-span-2 flex flex-wrap items-center justify-between lg:justify-end gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${colorClass}`}
                      >
                        <StatusIcon className="h-3.5 w-3.5 shrink-0" />
                        {label}
                      </span>

                      <div className="flex items-center gap-1 shrink-0">
                        {isWaitingInQueue && (
                          <>
                            <button
                              type="button"
                              disabled={queueIdx === 0}
                              onClick={() => onMoveQueuedItem(item.id, 'up')}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-violet-200 dark:border-white/15 bg-white dark:bg-[#0D0A1A] text-slate-600 dark:text-slate-300 hover:bg-violet-50 dark:hover:bg-white/10 disabled:opacity-30 transition-colors"
                              aria-label="Move up in transfer queue"
                              title="Move up"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={queueIdx === queuedIds.length - 1}
                              onClick={() => onMoveQueuedItem(item.id, 'down')}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-violet-200 dark:border-white/15 bg-white dark:bg-[#0D0A1A] text-slate-600 dark:text-slate-300 hover:bg-violet-50 dark:hover:bg-white/10 disabled:opacity-30 transition-colors"
                              aria-label="Move down in transfer queue"
                              title="Move down"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}

                        {isOutgoingControllable && (
                          <button
                            type="button"
                            onClick={() =>
                              item.paused
                                ? onResumeTransfer(item.id)
                                : onPauseTransfer(item.id)
                            }
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-violet-200 dark:border-white/15 bg-white dark:bg-[#0D0A1A] text-slate-700 dark:text-slate-200 hover:bg-violet-50 dark:hover:bg-white/10 transition-colors"
                            aria-label={
                              item.paused ? 'Resume transfer' : 'Pause transfer'
                            }
                            title={
                              item.paused ? 'Resume transfer' : 'Pause transfer'
                            }
                          >
                            {item.paused ? (
                              <Play className="h-3.5 w-3.5" />
                            ) : (
                              <Pause className="h-3.5 w-3.5" />
                            )}
                          </button>
                        )}

                        {isTerminal &&
                          item.direction === 'outgoing' &&
                          item.canRetry &&
                          (item.status === 'failed' ||
                            item.status === 'cancelled') && (
                            <button
                              type="button"
                              onClick={() => onRetryTransfer(item.id)}
                              className="inline-flex items-center gap-1 rounded-full border border-violet-400/40 bg-violet-500/12 hover:bg-violet-500/20 px-3 py-1.5 text-xs font-semibold text-violet-700 dark:text-[#D6B4FC] transition-colors whitespace-nowrap shrink-0"
                            >
                              <RotateCcw className="h-3 w-3" />
                              Retry
                            </button>
                          )}

                        {isTerminal ? (
                          <button
                            type="button"
                            onClick={() => onRemoveTransfer(item.id)}
                            className="inline-flex items-center gap-1 rounded-full border border-violet-200 dark:border-white/15 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-violet-50 dark:hover:bg-white/10 transition-colors whitespace-nowrap shrink-0"
                          >
                            Remove
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onCancelTransfer(item.id)}
                            className="inline-flex items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 px-3 py-1.5 text-xs font-semibold text-rose-600 dark:text-rose-400 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Local Transfer History (IndexedDB Metadata Only) */}
        <div className="bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/12 p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-violet-200/80 dark:border-white/10 pb-4">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-violet-500/12 dark:bg-white/[0.08] text-violet-700 dark:text-[#D6B4FC]">
                <History className="h-4 w-4" />
              </div>
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                  Local Transfer History
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Metadata stored locally in IndexedDB (filenames, sizes, SHA-256 verification status). Never stores file contents.
                </p>
              </div>
            </div>

            {history.length > 0 && (
              <button
                type="button"
                onClick={onClearHistory}
                className="inline-flex items-center gap-1.5 rounded-full border border-violet-200 dark:border-white/15 bg-white dark:bg-[#0D0A1A] px-3.5 py-1.5 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 transition-colors self-start sm:self-auto"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear History ({history.length})
              </button>
            )}
          </div>

          {history.length > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-sm">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="Search filename, path, or device..."
                  aria-label="Search transfer history"
                  className="w-full rounded-full border border-violet-200 dark:border-white/15 bg-violet-50/50 dark:bg-[#0D0A1A] pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:border-violet-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-1.5">
                {(
                  [
                    ['all', 'All'],
                    ['completed', 'Completed'],
                    ['failed', 'Failed'],
                    ['cancelled', 'Cancelled'],
                  ] as Array<[HistoryFilter, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setHistoryFilter(key)}
                    className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                      historyFilter === key
                        ? 'bg-[#140F29] text-white dark:bg-white dark:text-[#0D0A1A]'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-violet-100 dark:hover:bg-white/10'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {history.length === 0 ? (
            <p className="py-4 text-center text-xs text-slate-500 dark:text-slate-400">
              No transfer history recorded on this browser yet.
            </p>
          ) : filteredHistory.length === 0 ? (
            <p className="py-4 text-center text-xs text-slate-500 dark:text-slate-400">
              No matching history entries found.
            </p>
          ) : (
            <ul className="divide-y divide-violet-200/70 dark:divide-white/10 max-h-72 overflow-y-auto">
              {filteredHistory.map((entry) => (
                <li
                  key={entry.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 py-3 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      {entry.direction === 'outgoing' ? (
                        <ArrowUpRight className="h-3.5 w-3.5 text-violet-600 dark:text-[#C49BFF] shrink-0" />
                      ) : (
                        <ArrowDownLeft className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                      )}
                      <span className="font-semibold text-slate-900 dark:text-white truncate">
                        {entry.relativePath || entry.fileName}
                      </span>
                    </div>
                    <p className="mt-0.5 font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                      {formatBytes(entry.fileSize)} ·{' '}
                      {entry.direction === 'outgoing' ? 'To' : 'From'}{' '}
                      {entry.deviceName} · {formatDuration(entry.durationMs)} ·{' '}
                      {new Date(entry.timestamp).toLocaleString()}
                    </p>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    {entry.integrityVerified && (
                      <span className="inline-flex items-center gap-1 font-mono text-emerald-600 dark:text-emerald-400">
                        <ShieldCheck className="h-3.5 w-3.5" />
                        {entry.e2eeEncrypted ? 'AES-256-GCM · SHA-256' : 'SHA-256'}
                      </span>
                    )}
                    <span
                      className={`font-semibold capitalize ${
                        entry.status === 'completed'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {entry.status}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
};
