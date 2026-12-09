import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Edit3,
  KeyRound,
  Laptop,
  Lock,
  LogOut,
  PlusCircle,
  Radio,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Tablet,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type {
  ActiveRoom,
  IceConfiguration,
  IceTransportPolicyMode,
  OnlineDevice,
  PeerVerificationState,
  SignalingStatus,
  WebRTCDiagnostics,
} from '../types/transfer';
import { formatBytes } from '../utils/formatters';

interface DeviceConnectionSectionProps {
  localDevice: OnlineDevice | null;
  fallbackDeviceName: string;
  fallbackDeviceType: 'desktop' | 'tablet' | 'mobile';
  signalingStatus: SignalingStatus;
  onlineDevices: OnlineDevice[];
  activeRoom: ActiveRoom | null;
  qrPayload: string | null;
  iceConfig: IceConfiguration | null;
  diagnostics: WebRTCDiagnostics;
  peerVerification: PeerVerificationState;
  onUpdateDeviceName: (name: string) => void;
  onCreateRoom: () => void;
  onLeaveRoom: () => void;
  onRotatePairingCode: () => void;
  onRefreshQrToken: () => void;
  onVerifyPeer: () => void;
  onRevokeSession: () => void;
  onRequestDirectPair: (targetDeviceId: string) => void;
  onRetryIceConnection: () => void;
  onChangeIceTransportPolicy: (mode: IceTransportPolicyMode) => void;
  onToggleAdaptiveChunkMode: (enabled: boolean) => void;
  onCopyText: (label: string, value: string) => void;
}

function formatRemaining(expiresAt: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((expiresAt - nowMs) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export const DeviceConnectionSection: React.FC<DeviceConnectionSectionProps> = ({
  localDevice,
  fallbackDeviceName,
  fallbackDeviceType,
  signalingStatus,
  onlineDevices,
  activeRoom,
  qrPayload,
  iceConfig,
  diagnostics,
  peerVerification,
  onUpdateDeviceName,
  onCreateRoom,
  onLeaveRoom,
  onRotatePairingCode,
  onRefreshQrToken,
  onVerifyPeer,
  onRevokeSession,
  onRequestDirectPair,
  onRetryIceConnection,
  onChangeIceTransportPolicy,
  onToggleAdaptiveChunkMode,
  onCopyText,
}) => {
  const currentName = localDevice?.name ?? fallbackDeviceName;
  const currentType = localDevice?.deviceType ?? fallbackDeviceType;
  const isHost = Boolean(
    activeRoom && localDevice && activeRoom.hostDeviceId === localDevice.deviceId
  );
  const peerCount = activeRoom ? Math.max(0, activeRoom.members.length - 1) : 0;

  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(currentName);
  const [copiedField, setCopiedField] = useState<'room' | 'pin' | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Tick every second only when an active room exists so expiration timers stay accurate
  useEffect(() => {
    if (!activeRoom) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [activeRoom]);

  // Generate real scannable QR code image when qrPayload changes
  useEffect(() => {
    let active = true;
    if (!qrPayload) {
      setQrDataUrl(null);
      return;
    }
    QRCode.toDataURL(qrPayload, {
      width: 220,
      margin: 2,
      color: {
        dark: '#140F29',
        light: '#FFFFFF',
      },
      errorCorrectionLevel: 'M',
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl(null);
      });

    return () => {
      active = false;
    };
  }, [qrPayload]);

  const DeviceIcon =
    currentType === 'mobile'
      ? Smartphone
      : currentType === 'tablet'
        ? Tablet
        : Laptop;

  const handleSaveName = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draftName.trim();
    if (trimmed && trimmed.length >= 2) {
      onUpdateDeviceName(trimmed);
    } else {
      setDraftName(currentName);
    }
    setEditingName(false);
  };

  const handleCopy = (field: 'room' | 'pin', value: string, label: string) => {
    onCopyText(label, value);
    setCopiedField(field);
    window.setTimeout(() => {
      setCopiedField((current) => (current === field ? null : current));
    }, 1800);
  };

  // Connection stage calculation
  const stepNumber =
    signalingStatus !== 'connected'
      ? 0
      : !activeRoom
        ? 1
        : peerCount === 0
          ? 2
          : 3;

  const progressWidth =
    stepNumber === 0
      ? 'w-0'
      : stepNumber === 1
        ? 'w-1/3'
        : stepNumber === 2
          ? 'w-2/3'
          : 'w-full';

  const statusText =
    signalingStatus === 'connecting'
      ? 'Connecting to Signaling...'
      : signalingStatus === 'reconnecting'
        ? 'Reconnecting...'
        : signalingStatus === 'disconnected'
          ? 'Signaling Offline'
          : activeRoom && peerCount > 0
            ? `Paired (${peerCount} Peer${peerCount === 1 ? '' : 's'} Connected)`
            : activeRoom
              ? 'Room Open · Awaiting Peer'
              : 'Online · Ready to Pair';

  const otherOnlineDevices = onlineDevices.filter(
    (d) => d.deviceId !== localDevice?.deviceId
  );

  return (
    <section
      id="connection"
      className="py-12 sm:py-16 border-t border-violet-200/75 dark:border-white/10 bg-[#F7F5FC] dark:bg-[#090714]"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-violet-700 dark:text-[#C49BFF] mb-2">
              02. Real-Time Device Discovery &amp; Pairing
            </p>
            <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-950 dark:text-white">
              Live Devices, Room Code &amp;{' '}
              <span className="bf-headline-accent">QR Pairing</span>
            </h2>
          </div>

          <div className="flex items-center gap-2 text-xs font-medium">
            {signalingStatus === 'connected' ? (
              <Wifi className="h-4 w-4 text-emerald-500" />
            ) : (
              <WifiOff className="h-4 w-4 text-amber-500" />
            )}
            <span className="text-slate-600 dark:text-slate-300">
              {statusText}
            </span>
          </div>
        </div>

        {/* Top Row: Local Device + Active Room Controls (7 cols) & Scannable QR Panel (5 cols) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          <div className="lg:col-span-7 bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/12 p-6 flex flex-col justify-between gap-6">
            <div className="space-y-6">
              {/* Local Device Identity */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-violet-200/80 dark:border-white/10">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-violet-500/12 dark:bg-white/[0.08] text-violet-700 dark:text-[#D6B4FC] border border-violet-400/25 dark:border-white/10">
                    <DeviceIcon className="h-6 w-6" />
                  </div>
                  <div className="min-w-0">
                    {editingName ? (
                      <form onSubmit={handleSaveName} className="flex items-center gap-2">
                        <input
                          type="text"
                          value={draftName}
                          onChange={(e) => setDraftName(e.target.value)}
                          maxLength={40}
                          autoFocus
                          aria-label="Edit local device name"
                          className="rounded-lg border border-violet-500 bg-white dark:bg-[#0D0A1A] px-2.5 py-1 text-sm font-medium text-slate-900 dark:text-white focus:outline-none"
                        />
                        <button
                          type="submit"
                          className="rounded-full bg-[#140F29] dark:bg-white px-3 py-1 text-xs font-semibold text-white dark:text-[#0D0A1A] hover:bg-[#231B45] dark:hover:bg-[#F3EAFF]"
                        >
                          Save
                        </button>
                      </form>
                    ) : (
                      <div className="flex items-center gap-2">
                        <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white truncate">
                          {currentName}
                        </h3>
                        <button
                          type="button"
                          onClick={() => {
                            setDraftName(currentName);
                            setEditingName(true);
                          }}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-violet-100 dark:hover:bg-white/10 transition-colors"
                          aria-label="Rename local device"
                          title="Rename local device"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 capitalize">
                      {currentType} · ID{' '}
                      <span className="font-mono">
                        {localDevice?.deviceId ?? 'Registering...'}
                      </span>
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {activeRoom ? (
                    <button
                      type="button"
                      onClick={onLeaveRoom}
                      className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 px-4 py-2 text-xs font-semibold text-rose-600 dark:text-rose-400 transition-colors whitespace-nowrap shrink-0"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      {isHost ? 'Close Room' : 'Leave Room'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onCreateRoom}
                      disabled={signalingStatus !== 'connected'}
                      className="inline-flex items-center gap-1.5 rounded-full bg-[#140F29] hover:bg-[#231B45] text-white dark:bg-white dark:text-[#0D0A1A] dark:hover:bg-[#F3EAFF] disabled:opacity-50 px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                    >
                      <PlusCircle className="h-3.5 w-3.5" />
                      Create Room
                    </button>
                  )}
                </div>
              </div>

              {/* Active Room ID & 6-Digit Pairing Code Panel */}
              {activeRoom ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="rounded-xl border border-violet-200/80 dark:border-white/10 bg-violet-50/40 dark:bg-[#0D0A1A]/85 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                        Active Room ID
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          handleCopy('room', activeRoom.roomId, 'Room ID')
                        }
                        className="inline-flex items-center gap-1 text-xs font-medium text-violet-700 dark:text-[#C49BFF] hover:underline"
                      >
                        {copiedField === 'room' ? (
                          <>
                            <Check className="h-3.5 w-3.5" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            Copy
                          </>
                        )}
                      </button>
                    </div>
                    <p className="mt-2 font-mono text-lg font-semibold tracking-wider text-slate-950 dark:text-white tabular-nums">
                      {activeRoom.roomId}
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                      Expires in {formatRemaining(activeRoom.expiresAt, nowMs)}
                    </p>
                  </div>

                  {isHost && activeRoom.pairingCode ? (
                    <div className="rounded-xl border border-violet-200/80 dark:border-white/10 bg-violet-50/40 dark:bg-[#0D0A1A]/85 p-4">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                          6-Digit Pairing Code
                        </span>
                        <div className="flex items-center gap-2.5">
                          <button
                            type="button"
                            onClick={onRotatePairingCode}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-violet-700 dark:hover:text-[#D6B4FC]"
                            title="Generate a new 6-digit pairing code"
                          >
                            <RefreshCw className="h-3 w-3" />
                            Rotate
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              handleCopy(
                                'pin',
                                activeRoom.pairingCode!,
                                '6-Digit Pairing Code'
                              )
                            }
                            className="inline-flex items-center gap-1 text-xs font-medium text-violet-700 dark:text-[#C49BFF] hover:underline"
                          >
                            {copiedField === 'pin' ? (
                              <>
                                <Check className="h-3.5 w-3.5" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="h-3.5 w-3.5" />
                                Copy
                              </>
                            )}
                          </button>
                        </div>
                      </div>

                      {activeRoom.pairingCodeLocked ? (
                        <div className="mt-2 flex items-center gap-1.5 text-xs font-medium text-rose-600 dark:text-rose-400">
                          <ShieldAlert className="h-4 w-4 shrink-0" />
                          <span>Locked after invalid attempts — rotate code</span>
                        </div>
                      ) : (
                        <p className="mt-2 font-mono text-lg font-semibold tracking-widest text-slate-950 dark:text-white tabular-nums">
                          {activeRoom.pairingCode}
                        </p>
                      )}

                      {activeRoom.pairingCodeExpiresAt && (
                        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                          Code expires in{' '}
                          {formatRemaining(activeRoom.pairingCodeExpiresAt, nowMs)}
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-violet-200/80 dark:border-white/10 bg-violet-50/40 dark:bg-[#0D0A1A]/85 p-4 flex flex-col justify-between">
                      <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                        Room Role
                      </span>
                      <p className="mt-2 text-sm font-semibold text-emerald-600 dark:text-emerald-400">
                        Paired Peer Member
                      </p>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        Authorized by room host for signaling
                      </p>
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-violet-300/80 dark:border-white/15 bg-violet-50/40 dark:bg-[#0D0A1A]/80 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      No active room open
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Create a room to generate a server-verified Room ID, scannable QR code, and 6-digit pairing code.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={onCreateRoom}
                    disabled={signalingStatus !== 'connected'}
                    className="inline-flex items-center justify-center gap-1.5 rounded-full border border-violet-300/80 dark:border-white/18 bg-white/90 dark:bg-white/[0.06] hover:bg-violet-50 dark:hover:bg-white/10 px-4 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 transition-colors whitespace-nowrap shrink-0"
                  >
                    <KeyRound className="h-3.5 w-3.5 text-violet-600 dark:text-[#D6B4FC]" />
                    Generate Room
                  </button>
                </div>
              )}

              {/* 3-Step Connection Progress Indicator */}
              <div>
                <div className="flex items-center justify-between text-xs font-medium mb-2.5">
                  <span className="text-slate-700 dark:text-slate-300">
                    Signaling Handshake Progress
                  </span>
                  <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                    Step {stepNumber} of 3
                  </span>
                </div>

                <div className="h-2 w-full overflow-hidden rounded-full bg-violet-200/70 dark:bg-white/10">
                  <div
                    className={`h-full ${progressWidth} rounded-full bg-gradient-to-r from-violet-600 via-[#A78BFA] to-[#E5A95E] transition-all duration-300`}
                  />
                </div>

                <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                  <div>
                    <p
                      className={
                        stepNumber >= 1
                          ? 'font-semibold text-violet-700 dark:text-[#C49BFF]'
                          : 'font-medium text-slate-500 dark:text-slate-400'
                      }
                    >
                      1. Device Online
                    </p>
                    <p className="text-slate-500 dark:text-slate-400">
                      Socket registered
                    </p>
                  </div>
                  <div>
                    <p
                      className={
                        stepNumber >= 2
                          ? 'font-semibold text-violet-700 dark:text-[#C49BFF]'
                          : 'font-medium text-slate-500 dark:text-slate-400'
                      }
                    >
                      2. Room Active
                    </p>
                    <p className="text-slate-500 dark:text-slate-400">
                      QR &amp; PIN ready
                    </p>
                  </div>
                  <div>
                    <p
                      className={
                        stepNumber >= 3
                          ? 'font-semibold text-emerald-600 dark:text-emerald-400'
                          : 'font-medium text-slate-500 dark:text-slate-400'
                      }
                    >
                      3. Peers Paired
                    </p>
                    <p className="text-slate-500 dark:text-slate-400">
                      {diagnostics.dataChannelState === 'open'
                        ? 'DataChannel open'
                        : 'WebRTC connecting'}
                    </p>
                  </div>
                </div>
              </div>

              {/* WebRTC & ICE Diagnostics */}
              <div className="rounded-xl border border-violet-200/80 dark:border-white/10 bg-violet-50/40 dark:bg-[#0D0A1A]/85 p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      WebRTC Connection Diagnostics
                    </span>
                    <span
                      className={`font-mono text-[11px] font-semibold ${
                        diagnostics.networkQuality === 'excellent' ||
                        diagnostics.networkQuality === 'good'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : diagnostics.networkQuality === 'fair'
                            ? 'text-amber-600 dark:text-amber-400'
                            : diagnostics.networkQuality === 'poor'
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {diagnostics.networkQuality === 'excellent'
                        ? 'Quality: Excellent'
                        : diagnostics.networkQuality === 'good'
                          ? 'Quality: Good'
                          : diagnostics.networkQuality === 'fair'
                            ? 'Quality: Fair'
                            : diagnostics.networkQuality === 'poor'
                              ? 'Quality: Degraded'
                              : 'Quality: Standby'}
                    </span>
                  </div>

                  <span
                    className={`font-mono font-semibold ${
                      diagnostics.connectionTypeLabel === 'TURN Relay'
                        ? 'text-amber-600 dark:text-amber-400'
                        : diagnostics.isDirectConnection
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {diagnostics.dataChannelState === 'open'
                      ? diagnostics.connectionTypeLabel === 'TURN Relay'
                        ? `TURN Relay (${diagnostics.relayProtocol?.toUpperCase() ?? 'RELAY'})`
                        : diagnostics.connectionTypeLabel
                      : `Channel: ${diagnostics.dataChannelState}`}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-2.5 text-[11px] font-mono tabular-nums">
                  <div>
                    <span className="text-slate-400 block">PeerConn</span>
                    <span className="text-slate-700 dark:text-slate-300">
                      {diagnostics.peerConnectionState}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">ICE / Gathering</span>
                    <span className="text-slate-700 dark:text-slate-300">
                      {diagnostics.iceConnectionState} / {diagnostics.iceGatheringState}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Candidate Pair</span>
                    <span className="text-slate-700 dark:text-slate-300">
                      {diagnostics.selectedPairSummary ?? '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">STUN / TURN</span>
                    <span className="text-slate-700 dark:text-slate-300">
                      {iceConfig?.iceServers.filter((s) => s.urls.startsWith('stun')).length ?? 0} STUN ·{' '}
                      {iceConfig?.turnConfigured
                        ? diagnostics.relayAllocationFailed
                          ? 'TURN Error'
                          : 'TURN Ready'
                        : 'No TURN'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Measured RTT</span>
                    <span className="text-slate-700 dark:text-slate-300">
                      {diagnostics.roundTripTimeMs !== null
                        ? `${diagnostics.roundTripTimeMs} ms`
                        : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Packet Loss</span>
                    <span className="text-slate-700 dark:text-slate-300">
                      {diagnostics.packetLossPercent !== null
                        ? `${diagnostics.packetLossPercent}%`
                        : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Est. Bitrate</span>
                    <span className="text-slate-700 dark:text-slate-300">
                      {diagnostics.availableOutgoingBitrateBps !== null
                        ? diagnostics.availableOutgoingBitrateBps >= 1_000_000
                          ? `${(diagnostics.availableOutgoingBitrateBps / 1_000_000).toFixed(1)} Mbps`
                          : `${Math.round(diagnostics.availableOutgoingBitrateBps / 1000)} kbps`
                        : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Relayed Volume</span>
                    <span className="text-slate-700 dark:text-slate-300">
                      {diagnostics.routeType === 'relay'
                        ? formatBytes(diagnostics.relayBytesTransferred)
                        : '0 B (Direct)'}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-violet-200/80 dark:border-white/10 text-[11px]">
                  <label className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-400">
                    <span>ICE Policy (Test):</span>
                    <select
                      value={diagnostics.iceTransportPolicy}
                      onChange={(e) =>
                        onChangeIceTransportPolicy(
                          e.target.value as IceTransportPolicyMode
                        )
                      }
                      disabled={!iceConfig?.turnConfigured}
                      aria-label="ICE transport policy mode"
                      className="rounded-lg border border-violet-200 dark:border-white/15 bg-white dark:bg-[#141026] px-2 py-0.5 font-mono text-slate-800 dark:text-slate-200 disabled:opacity-50"
                    >
                      <option value="all">Auto (Direct Preferred)</option>
                      <option value="relay">Relay-Only Diagnostic</option>
                    </select>
                  </label>

                  <label className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={diagnostics.adaptiveChunkMode}
                      onChange={(e) => onToggleAdaptiveChunkMode(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-violet-300 dark:border-white/25 text-violet-600 focus:ring-violet-500"
                    />
                    <span>Adaptive chunk sizing</span>
                  </label>
                </div>

                {(diagnostics.lastError ||
                  diagnostics.iceConnectionState === 'failed' ||
                  diagnostics.iceConnectionState === 'disconnected') && (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-violet-200/80 dark:border-white/10">
                    <p className="text-rose-600 dark:text-rose-400 leading-relaxed">
                      {diagnostics.lastError ||
                        'WebRTC connection interrupted. Click Retry Connection to renegotiate ICE.'}
                    </p>
                    <button
                      type="button"
                      onClick={onRetryIceConnection}
                      className="inline-flex items-center gap-1 rounded-full bg-[#140F29] dark:bg-white hover:bg-[#231B45] dark:hover:bg-[#F3EAFF] px-3.5 py-1.5 text-xs font-semibold text-white dark:text-[#0D0A1A] whitespace-nowrap shrink-0"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Retry Connection
                    </button>
                  </div>
                )}
              </div>
              {/* End-to-End Encryption & Peer Verification */}
              <div className="rounded-xl border border-violet-200/80 dark:border-white/10 bg-violet-50/40 dark:bg-[#0D0A1A]/85 p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {peerVerification.status === 'encrypted_verified' ? (
                      <ShieldCheck className="h-4 w-4 text-emerald-500 shrink-0" />
                    ) : peerVerification.status === 'identity_changed' ||
                      peerVerification.status === 'failed' ? (
                      <ShieldAlert className="h-4 w-4 text-rose-500 shrink-0" />
                    ) : (
                      <Lock className="h-4 w-4 text-violet-700 dark:text-[#D6B4FC] shrink-0" />
                    )}
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      End-to-End Encryption (AES-256-GCM)
                    </span>
                  </div>

                  <span
                    className={`font-mono text-[11px] font-semibold ${
                      peerVerification.status === 'encrypted_verified'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : peerVerification.status === 'encrypted_unverified'
                          ? 'text-amber-600 dark:text-amber-400'
                          : peerVerification.status === 'identity_changed' ||
                              peerVerification.status === 'failed'
                            ? 'text-rose-600 dark:text-rose-400'
                            : peerVerification.status === 'negotiating'
                              ? 'text-violet-700 dark:text-[#C49BFF]'
                              : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {peerVerification.status === 'encrypted_verified'
                      ? 'E2EE Active · Peer Verified'
                      : peerVerification.status === 'encrypted_unverified'
                        ? 'E2EE Active · Unverified Peer'
                        : peerVerification.status === 'identity_changed'
                          ? 'Identity Key Changed'
                          : peerVerification.status === 'negotiating'
                            ? 'Negotiating ECDH P-256...'
                            : peerVerification.status === 'failed'
                              ? 'Encryption Failed'
                              : 'Standby'}
                  </span>
                </div>

                {(peerVerification.identityChangedWarning ||
                  (peerVerification.status === 'failed' &&
                    peerVerification.errorMessage)) && (
                  <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-700 dark:text-rose-300 leading-relaxed">
                    {peerVerification.identityChangedWarning
                      ? `Warning: Peer identity key changed (${peerVerification.previousTrustedFingerprint?.slice(0, 12) ?? 'previous'} -> ${peerVerification.remoteIdentityFingerprint?.slice(0, 12) ?? 'new'}). Verify the Safety Number out-of-band before trusting.`
                      : peerVerification.errorMessage}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11px] font-mono tabular-nums">
                  <div>
                    <span className="text-slate-400 block">Your Identity Key</span>
                    <span className="text-slate-700 dark:text-slate-300 truncate block">
                      {peerVerification.localIdentityFingerprint ?? 'Initializing...'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Peer Identity Key</span>
                    <span className="text-slate-700 dark:text-slate-300 truncate block">
                      {peerVerification.remoteIdentityFingerprint ?? 'No peer connected'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Transport &amp; Key ID</span>
                    <span className="text-slate-700 dark:text-slate-300">
                      {peerVerification.dtlsVerified ? 'DTLS Verified' : 'DTLS Pending'} ·{' '}
                      {peerVerification.sessionKeyId
                        ? `Key ${peerVerification.sessionKeyId}`
                        : 'No session key'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Trust Status</span>
                    <span
                      className={
                        peerVerification.peerTrust === 'trusted'
                          ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                          : peerVerification.peerTrust === 'changed'
                            ? 'text-rose-600 dark:text-rose-400 font-semibold'
                            : 'text-amber-600 dark:text-amber-400'
                      }
                    >
                      {peerVerification.peerTrust === 'trusted'
                        ? 'Pinned & Verified'
                        : peerVerification.peerTrust === 'changed'
                          ? 'Key Mismatch Detected'
                          : 'Unverified (TOFU Pending)'}
                    </span>
                  </div>
                </div>

                {peerVerification.safetyNumber && (
                  <div className="rounded-xl border border-violet-200 dark:border-white/12 bg-white dark:bg-[#141026] p-3 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                        Safety Number (Compare on both screens)
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        {peerVerification.peerTrust !== 'trusted' ? (
                          <button
                            type="button"
                            onClick={onVerifyPeer}
                            className="inline-flex items-center gap-1 rounded-full bg-emerald-600 hover:bg-emerald-500 px-3 py-1 text-[11px] font-semibold text-white transition-colors"
                          >
                            <ShieldCheck className="h-3 w-3" />
                            Verify &amp; Trust Peer
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                            <ShieldCheck className="h-3.5 w-3.5" />
                            Safety Number Verified
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={onRevokeSession}
                          className="inline-flex items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 px-3 py-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400 transition-colors"
                        >
                          Revoke &amp; Wipe Keys
                        </button>
                      </div>
                    </div>
                    <p className="font-mono text-sm sm:text-base font-semibold tracking-wider text-violet-800 dark:text-[#E9D5FF] tabular-nums">
                      {peerVerification.safetyNumber}
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* STUN / ICE Preparation Status */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-4 border-t border-violet-200/80 dark:border-white/10 text-xs text-slate-500 dark:text-slate-400">
              <span>
                Transport:{' '}
                <span className="font-mono text-slate-700 dark:text-slate-300">
                  DTLS + AES-256-GCM DataChannel
                </span>{' '}
                ·{' '}
                {iceConfig?.turnConfigured
                  ? `TURN ${iceConfig.turnAuthMode === 'ephemeral-hmac' ? 'HMAC REST' : 'Static'} (${(iceConfig.protocols ?? ['udp']).join('/').toUpperCase()})`
                  : 'STUN direct traversal only'}
              </span>
              <span className="font-mono text-slate-400 dark:text-slate-500">
                Phase 6 E2EE Security Engine Active
              </span>
            </div>
          </div>

          {/* Right: Scannable QR Code Panel */}
          <div className="lg:col-span-5 bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/12 p-6 flex flex-col items-center justify-center text-center">
            <div className="w-full flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 mb-5">
              <span className="font-medium text-slate-800 dark:text-slate-200">
                Single-Use QR Pairing
              </span>
              <div className="flex items-center gap-2">
                {isHost && activeRoom && (
                  <button
                    type="button"
                    onClick={onRefreshQrToken}
                    className="inline-flex items-center gap-1 text-xs font-medium text-violet-700 dark:text-[#C49BFF] hover:underline"
                    title="Issue a fresh single-use QR token"
                  >
                    <RefreshCw className="h-3 w-3" />
                    New QR
                  </button>
                )}
                <span className="font-mono">
                  {qrDataUrl ? 'Single-Use' : 'Standby'}
                </span>
              </div>
            </div>

            {qrDataUrl && activeRoom ? (
              <>
                <div className="rounded-2xl border border-violet-200 dark:border-white/15 bg-white p-3.5 shadow-sm">
                  <img
                    src={qrDataUrl}
                    alt={`QR code for room ${activeRoom.roomId}`}
                    className="h-44 w-44 sm:h-48 sm:w-48 block"
                  />
                </div>
                <p className="mt-4 font-mono text-xs font-semibold text-slate-800 dark:text-slate-200">
                  {activeRoom.roomId}
                </p>
                {activeRoom.qrTokenExpiresAt && (
                  <p className="mt-1 font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    Token expires in {formatRemaining(activeRoom.qrTokenExpiresAt, nowMs)}
                  </p>
                )}
                <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 max-w-xs leading-relaxed">
                  Contains a short-lived single-use pairing token—never embeds private keys or secrets. Automatically rotates after use.
                </p>
              </>
            ) : (
              <div className="py-10 flex flex-col items-center">
                <div className="flex h-20 w-20 items-center justify-center rounded-2xl border border-dashed border-violet-300/80 dark:border-white/15 bg-violet-50/40 dark:bg-[#0D0A1A] text-slate-400 dark:text-slate-500 mb-4">
                  <Radio className="h-8 w-8" />
                </div>
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  {activeRoom
                    ? 'Joined as Peer'
                    : 'Create a Room to Generate QR'}
                </p>
                <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 max-w-xs leading-relaxed">
                  {activeRoom
                    ? 'Only the room host displays the room QR pairing code.'
                    : 'Click "Create Room" to generate a live single-use QR code backed by the signaling server.'}
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Bottom Row: Live Online Devices List (7 cols) & Room Members (5 cols) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Live Online Devices */}
          <div className="lg:col-span-7 bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/12 p-6">
            <div className="flex items-center justify-between gap-4 pb-4 border-b border-violet-200/80 dark:border-white/10">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                  Available Online Devices
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Real-time sessions connected to the signaling server (open another tab or device to discover)
                </p>
              </div>
              <span className="font-mono text-xs font-semibold text-violet-700 dark:text-[#C49BFF] tabular-nums shrink-0">
                {onlineDevices.length} online
              </span>
            </div>

            {otherOnlineDevices.length === 0 ? (
              <div className="py-8 text-center">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                  No other online devices detected right now
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                  Open Beyond Faheem Transfer in a second browser tab or on your mobile phone to see real-time presence updates here.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-violet-200/70 dark:divide-white/10 mt-2">
                {otherOnlineDevices.map((dev) => {
                  const Icon =
                    dev.deviceType === 'mobile'
                      ? Smartphone
                      : dev.deviceType === 'tablet'
                        ? Tablet
                        : Laptop;

                  const hasOpenRoom = Boolean(dev.currentRoomId);
                  const alreadyInSameRoom = Boolean(
                    activeRoom && dev.currentRoomId === activeRoom.roomId
                  );

                  return (
                    <li
                      key={dev.deviceId}
                      className="flex items-center justify-between gap-4 py-3.5"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-violet-500/10 dark:bg-white/[0.08] text-violet-700 dark:text-[#D6B4FC]">
                          <Icon className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                            {dev.name}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 capitalize">
                            {dev.deviceType} ·{' '}
                            {hasOpenRoom
                              ? `Hosting/In Room ${dev.currentRoomId}`
                              : 'Online (No open room)'}
                          </p>
                        </div>
                      </div>

                      {alreadyInSameRoom ? (
                        <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 whitespace-nowrap shrink-0">
                          In Your Room
                        </span>
                      ) : hasOpenRoom ? (
                        <button
                          type="button"
                          onClick={() => onRequestDirectPair(dev.deviceId)}
                          className="rounded-full bg-[#140F29] hover:bg-[#231B45] text-white dark:bg-white dark:text-[#0D0A1A] dark:hover:bg-[#F3EAFF] px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                        >
                          Request Pair
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400 dark:text-slate-500 whitespace-nowrap shrink-0">
                          Standby
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Active Room Members */}
          <div className="lg:col-span-5 bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/12 p-6">
            <div className="flex items-center justify-between gap-2 pb-4 border-b border-violet-200/80 dark:border-white/10">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-violet-700 dark:text-[#C49BFF]" />
                <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                  Room Members
                </h3>
              </div>
              <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {activeRoom ? activeRoom.members.length : 0} active
              </span>
            </div>

            {!activeRoom ? (
              <div className="py-8 text-center">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                  Not in a room
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Create a room or join one from Receive Files to view live room members.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-violet-200/70 dark:divide-white/10 mt-2">
                {activeRoom.members.map((member) => {
                  const isSelf = member.deviceId === localDevice?.deviceId;
                  return (
                    <li
                      key={member.deviceId}
                      className="flex items-center justify-between gap-3 py-3"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-slate-900 dark:text-white">
                          {member.name} {isSelf ? '(You)' : ''}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 capitalize">
                          {member.role} · {member.deviceType}
                        </p>
                      </div>
                      <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400 shrink-0">
                        Online
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
