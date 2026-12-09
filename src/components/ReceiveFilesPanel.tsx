import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Download,
  File as FileIcon,
  FileArchive,
  FileText,
  Film,
  Image as ImageIcon,
  KeyRound,
  Laptop,
  Link2,
  Lock,
  LogOut,
  QrCode,
  Radio,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  SmartphoneNfc,
  Tablet,
  Trash2,
} from 'lucide-react';
import type {
  ActiveRoom,
  FileCategory,
  OnlineDevice,
  PeerVerificationState,
  PendingJoinConfirmation,
  ReceivedFileItem,
  SignalingStatus,
  WebRTCDiagnostics,
} from '../types/transfer';
import { formatBytes } from '../utils/formatters';
import { QrCameraScanner } from './QrCameraScanner';

interface ReceiveFilesPanelProps {
  localDevice: OnlineDevice | null;
  signalingStatus: SignalingStatus;
  activeRoom: ActiveRoom | null;
  pendingApprovalRoomId: string | null;
  diagnostics: WebRTCDiagnostics;
  peerVerification: PeerVerificationState;
  receivedFiles: ReceivedFileItem[];
  receivedEmptyFolders: string[];
  onValidateRoom: (payload: {
    roomId?: string;
    pairingCode?: string;
    qrRaw?: string;
  }) => Promise<{
    ok: boolean;
    message?: string;
    roomId?: string;
    qrToken?: string;
    qrTokenExpiresAt?: number;
    pairingCode?: string;
    hostName?: string;
    memberCount?: number;
    expiresAt?: number;
  }>;
  onRequestJoinRoom: (payload: {
    roomId: string;
    pairingCode?: string;
    qrToken?: string;
    method: 'code' | 'qr';
  }) => Promise<{ ok: boolean; message?: string }>;
  onLeaveRoom: () => void;
  onDownloadZip: (files: ReceivedFileItem[], archiveName: string, emptyFolders?: string[]) => Promise<void>;
  onFileDownloadTriggered: (fileName: string) => void;
  onRemoveReceivedFile: (id: string) => void;
  onClearReceivedFiles: () => void;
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

export const ReceiveFilesPanel: React.FC<ReceiveFilesPanelProps> = ({
  localDevice,
  signalingStatus,
  activeRoom,
  pendingApprovalRoomId,
  diagnostics,
  peerVerification,
  receivedFiles,
  receivedEmptyFolders,
  onValidateRoom,
  onRequestJoinRoom,
  onLeaveRoom,
  onDownloadZip,
  onFileDownloadTriggered,
  onRemoveReceivedFile,
  onClearReceivedFiles,
}) => {
  const [roomId, setRoomId] = useState('');
  const [connectionCode, setConnectionCode] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [packagingZip, setPackagingZip] = useState(false);
  const [pendingConfirm, setPendingConfirm] =
    useState<PendingJoinConfirmation | null>(null);
  const [statusNotice, setStatusNotice] = useState<{
    type: 'info' | 'error' | 'success';
    message: string;
  } | null>(null);

  const handleRoomIdChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const cleaned = e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '');
    setRoomId(cleaned);
    if (statusNotice) setStatusNotice(null);
  };

  const handleCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
    setConnectionCode(digits);
    if (statusNotice) setStatusNotice(null);
  };

  const handleQrDecoded = async (rawPayload: string) => {
    setScannerOpen(false);
    setStatusNotice({
      type: 'info',
      message: 'Validating scanned QR code with signaling server...',
    });

    const validation = await onValidateRoom({ qrRaw: rawPayload });
    if (!validation.ok || !validation.roomId) {
      setStatusNotice({
        type: 'error',
        message: validation.message || 'Could not validate scanned QR room.',
      });
      return;
    }

    setRoomId(validation.roomId);
    if (validation.pairingCode) {
      setConnectionCode(validation.pairingCode);
    }

    setPendingConfirm({
      roomId: validation.roomId,
      pairingCode: validation.pairingCode,
      qrToken: validation.qrToken,
      hostName: validation.hostName || 'Sender Device',
      memberCount: validation.memberCount ?? 1,
      expiresAt: validation.qrTokenExpiresAt ?? validation.expiresAt ?? Date.now(),
      source: 'qr',
    });
    setStatusNotice(null);
  };

  const handleConfirmJoin = async () => {
    if (!pendingConfirm) return;
    if (pendingConfirm.source === 'qr') {
      if (!pendingConfirm.qrToken && !/^\d{6}$/.test(pendingConfirm.pairingCode || '')) {
        setStatusNotice({
          type: 'error',
          message: 'Single-use QR token missing or expired. Scan a fresh QR code from the sender.',
        });
        return;
      }

      setSubmitting(true);
      const res = await onRequestJoinRoom({
        roomId: pendingConfirm.roomId,
        qrToken: pendingConfirm.qrToken,
        pairingCode: pendingConfirm.pairingCode,
        method: 'qr',
      });
      setSubmitting(false);
      setPendingConfirm(null);

      setStatusNotice({
        type: res.ok ? 'info' : 'error',
        message:
          res.message ||
          (res.ok
            ? 'QR token accepted. Pairing request sent to host for approval...'
            : 'Could not join room with QR token.'),
      });
      return;
    }

    const targetCode = pendingConfirm.pairingCode || connectionCode;
    if (!/^\d{6}$/.test(targetCode)) {
      setStatusNotice({
        type: 'error',
        message: 'A 6-digit pairing code is required to join this room.',
      });
      return;
    }

    setSubmitting(true);
    const res = await onRequestJoinRoom({
      roomId: pendingConfirm.roomId,
      pairingCode: targetCode,
      method: 'code',
    });
    setSubmitting(false);
    setPendingConfirm(null);

    setStatusNotice({
      type: res.ok ? 'info' : 'error',
      message:
        res.message ||
        (res.ok
          ? 'Pairing request sent to host. Waiting for approval...'
          : 'Could not join room.'),
    });
  };

  const handleConnectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanRoom = roomId.trim().toUpperCase();
    const cleanCode = connectionCode.trim();

    if (!/^BF-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(cleanRoom)) {
      setStatusNotice({
        type: 'error',
        message: 'Enter a valid Room ID (for example, BF-8492-K7A2).',
      });
      return;
    }

    if (!/^\d{6}$/.test(cleanCode)) {
      setStatusNotice({
        type: 'error',
        message: 'Enter the 6-digit pairing code shown on the sender device.',
      });
      return;
    }

    setSubmitting(true);
    const validation = await onValidateRoom({
      roomId: cleanRoom,
      pairingCode: cleanCode,
    });

    if (!validation.ok || !validation.roomId) {
      setSubmitting(false);
      setStatusNotice({
        type: 'error',
        message: validation.message || 'Room validation failed.',
      });
      return;
    }

    const res = await onRequestJoinRoom({
      roomId: validation.roomId,
      pairingCode: cleanCode,
      method: 'code',
    });
    setSubmitting(false);

    setStatusNotice({
      type: res.ok ? 'info' : 'error',
      message:
        res.message ||
        (res.ok
          ? 'Pairing request sent to host. Waiting for approval...'
          : 'Failed to send pairing request.'),
    });
  };

  const connectedPeers = activeRoom
    ? activeRoom.members.filter((m) => m.deviceId !== localDevice?.deviceId)
    : [];

  const receivedFolderNames = Array.from(
    new Set(
      [
        ...receivedFiles.map((f) => f.folderName).filter(Boolean),
        ...receivedEmptyFolders.map((p) => (p.includes('/') ? p.slice(0, p.indexOf('/')) : p)),
      ] as string[]
    )
  );

  const selectedFiles = receivedFiles.filter((f) => selectedIds.includes(f.id));
  const allSelected =
    receivedFiles.length > 0 && selectedFiles.length === receivedFiles.length;

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(receivedFiles.map((f) => f.id));
    }
  };

  const toggleSelectFile = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleTriggerZip = async (
    targetFiles: ReceivedFileItem[],
    archiveName: string,
    emptyDirs: string[] = []
  ) => {
    setPackagingZip(true);
    try {
      await onDownloadZip(targetFiles, archiveName, emptyDirs);
    } finally {
      setPackagingZip(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Room ID, 6-Digit Pairing Code, QR Scanner & Confirmation */}
        <div className="lg:col-span-7 space-y-5 rounded-xl border border-violet-200/80 dark:border-white/10 bg-violet-50/40 dark:bg-[#0D0A1A]/85 p-6">
          <form onSubmit={handleConnectSubmit} className="space-y-5">
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                Join a Sender Room
              </h3>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                Enter the Room ID and 6-digit pairing code, or scan the sender&apos;s QR code.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="receive-room-id"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Room ID
                </label>
                <div className="relative">
                  <Link2 className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    id="receive-room-id"
                    type="text"
                    value={roomId}
                    onChange={handleRoomIdChange}
                    placeholder="BF-8492-K7A2"
                    maxLength={14}
                    autoComplete="off"
                    className="w-full rounded-xl border border-violet-200 dark:border-white/15 bg-white dark:bg-[#141026] pl-9 pr-3 py-2.5 text-sm font-mono text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-violet-500 dark:focus:border-[#C49BFF] focus:outline-none focus:ring-2 focus:ring-violet-500/20"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="receive-connection-code"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  6-Digit Pairing Code
                </label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    id="receive-connection-code"
                    type="text"
                    inputMode="numeric"
                    value={connectionCode}
                    onChange={handleCodeChange}
                    placeholder="482910"
                    maxLength={6}
                    autoComplete="off"
                    className="w-full rounded-xl border border-violet-200 dark:border-white/15 bg-white dark:bg-[#141026] pl-9 pr-3 py-2.5 text-sm font-mono tabular-nums tracking-widest text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-violet-500 dark:focus:border-[#C49BFF] focus:outline-none focus:ring-2 focus:ring-violet-500/20"
                  />
                </div>
              </div>
            </div>

            {pendingConfirm && (
              <div className="rounded-xl border border-violet-400/40 bg-violet-500/10 p-4 space-y-3">
                <div className="flex items-start gap-2.5">
                  <CheckCircle2 className="h-4 w-4 text-violet-600 dark:text-[#D6B4FC] shrink-0 mt-0.5" />
                  <div className="text-sm">
                    <p className="font-semibold text-slate-900 dark:text-white">
                      Confirm joining room {pendingConfirm.roomId}?
                    </p>
                    <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
                      Hosted by <strong>{pendingConfirm.hostName}</strong> ·{' '}
                      {pendingConfirm.memberCount} member
                      {pendingConfirm.memberCount === 1 ? '' : 's'} currently in room.
                    </p>
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setPendingConfirm(null)}
                    className="rounded-full border border-violet-200 dark:border-white/15 bg-white dark:bg-[#141026] px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmJoin}
                    disabled={submitting}
                    className="rounded-full bg-[#140F29] hover:bg-[#231B45] text-white dark:bg-white dark:text-[#0D0A1A] dark:hover:bg-[#F3EAFF] px-4 py-1.5 text-xs font-semibold"
                  >
                    Confirm &amp; Request Join
                  </button>
                </div>
              </div>
            )}

            {statusNotice && (
              <div
                role="status"
                className={`flex items-start gap-2.5 rounded-xl border p-3.5 text-sm ${
                  statusNotice.type === 'error'
                    ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                    : 'border-violet-400/35 bg-violet-500/10 text-violet-900 dark:text-[#E9D5FF]'
                }`}
              >
                {statusNotice.type === 'error' ? (
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-violet-600 dark:text-[#D6B4FC]" />
                )}
                <p className="leading-relaxed">{statusNotice.message}</p>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <button
                type="button"
                onClick={() => setScannerOpen((prev) => !prev)}
                className="inline-flex items-center gap-2 rounded-full border border-violet-300/80 dark:border-white/18 bg-white/90 dark:bg-white/[0.06] hover:bg-violet-50 dark:hover:bg-white/10 px-4 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
              >
                <QrCode className="h-4 w-4 text-violet-600 dark:text-[#D6B4FC]" />
                {scannerOpen ? 'Hide QR Scanner' : 'Scan QR Code'}
              </button>

              <button
                type="submit"
                disabled={submitting || signalingStatus !== 'connected'}
                className="inline-flex items-center gap-2 rounded-full bg-[#140F29] hover:bg-[#231B45] text-white dark:bg-white dark:text-[#0D0A1A] dark:hover:bg-[#F3EAFF] disabled:opacity-50 px-5 py-2.5 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
              >
                <SmartphoneNfc className="h-4 w-4" />
                {submitting ? 'Requesting...' : 'Connect Device'}
              </button>
            </div>
          </form>

          {scannerOpen && (
            <QrCameraScanner
              onDecoded={handleQrDecoded}
              onClose={() => setScannerOpen(false)}
            />
          )}
        </div>

        {/* Right: Real Connected Device & DataChannel Display */}
        <div className="lg:col-span-5 rounded-xl border border-violet-200/80 dark:border-white/10 bg-violet-50/40 dark:bg-[#0D0A1A]/85 p-6">
          <div className="flex items-center justify-between gap-2 pb-4 border-b border-violet-200/80 dark:border-white/10">
            <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Connected Peer Devices
            </h3>
            {diagnostics.dataChannelState === 'open' ? (
              <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                WebRTC Connected
              </span>
            ) : activeRoom && connectedPeers.length > 0 ? (
              <span className="text-xs font-semibold text-violet-700 dark:text-[#C49BFF]">
                Connecting WebRTC...
              </span>
            ) : pendingApprovalRoomId ? (
              <span className="text-xs font-semibold text-amber-600 dark:text-amber-400">
                Pending Approval
              </span>
            ) : (
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Standby
              </span>
            )}
          </div>

          {activeRoom && connectedPeers.length > 0 ? (
            <div className="mt-4 space-y-4">
              <ul className="divide-y divide-violet-200/70 dark:divide-white/10 rounded-xl border border-violet-200/80 dark:border-white/10 bg-white dark:bg-[#141026] px-4">
                {connectedPeers.map((peer) => {
                  const PeerIcon =
                    peer.deviceType === 'mobile'
                      ? Smartphone
                      : peer.deviceType === 'tablet'
                        ? Tablet
                        : Laptop;
                  return (
                    <li
                      key={peer.deviceId}
                      className="flex items-center justify-between gap-3 py-3.5"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                          <PeerIcon className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                            {peer.name}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 capitalize">
                            {peer.role} · {peer.deviceType}
                          </p>
                        </div>
                      </div>
                      <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 shrink-0">
                        {diagnostics.dataChannelState === 'open'
                          ? 'Channel Open'
                          : diagnostics.iceConnectionState}
                      </span>
                    </li>
                  );
                })}
              </ul>

              <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>
                  Room{' '}
                  <span className="font-mono text-slate-800 dark:text-slate-200">
                    {activeRoom.roomId}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={onLeaveRoom}
                  className="inline-flex items-center gap-1 font-semibold text-rose-600 dark:text-rose-400 hover:underline"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Leave Room
                </button>
              </div>
            </div>
          ) : pendingApprovalRoomId ? (
            <div className="py-8 flex flex-col items-center text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-500 mb-3.5">
                <Clock className="h-5 w-5" />
              </div>
              <p className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Waiting for host approval
              </p>
              <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 max-w-xs leading-relaxed">
                Your request to join room{' '}
                <span className="font-mono">{pendingApprovalRoomId}</span> was sent. The sender must click Accept on their screen.
              </p>
            </div>
          ) : (
            <div className="py-8 flex flex-col items-center text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-violet-200 dark:border-white/12 bg-white dark:bg-[#141026] text-slate-400 dark:text-slate-500 mb-3.5">
                <Radio className="h-5 w-5" />
              </div>
              <p className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                No remote peer paired
              </p>
              <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 max-w-xs leading-relaxed">
                Enter a Room ID and 6-digit pairing code, scan a QR code, or send a direct pairing request from the online devices list.
              </p>
            </div>
          )}

          <div className="mt-2 rounded-xl border border-violet-200/80 dark:border-white/10 bg-white dark:bg-[#141026] p-3.5 text-xs text-slate-600 dark:text-slate-400 space-y-1.5">
            <div className="flex items-center justify-between">
              <span>Signaling Layer</span>
              <span className="font-mono text-slate-800 dark:text-slate-200">
                {signalingStatus === 'connected' ? 'Socket.IO Connected' : signalingStatus}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>DataChannel</span>
              <span className="font-mono text-slate-800 dark:text-slate-200">
                {diagnostics.dataChannelState}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>E2EE &amp; Peer Trust</span>
              <span
                className={`inline-flex items-center gap-1 font-mono font-semibold ${
                  peerVerification.status === 'encrypted_verified'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : peerVerification.status === 'identity_changed' ||
                        peerVerification.status === 'failed'
                      ? 'text-rose-600 dark:text-rose-400'
                      : peerVerification.status === 'encrypted_unverified'
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-slate-700 dark:text-slate-300'
                }`}
              >
                {peerVerification.status === 'encrypted_verified' ? (
                  <>
                    <ShieldCheck className="h-3.5 w-3.5" />
                    AES-256-GCM · Verified
                  </>
                ) : peerVerification.status === 'encrypted_unverified' ? (
                  <>
                    <Lock className="h-3.5 w-3.5" />
                    AES-256-GCM · Unverified
                  </>
                ) : peerVerification.status === 'identity_changed' ? (
                  <>
                    <ShieldAlert className="h-3.5 w-3.5" />
                    Identity Key Changed
                  </>
                ) : peerVerification.status === 'negotiating' ? (
                  'ECDH Negotiating...'
                ) : peerVerification.status === 'failed' ? (
                  'Encryption Failed'
                ) : (
                  'Standby'
                )}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Received Files Section (Explicit Consent Download + Streaming ZIP Packages) */}
      <div className="rounded-xl border border-violet-200/80 dark:border-white/10 bg-violet-50/40 dark:bg-[#0D0A1A]/85 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-violet-200/80 dark:border-white/10">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Received Files &amp; Folders
            </h3>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Completed files are verified by byte size and SHA-256 hash before enabling individual or ZIP download.
            </p>
          </div>
          {(receivedFiles.length > 0 || receivedEmptyFolders.length > 0) && (
            <div className="flex flex-wrap items-center gap-2">
              {receivedFiles.length > 1 && (
                <button
                  type="button"
                  onClick={toggleSelectAll}
                  className="inline-flex items-center gap-1.5 rounded-full border border-violet-200 dark:border-white/15 bg-white dark:bg-[#141026] px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-violet-50 dark:hover:bg-white/10 transition-colors"
                >
                  {allSelected ? 'Deselect All' : 'Select All'}
                </button>
              )}

              {selectedFiles.length > 0 && (
                <button
                  type="button"
                  disabled={packagingZip}
                  onClick={() =>
                    void handleTriggerZip(
                      selectedFiles,
                      `bf-selected-${selectedFiles.length}-files.zip`,
                      []
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#140F29] dark:bg-white text-white dark:text-[#0D0A1A] hover:bg-[#231B45] dark:hover:bg-[#F3EAFF] disabled:opacity-50 px-3.5 py-1.5 text-xs font-semibold transition-colors"
                >
                  <FileArchive className="h-3.5 w-3.5" />
                  {packagingZip
                    ? 'Building ZIP...'
                    : `Download Selected ZIP (${selectedFiles.length})`}
                </button>
              )}

              {receivedFiles.length > 1 && (
                <button
                  type="button"
                  disabled={packagingZip}
                  onClick={() =>
                    void handleTriggerZip(
                      receivedFiles,
                      'beyond-faheem-received.zip',
                      receivedEmptyFolders
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-full border border-violet-400/40 bg-violet-500/12 hover:bg-violet-500/20 disabled:opacity-50 px-3.5 py-1.5 text-xs font-semibold text-violet-700 dark:text-[#D6B4FC] transition-colors"
                >
                  <FileArchive className="h-3.5 w-3.5" />
                  Download All (.zip)
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setSelectedIds([]);
                  onClearReceivedFiles();
                }}
                className="inline-flex items-center gap-1.5 rounded-full border border-violet-200 dark:border-white/15 bg-white dark:bg-[#141026] px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-violet-50 dark:hover:bg-white/10 transition-colors"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Release All ({receivedFiles.length})
              </button>
            </div>
          )}
        </div>

        {/* Folder Archive Quick Actions */}
        {receivedFolderNames.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-2 pb-2">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Received folders:
            </span>
            {receivedFolderNames.map((folder) => {
              const folderFiles = receivedFiles.filter(
                (f) => f.folderName === folder
              );
              const folderEmpty = receivedEmptyFolders.filter(
                (p) => p === folder || p.startsWith(`${folder}/`)
              );
              return (
                <button
                  key={folder}
                  type="button"
                  disabled={packagingZip}
                  onClick={() =>
                    void handleTriggerZip(
                      folderFiles,
                      `${folder}.zip`,
                      folderEmpty
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-full border border-violet-200 dark:border-white/15 bg-white dark:bg-[#141026] hover:border-violet-500 px-3.5 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200 transition-colors"
                >
                  <FileArchive className="h-3.5 w-3.5 text-violet-600 dark:text-[#C49BFF]" />
                  Download {folder}.zip ({folderFiles.length})
                </button>
              );
            })}
          </div>
        )}

        {receivedFiles.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
            No files received in this session yet. Files sent by your paired peer will appear here for download.
          </div>
        ) : (
          <ul className="divide-y divide-violet-200/70 dark:divide-white/10 mt-2">
            {receivedFiles.map((file) => {
              const Icon = getCategoryIcon(file.category);
              const isChecked = selectedIds.includes(file.id);
              return (
                <li
                  key={file.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 py-4"
                >
                  <div className="flex items-start gap-3.5 min-w-0">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => toggleSelectFile(file.id)}
                      aria-label={`Select ${file.relativePath || file.fileName} for ZIP download`}
                      className="mt-3 h-4 w-4 rounded border-violet-300 dark:border-white/25 text-violet-600 focus:ring-violet-500"
                    />
                    {file.category === 'image' ? (
                      <img
                        src={file.blobUrl}
                        alt={`Received ${file.fileName}`}
                        className="h-10 w-10 shrink-0 rounded-lg object-cover border border-violet-200 dark:border-white/15 bg-white dark:bg-[#141026]"
                      />
                    ) : (
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-violet-200 dark:border-white/15 bg-white dark:bg-[#141026] text-violet-700 dark:text-[#D6B4FC]">
                        <Icon className="h-5 w-5" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                        {file.fileName}
                      </p>
                      {file.relativePath && (
                        <p className="truncate text-xs font-mono text-violet-700 dark:text-[#C49BFF] mt-0.5">
                          {file.relativePath}
                        </p>
                      )}
                      <p className="mt-0.5 text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                        {formatBytes(file.fileSize)} · From {file.senderName}
                      </p>
                      <p className="mt-1 inline-flex flex-wrap items-center gap-1.5 text-xs font-mono text-emerald-600 dark:text-emerald-400">
                        <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                        <span>SHA-256 verified: {file.sha256.slice(0, 16)}…</span>
                        {file.e2eeEncrypted && (
                          <span className="text-violet-700 dark:text-[#D6B4FC]">
                            · AES-256-GCM
                            {file.peerVerified ? ' · Verified Peer' : ''}
                          </span>
                        )}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <a
                      href={file.blobUrl}
                      download={file.fileName}
                      onClick={() => onFileDownloadTriggered(file.fileName)}
                      className="inline-flex items-center gap-1.5 rounded-full bg-[#140F29] hover:bg-[#231B45] text-white dark:bg-white dark:text-[#0D0A1A] dark:hover:bg-[#F3EAFF] px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download File
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedIds((prev) => prev.filter((id) => id !== file.id));
                        onRemoveReceivedFile(file.id);
                      }}
                      className="inline-flex items-center justify-center rounded-full border border-violet-200 dark:border-white/15 bg-white dark:bg-[#141026] hover:bg-violet-50 dark:hover:bg-white/10 p-2 text-slate-500 hover:text-rose-500 transition-colors"
                      aria-label={`Release ${file.fileName} from memory`}
                      title="Remove and release memory"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
};
