import type {
  IceConfiguration,
  IceTransportPolicyMode,
  PeerVerificationState,
  QueuedFile,
  ReceivedFileItem,
  SecurityPrivacySettings,
  TransferHistoryEntry,
  TransferItem,
  WebRTCDiagnostics,
  WebRTCSignalMessage,
} from '../types/transfer.ts';
import { detectFileCategory } from '../utils/formatters.ts';
import { sanitizeRelativePath } from '../utils/folderScanner.ts';
import { IncrementalSha256 } from '../utils/sha256.ts';
import {
  BUFFERED_AMOUNT_HIGH_WATER,
  BUFFERED_AMOUNT_LOW_THRESHOLD,
  decodeEncryptedBinaryChunkFrame,
  encodeEncryptedBinaryChunkFrame,
  IncomingFileAssembler,
  ReplayChunkTracker,
  resolveConfiguredChunkSize,
  TransferControlMessage,
  validateFileMetaMessage,
  validateResumeProbeMessage,
} from './chunkProtocol.ts';
import {
  decryptAesGcmChunk,
  decryptControlMessage,
  deriveE2EESession,
  type DerivedE2EESession,
  destroyE2EESession,
  encryptAesGcmChunk,
  encryptControlMessage,
  type EphemeralEcdhPair,
  generateEphemeralEcdhKeyPair,
  generateRandomBytes,
  generateSecureEpochId,
  type LocalIdentityKeyRecord,
  signKeyExchangeHello,
  type SignedKeyExchangeHello,
  verifyKeyExchangeHello,
} from './e2eeCrypto.ts';
import {
  classifyConnectionRoute,
  computeAdaptiveChunkSize,
  evaluateNetworkQuality,
} from './networkDiagnostics.ts';
import { signalingClient } from './signalingClient.ts';
import { transferStore } from './transferStore.ts';

export interface WebRTCEngineCallbacks {
  onDiagnosticsChange: (diag: WebRTCDiagnostics) => void;
  onVerificationChange?: (state: PeerVerificationState) => void;
  onSecurityWarning?: (title: string, message: string) => void;
  onTransferUpsert: (item: TransferItem) => void;
  onReceivedFile: (file: ReceivedFileItem) => void;
  onEmptyFoldersReceived?: (folders: string[]) => void;
  onHistoryRecorded?: (entry: TransferHistoryEntry) => void;
  onQueueStateChange?: (state: {
    queuePaused: boolean;
    queuedIds: string[];
  }) => void;
  onNotify: (
    title: string,
    description: string | undefined,
    variant: 'info' | 'success' | 'warning' | 'error'
  ) => void;
}

interface OutgoingQueueEntry {
  transferId: string;
  transferKey: string;
  transferSeq: number;
  transferSalt4: Uint8Array;
  queuedFile: QueuedFile;
  roomId: string;
  senderName: string;
  receiverName: string;
  cancelled: boolean;
  paused: boolean;
  pausedByNetwork: boolean;
  pauseWaiters: Array<() => void>;
  chunkIndex: number;
  bytesSent: number;
  startedAt: number;
  hasher: IncrementalSha256;
  resumeAckWaiter?: (ack: {
    accepted: boolean;
    nextChunkIndex: number;
    verifiedBytes: number;
    reason?: string;
  }) => void;
}

const DEFAULT_CONNECT_TIMEOUT_MS =
  Number.parseInt(
    String(import.meta.env.VITE_WEBRTC_CONNECT_TIMEOUT_MS || '20000'),
    10
  ) || 20_000;

export class WebRTCFileTransferEngine {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private callbacks: WebRTCEngineCallbacks;

  private roomId: string | null = null;
  private localDeviceId: string | null = null;
  private localDeviceName = 'Local Device';
  private remoteDeviceId: string | null = null;
  private remoteDeviceName: string | null = null;
  private isHost = false;
  private iceConfig: IceConfiguration | null = null;

  private pendingIceCandidates: RTCIceCandidateInit[] = [];
  private connectTimeoutId: number | null = null;
  private statsPollId: number | null = null;
  private turnRefreshTimeoutId: number | null = null;
  private iceRestartAttempted = false;
  private isTabHidden = false;
  private iceTransportPolicy: IceTransportPolicyMode = 'all';
  private adaptiveChunkMode = true;
  private lastReportedRelayBytes = 0;

  private chunkSizeBytes = resolveConfiguredChunkSize(
    import.meta.env.VITE_CHUNK_SIZE_BYTES
  );
  private speedLimitBps: number | null = null;
  private readonly concurrencyLimit = 1;
  private nextTransferSeq = 1;

  private queuePaused = false;
  private outgoingQueue: OutgoingQueueEntry[] = [];
  private activeOutgoing: OutgoingQueueEntry | null = null;
  private suspendedOutgoingForReconnect: OutgoingQueueEntry[] = [];
  private pendingEmptyFolders: string[] = [];
  private isSendingLoopRunning = false;

  // Retain metadata + File reference for Retry on failed/cancelled outgoing items
  private readonly retryableOutgoingMap = new Map<
    string,
    {
      queuedFile: QueuedFile;
      roomId: string;
      senderName: string;
      receiverName: string;
    }
  >();

  private readonly incomingAssemblers = new Map<number, IncomingFileAssembler>();
  private readonly suspendedIncomingByKey = new Map<
    string,
    {
      assembler: IncomingFileAssembler;
      item: TransferItem;
      startedAt: number;
    }
  >();
  private readonly incomingTransferMeta = new Map<
    number,
    {
      item: TransferItem;
      windowStartMs: number;
      windowBytes: number;
      startedAt: number;
    }
  >();

  // Phase 6 E2EE & Identity Verification State
  private localIdentity: LocalIdentityKeyRecord | null = null;
  private localEcdhPair: EphemeralEcdhPair | null = null;
  private localEcdhEpoch: string | null = null;
  private remoteHelloPending: { fromDeviceId: string; roomId: string; hello: unknown } | null = null;
  private pendingRemoteConfirm: { fromDeviceId: string; roomId: string; payload: unknown } | null = null;
  private e2eeSession: DerivedE2EESession | null = null;
  private peerConfirmedKey = false;
  private controlSendChain: Promise<boolean> = Promise.resolve(true);
  private readonly replayChunkTracker = new ReplayChunkTracker();
  private inactivityCheckId: number | null = null;
  private lastActivityAt = Date.now();
  private securitySettings: SecurityPrivacySettings = {
    requirePeerVerification: false,
    inactivityTimeoutMinutes: 15,
    saveLocalHistory: true,
  };

  private peerVerification: PeerVerificationState = {
    status: 'idle',
    peerTrust: 'unverified',
    remoteDeviceId: null,
    remoteDeviceName: null,
    localIdentityFingerprint: null,
    remoteIdentityFingerprint: null,
    previousTrustedFingerprint: null,
    safetyNumber: null,
    sessionKeyId: null,
    sessionEpoch: null,
    identityChangedWarning: false,
    dtlsVerified: false,
    lastHandshakeAt: null,
    errorMessage: null,
  };

  private diagnostics: WebRTCDiagnostics = {
    peerConnectionState: 'idle',
    iceConnectionState: 'idle',
    iceGatheringState: 'idle',
    dataChannelState: 'idle',
    routeType: 'unknown',
    connectionTypeLabel: 'Idle',
    isDirectConnection: false,
    relayProtocol: null,
    selectedPairSummary: null,
    roundTripTimeMs: null,
    packetLossPercent: null,
    availableOutgoingBitrateBps: null,
    networkQuality: 'unknown',
    iceTransportPolicy: 'all',
    adaptiveChunkMode: true,
    turnFallbackSuggested: false,
    relayAllocationFailed: false,
    turnCredentialExpiresAt: null,
    relayBytesTransferred: 0,
    remoteDeviceId: null,
    remoteDeviceName: null,
    chunkSizeBytes: this.chunkSizeBytes,
    speedLimitBps: null,
    concurrencyLimit: 1,
    bufferedAmountBytes: 0,
    e2eeStatus: 'idle',
    dtlsVerified: false,
    e2eeSessionKeyId: null,
    lastError: null,
  };

  constructor(callbacks: WebRTCEngineCallbacks) {
    this.callbacks = callbacks;
    void this.loadLocalIdentityFingerprint();
  }

  private async loadLocalIdentityFingerprint(): Promise<void> {
    try {
      const id = await transferStore.getOrCreateLocalIdentity();
      this.localIdentity = id;
      this.updateVerification({ localIdentityFingerprint: id.fingerprint });
    } catch {
      // Handled again during peer connection setup
    }
  }

  getVerificationState(): PeerVerificationState {
    return { ...this.peerVerification };
  }

  getSecuritySettings(): SecurityPrivacySettings {
    return { ...this.securitySettings };
  }

  updateSecuritySettings(patch: Partial<SecurityPrivacySettings>): SecurityPrivacySettings {
    this.securitySettings = { ...this.securitySettings, ...patch };
    if (patch.inactivityTimeoutMinutes !== undefined && this.e2eeSession) {
      this.touchActivity();
      this.startInactivityMonitor();
    }
    return { ...this.securitySettings };
  }

  isE2EEReadyForTransfer(): boolean {
    if (
      !this.e2eeSession ||
      this.e2eeSession.destroyed ||
      !this.peerConfirmedKey ||
      this.peerVerification.status === 'failed' ||
      this.peerVerification.status === 'identity_changed'
    ) {
      return false;
    }
    if (
      this.securitySettings.requirePeerVerification &&
      this.peerVerification.peerTrust !== 'trusted'
    ) {
      return false;
    }
    return true;
  }

  async verifyAndTrustCurrentPeer(): Promise<boolean> {
    const remoteId = this.peerVerification.remoteDeviceId;
    const remoteFp = this.peerVerification.remoteIdentityFingerprint;
    if (!remoteId || !remoteFp || !this.e2eeSession || this.e2eeSession.destroyed) {
      return false;
    }

    await transferStore.trustPeer(
      remoteId,
      remoteFp,
      this.remoteDeviceName ?? 'Verified Peer'
    );

    const nextStatus = this.peerConfirmedKey
      ? 'encrypted_verified'
      : this.peerVerification.status;

    this.updateVerification({
      peerTrust: 'trusted',
      identityChangedWarning: false,
      previousTrustedFingerprint: null,
      status: nextStatus,
      errorMessage: null,
    });
    this.updateDiagnostics({ e2eeStatus: nextStatus });
    this.touchActivity();

    this.callbacks.onNotify(
      'Peer identity verified',
      'Safety Number confirmed and peer fingerprint pinned locally.',
      'success'
    );

    if (this.isDataChannelOpen() && this.isE2EEReadyForTransfer() && !this.queuePaused) {
      void this.onChannelReopened();
    }
    return true;
  }

  async resetLocalIdentityAndTrust(): Promise<void> {
    await transferStore.clearTrustedPeers();
    const rotated = await transferStore.rotateLocalIdentity();
    this.localIdentity = rotated;
    this.updateVerification({
      localIdentityFingerprint: rotated.fingerprint,
      peerTrust: 'unverified',
    });
    if (this.e2eeSession) {
      await this.revokeActiveSession('Local identity key rotated by user.');
    }
  }

  async revokeActiveSession(reason = 'Session revoked by user.'): Promise<void> {
    this.failInFlightTransfers(reason);
    this.destroyCurrentE2EESession();
    this.replayChunkTracker.clearAll();
    this.closeConnection(true, false);
    try {
      await signalingClient.revokeSession(reason);
    } catch {
      // Ignore signaling revoke errors if already disconnected
    }
    this.callbacks.onNotify('Secure session ended', reason, 'warning');
  }

  getChunkSizeBytes(): number {
    return this.chunkSizeBytes;
  }

  setChunkSizeBytes(size: number): void {
    this.chunkSizeBytes = resolveConfiguredChunkSize(size);
    this.updateDiagnostics({ chunkSizeBytes: this.chunkSizeBytes });
  }

  setAdaptiveChunkMode(enabled: boolean): void {
    this.adaptiveChunkMode = enabled;
    this.updateDiagnostics({ adaptiveChunkMode: enabled });
  }

  getIceTransportPolicy(): IceTransportPolicyMode {
    return this.iceTransportPolicy;
  }

  async setIceTransportPolicy(mode: IceTransportPolicyMode): Promise<void> {
    if (this.iceTransportPolicy === mode) return;
    this.iceTransportPolicy = mode;
    this.updateDiagnostics({ iceTransportPolicy: mode, lastError: null });

    // If a peer connection is active, cleanly recreate/renegotiate with the updated policy
    if (
      this.pc &&
      this.roomId &&
      this.localDeviceId &&
      this.remoteDeviceId &&
      this.remoteDeviceName &&
      this.iceConfig
    ) {
      const snapshot = {
        roomId: this.roomId,
        localDeviceId: this.localDeviceId,
        localDeviceName: this.localDeviceName,
        remoteDeviceId: this.remoteDeviceId,
        remoteDeviceName: this.remoteDeviceName,
        isHost: this.isHost,
        iceConfig: this.iceConfig,
      };
      this.closeConnection(false, true);
      await this.ensurePeerConnection(snapshot);
    }
  }

  getSpeedLimitBps(): number | null {
    return this.speedLimitBps;
  }

  setSpeedLimitBps(bps: number | null): void {
    this.speedLimitBps = bps && bps > 0 ? bps : null;
    this.updateDiagnostics({ speedLimitBps: this.speedLimitBps });
  }

  isQueuePaused(): boolean {
    return this.queuePaused;
  }

  getQueuedTransferIds(): string[] {
    return this.outgoingQueue.map((e) => e.transferId);
  }

  getDiagnostics(): WebRTCDiagnostics {
    return { ...this.diagnostics };
  }

  isDataChannelOpen(): boolean {
    return Boolean(this.dc && this.dc.readyState === 'open');
  }

  handleVisibilityChange(hidden: boolean): void {
    this.isTabHidden = hidden;
    if (hidden) {
      this.stopStatsPolling();
    } else if (this.isDataChannelOpen()) {
      void this.inspectCandidatePairStats();
      this.startStatsPolling();
    }
  }

  async ensurePeerConnection(params: {
    roomId: string;
    localDeviceId: string;
    localDeviceName: string;
    remoteDeviceId: string;
    remoteDeviceName: string;
    isHost: boolean;
    iceConfig: IceConfiguration;
  }): Promise<void> {
    this.localDeviceId = params.localDeviceId;
    this.localDeviceName = params.localDeviceName;
    this.iceConfig = params.iceConfig;

    const alreadyConnectedToSamePeer =
      this.pc &&
      this.roomId === params.roomId &&
      this.remoteDeviceId === params.remoteDeviceId &&
      this.pc.connectionState !== 'closed' &&
      this.pc.connectionState !== 'failed';

    if (alreadyConnectedToSamePeer) {
      this.remoteDeviceName = params.remoteDeviceName;
      this.updateDiagnostics({ remoteDeviceName: params.remoteDeviceName });
      return;
    }

    const preserveSuspended = this.roomId === params.roomId;
    this.closeConnection(false, preserveSuspended);

    // Refresh ephemeral TURN credentials if expired or within 2 minutes of expiry
    let activeIceConfig = params.iceConfig;
    if (
      activeIceConfig.turnConfigured &&
      activeIceConfig.expiresAt &&
      activeIceConfig.expiresAt - Date.now() < 120_000
    ) {
      const refreshed = await signalingClient.requestTurnCredentials(params.roomId);
      if (refreshed) {
        activeIceConfig = refreshed;
      }
    }

    this.roomId = params.roomId;
    this.remoteDeviceId = params.remoteDeviceId;
    this.remoteDeviceName = params.remoteDeviceName;
    this.isHost = params.isHost;
    this.iceConfig = activeIceConfig;
    this.iceRestartAttempted = false;
    this.lastReportedRelayBytes = 0;
    this.touchActivity();

    // Initialize Phase 6 E2EE Ephemeral ECDH P-256 & Identity Signature before SDP completes
    await this.initiateE2EEHandshake(params.roomId, params.remoteDeviceId, params.remoteDeviceName);

    const effectivePolicy: IceTransportPolicyMode =
      this.iceTransportPolicy === 'relay' && activeIceConfig.turnConfigured
        ? 'relay'
        : 'all';

    const pc = new RTCPeerConnection({
      iceServers:
        activeIceConfig.iceServers.length > 0
          ? activeIceConfig.iceServers
          : [{ urls: 'stun:stun.l.google.com:19302' }],
      iceTransportPolicy: effectivePolicy,
      iceCandidatePoolSize: 4,
    });
    this.pc = pc;

    this.updateDiagnostics({
      peerConnectionState: pc.connectionState,
      iceConnectionState: pc.iceConnectionState,
      iceGatheringState: pc.iceGatheringState,
      dataChannelState: 'connecting',
      connectionTypeLabel: 'Unknown',
      relayProtocol: null,
      selectedPairSummary: null,
      roundTripTimeMs: null,
      packetLossPercent: null,
      availableOutgoingBitrateBps: null,
      networkQuality: 'unknown',
      iceTransportPolicy: effectivePolicy,
      turnFallbackSuggested: false,
      relayAllocationFailed: false,
      turnCredentialExpiresAt: activeIceConfig.expiresAt ?? null,
      relayBytesTransferred: 0,
      remoteDeviceId: params.remoteDeviceId,
      remoteDeviceName: params.remoteDeviceName,
      e2eeStatus: this.peerVerification.status,
      dtlsVerified: false,
      e2eeSessionKeyId: this.peerVerification.sessionKeyId,
      lastError: null,
    });

    this.scheduleTurnCredentialRefresh(activeIceConfig.expiresAt ?? null);
    this.startConnectTimeout();
    this.startInactivityMonitor();

    pc.onicecandidate = (event) => {
      if (event.candidate && this.roomId && this.remoteDeviceId) {
        void signalingClient.sendWebRTCSignal({
          targetDeviceId: this.remoteDeviceId,
          roomId: this.roomId,
          signalType: 'ice-candidate',
          payload: event.candidate.toJSON(),
        });
      }
    };

    pc.onicecandidateerror = (event: RTCPeerConnectionIceErrorEvent) => {
      // Error codes 701 / 401 / 403 / 500 often indicate TURN relay allocation or auth failures
      if (
        event.url &&
        /^turns?:/i.test(event.url) &&
        (event.errorCode === 701 ||
          event.errorCode === 401 ||
          event.errorCode === 403 ||
          event.errorCode >= 500)
      ) {
        const failureReason = `TURN relay error (${event.errorCode}) on ${event.url}: ${event.errorText || 'Allocation failed'}`;
        this.updateDiagnostics({
          relayAllocationFailed: true,
          lastError: failureReason,
        });
        if (this.roomId) {
          signalingClient.reportTurnUsage({
            roomId: this.roomId,
            failedAllocation: true,
            failureReason,
          });
        }
      }
    };

    pc.onicegatheringstatechange = () => {
      this.updateDiagnostics({ iceGatheringState: pc.iceGatheringState });
    };

    pc.oniceconnectionstatechange = () => {
      const state = pc.iceConnectionState;
      this.updateDiagnostics({ iceConnectionState: state });

      if (state === 'connected' || state === 'completed') {
        this.clearConnectTimeout();
        this.iceRestartAttempted = false;
        void this.inspectCandidatePairStats();
      } else if (state === 'disconnected') {
        void this.pauseInFlightForNetworkRecovery(
          'Peer connection interrupted. Preserving checkpoint and attempting ICE recovery...'
        );
        if (this.isHost && !this.iceRestartAttempted) {
          this.iceRestartAttempted = true;
          void this.restartIce();
        }
      } else if (state === 'failed') {
        this.clearConnectTimeout();
        const turnActive = Boolean(this.iceConfig?.turnConfigured);
        const reason = turnActive
          ? 'WebRTC ICE negotiation failed even with STUN/TURN candidates. Restrictive corporate firewalls may block UDP/TCP/TLS relay ports.'
          : 'Direct WebRTC ICE negotiation failed. A symmetric NAT or strict firewall requires a configured TURN relay server.';
        this.updateDiagnostics({
          lastError: reason,
          turnFallbackSuggested: !turnActive,
        });
        this.failInFlightTransfers(reason);
        this.callbacks.onNotify('Connection failed', reason, 'error');
      }
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      this.updateDiagnostics({ peerConnectionState: state });

      if (state === 'connected') {
        this.clearConnectTimeout();
        void this.inspectCandidatePairStats();
      } else if (state === 'failed' || state === 'closed') {
        this.clearConnectTimeout();
        if (state === 'failed') {
          const reason =
            'Peer-to-peer connection lost and could not recover automatically.';
          this.updateDiagnostics({ lastError: reason });
          this.failInFlightTransfers(reason);
        }
      }
    };

    if (params.isHost) {
      const channel = pc.createDataChannel('bf-transfer', {
        ordered: true,
      });
      this.attachDataChannel(channel);

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      await signalingClient.sendWebRTCSignal({
        targetDeviceId: params.remoteDeviceId,
        roomId: params.roomId,
        signalType: 'offer',
        payload: pc.localDescription?.toJSON() ?? offer,
      });
    } else {
      pc.ondatachannel = (event) => {
        this.attachDataChannel(event.channel);
      };
    }
  }

  async handleIncomingSignal(signal: WebRTCSignalMessage): Promise<void> {
    this.touchActivity();
    if (signal.signalType === 'bye') {
      this.failInFlightTransfers('Remote peer closed the WebRTC connection.');
      this.closeConnection(false, false);
      this.callbacks.onNotify(
        'Peer disconnected',
        'The remote device closed the direct WebRTC channel.',
        'info'
      );
      return;
    }

    if (signal.signalType === 'e2ee-hello') {
      await this.handleRemoteE2EEHello(signal.fromDeviceId, signal.roomId, signal.payload);
      return;
    }

    if (signal.signalType === 'e2ee-confirm') {
      this.handleRemoteE2EEConfirm(signal.fromDeviceId, signal.roomId, signal.payload);
      return;
    }

    if (!this.pc || this.roomId !== signal.roomId) {
      return;
    }

    try {
      if (signal.signalType === 'offer' || signal.signalType === 'ice-restart') {
        const desc = new RTCSessionDescription(
          signal.payload as RTCSessionDescriptionInit
        );
        await this.pc.setRemoteDescription(desc);
        await this.flushPendingCandidates();

        const answer = await this.pc.createAnswer();
        await this.pc.setLocalDescription(answer);

        if (this.roomId && this.remoteDeviceId) {
          await signalingClient.sendWebRTCSignal({
            targetDeviceId: this.remoteDeviceId,
            roomId: this.roomId,
            signalType: 'answer',
            payload: this.pc.localDescription?.toJSON() ?? answer,
          });
        }
      } else if (signal.signalType === 'answer') {
        const desc = new RTCSessionDescription(
          signal.payload as RTCSessionDescriptionInit
        );
        await this.pc.setRemoteDescription(desc);
        await this.flushPendingCandidates();
      } else if (signal.signalType === 'ice-candidate') {
        const candidate = signal.payload as RTCIceCandidateInit;
        if (this.pc.remoteDescription) {
          await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
        } else {
          this.pendingIceCandidates.push(candidate);
        }
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to process WebRTC signaling message.';
      this.updateDiagnostics({ lastError: msg });
    }
  }

  async restartIce(): Promise<void> {
    if (!this.pc || !this.roomId || !this.remoteDeviceId) return;
    try {
      this.updateDiagnostics({ lastError: null });
      this.startConnectTimeout();
      const offer = await this.pc.createOffer({ iceRestart: true });
      await this.pc.setLocalDescription(offer);
      await signalingClient.sendWebRTCSignal({
        targetDeviceId: this.remoteDeviceId,
        roomId: this.roomId,
        signalType: 'ice-restart',
        payload: this.pc.localDescription?.toJSON() ?? offer,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ICE restart failed.';
      this.updateDiagnostics({ lastError: msg });
    }
  }

  enqueueFiles(params: {
    files: QueuedFile[];
    emptyFolders?: string[];
    roomId: string;
    senderName: string;
    receiverName: string;
    startImmediately?: boolean;
  }): TransferItem[] {
    const created: TransferItem[] = [];

    if (params.emptyFolders && params.emptyFolders.length > 0) {
      const sanitized = params.emptyFolders
        .map((f) => sanitizeRelativePath(f))
        .filter(Boolean);
      this.pendingEmptyFolders = Array.from(
        new Set([...this.pendingEmptyFolders, ...sanitized])
      );
      if (
        this.isDataChannelOpen() &&
        this.isE2EEReadyForTransfer() &&
        this.pendingEmptyFolders.length > 0
      ) {
        void this.sendControlMessage({
          kind: 'folder-empty',
          emptyFolders: this.pendingEmptyFolders.splice(0),
        });
      }
    }

    const activeDedupeKeys = new Set<string>();
    if (this.activeOutgoing?.queuedFile.dedupeKey) {
      activeDedupeKeys.add(this.activeOutgoing.queuedFile.dedupeKey);
    }
    for (const q of this.outgoingQueue) {
      if (q.queuedFile.dedupeKey) activeDedupeKeys.add(q.queuedFile.dedupeKey);
    }

    for (const qFile of params.files) {
      if (qFile.dedupeKey && activeDedupeKeys.has(qFile.dedupeKey)) {
        continue;
      }
      if (qFile.dedupeKey) {
        activeDedupeKeys.add(qFile.dedupeKey);
      }

      const transferSeq = this.nextTransferSeq++;
      const transferId = `tx-${Date.now()}-${transferSeq}-${Math.random()
        .toString(36)
        .slice(2, 6)}`;
      const transferKey = this.buildTransferKey(qFile, params.roomId);

      const entry: OutgoingQueueEntry = {
        transferId,
        transferKey,
        transferSeq,
        transferSalt4: generateRandomBytes(4),
        queuedFile: qFile,
        roomId: params.roomId,
        senderName: params.senderName,
        receiverName: params.receiverName,
        cancelled: false,
        paused: false,
        pausedByNetwork: false,
        pauseWaiters: [],
        chunkIndex: 0,
        bytesSent: 0,
        startedAt: Date.now(),
        hasher: new IncrementalSha256(),
      };

      this.retryableOutgoingMap.set(transferId, {
        queuedFile: qFile,
        roomId: params.roomId,
        senderName: params.senderName,
        receiverName: params.receiverName,
      });

      this.outgoingQueue.push(entry);

      const initialStatus = this.queuePaused
        ? 'paused'
        : this.isDataChannelOpen()
          ? 'connected'
          : this.pc
            ? 'connecting'
            : 'waiting';

      const item: TransferItem = {
        id: transferId,
        transferSeq,
        transferKey,
        fileName: qFile.name,
        relativePath: qFile.relativePath,
        folderName: qFile.folderName,
        previewUrl: qFile.previewUrl,
        fileSize: qFile.size,
        fileType: qFile.type,
        category: qFile.category,
        direction: 'outgoing',
        senderName: params.senderName,
        receiverName: params.receiverName,
        bytesSent: 0,
        bytesReceived: 0,
        progressPercent: 0,
        currentSpeedBps: 0,
        averageSpeedBps: 0,
        etaSeconds: null,
        status: initialStatus,
        paused: this.queuePaused,
        totalChunks:
          qFile.size === 0 ? 0 : Math.ceil(qFile.size / this.chunkSizeBytes),
        verifiedChunks: 0,
        chunkSize: this.chunkSizeBytes,
        roomCode: params.roomId,
        createdAt: Date.now(),
      };

      created.push(item);
      this.callbacks.onTransferUpsert(item);
    }

    this.emitQueueState();

    if (params.startImmediately !== false && !this.queuePaused) {
      if (this.isDataChannelOpen() && this.isE2EEReadyForTransfer()) {
        void this.processOutgoingQueue();
      } else if (
        this.isDataChannelOpen() &&
        this.securitySettings.requirePeerVerification &&
        this.peerVerification.peerTrust !== 'trusted'
      ) {
        this.callbacks.onNotify(
          'Peer verification required',
          'Compare the Safety Number and click "Verify & Trust Peer" before encrypted transfer begins.',
          'warning'
        );
      }
    }

    return created;
  }

  moveQueuedItem(transferId: string, direction: 'up' | 'down'): boolean {
    const idx = this.outgoingQueue.findIndex((e) => e.transferId === transferId);
    if (idx === -1) return false;
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= this.outgoingQueue.length) return false;

    const copy = [...this.outgoingQueue];
    const [item] = copy.splice(idx, 1);
    copy.splice(swapIdx, 0, item);
    this.outgoingQueue = copy;
    this.emitQueueState();
    return true;
  }

  startQueue(): void {
    this.queuePaused = false;
    if (this.activeOutgoing?.paused) {
      this.resumeTransfer(this.activeOutgoing.transferId);
    }
    this.emitQueueState();
    if (this.isDataChannelOpen()) {
      void this.reconcileSuspendedTransfers();
      void this.processOutgoingQueue();
    }
  }

  pauseQueue(): void {
    this.queuePaused = true;
    if (this.activeOutgoing && !this.activeOutgoing.cancelled) {
      this.pauseTransfer(this.activeOutgoing.transferId);
    }
    this.emitQueueState();
  }

  resumeQueue(): void {
    this.startQueue();
  }

  retryTransfer(transferId: string): TransferItem | null {
    const retained = this.retryableOutgoingMap.get(transferId);
    if (!retained) return null;

    const currentRoom = this.roomId || retained.roomId;
    const currentReceiver = this.remoteDeviceName || retained.receiverName;

    const created = this.enqueueFiles({
      files: [retained.queuedFile],
      roomId: currentRoom,
      senderName: retained.senderName,
      receiverName: currentReceiver,
      startImmediately: !this.queuePaused,
    });
    return created[0] ?? null;
  }

  pauseTransfer(transferId: string): boolean {
    const target =
      this.activeOutgoing?.transferId === transferId
        ? this.activeOutgoing
        : this.outgoingQueue.find((e) => e.transferId === transferId);
    if (!target || target.cancelled) return false;
    target.paused = true;
    target.pausedByNetwork = false;
    this.sendControlMessage({
      kind: 'file-pause',
      transferId: target.transferId,
      transferSeq: target.transferSeq,
      pausedByNetwork: false,
    });
    return true;
  }

  resumeTransfer(transferId: string): boolean {
    const target =
      this.activeOutgoing?.transferId === transferId
        ? this.activeOutgoing
        : this.outgoingQueue.find((e) => e.transferId === transferId);
    if (!target || target.cancelled) return false;

    if (!this.isDataChannelOpen()) {
      this.callbacks.onNotify(
        'Waiting for connection',
        'DataChannel is not open yet. Transfer will reconcile when peer reconnects.',
        'warning'
      );
      return false;
    }

    target.paused = false;
    target.pausedByNetwork = false;
    this.sendControlMessage({
      kind: 'file-resume',
      transferId: target.transferId,
      transferSeq: target.transferSeq,
    });
    while (target.pauseWaiters.length > 0) {
      const resolve = target.pauseWaiters.shift();
      resolve?.();
    }
    return true;
  }

  cancelTransfer(transferId: string): boolean {
    if (this.activeOutgoing?.transferId === transferId) {
      this.activeOutgoing.cancelled = true;
      this.activeOutgoing.paused = false;
      while (this.activeOutgoing.pauseWaiters.length > 0) {
        this.activeOutgoing.pauseWaiters.shift()?.();
      }
      if (this.activeOutgoing.resumeAckWaiter) {
        this.activeOutgoing.resumeAckWaiter({
          accepted: false,
          nextChunkIndex: 0,
          verifiedBytes: 0,
          reason: 'Cancelled by sender',
        });
      }
      this.sendControlMessage({
        kind: 'file-cancel',
        transferId,
        transferSeq: this.activeOutgoing.transferSeq,
        reason: 'Cancelled by sender',
      });
      return true;
    }

    const suspendedIdx = this.suspendedOutgoingForReconnect.findIndex(
      (e) => e.transferId === transferId
    );
    if (suspendedIdx !== -1) {
      const [removed] = this.suspendedOutgoingForReconnect.splice(suspendedIdx, 1);
      removed.cancelled = true;
      this.emitCancelledOutgoing(removed);
      return true;
    }

    const idx = this.outgoingQueue.findIndex((e) => e.transferId === transferId);
    if (idx !== -1) {
      const [removed] = this.outgoingQueue.splice(idx, 1);
      removed.cancelled = true;
      this.emitCancelledOutgoing(removed);
      this.emitQueueState();
      return true;
    }

    for (const [seq, tracked] of this.incomingTransferMeta.entries()) {
      if (tracked.item.id === transferId) {
        const assembler = this.incomingAssemblers.get(seq);
        assembler?.release(true);
        this.incomingAssemblers.delete(seq);
        this.incomingTransferMeta.delete(seq);
        this.sendControlMessage({
          kind: 'file-cancel',
          transferId,
          transferSeq: seq,
          reason: 'Cancelled by receiver',
        });
        const cancelledItem: TransferItem = {
          ...tracked.item,
          status: 'cancelled',
          currentSpeedBps: 0,
          etaSeconds: null,
          resumable: false,
        };
        this.callbacks.onTransferUpsert(cancelledItem);
        this.recordHistoryFromItem(cancelledItem);
        return true;
      }
    }

    for (const [key, suspended] of this.suspendedIncomingByKey.entries()) {
      if (suspended.item.id === transferId) {
        suspended.assembler.release(true);
        this.suspendedIncomingByKey.delete(key);
        const cancelledItem: TransferItem = {
          ...suspended.item,
          status: 'cancelled',
          currentSpeedBps: 0,
          etaSeconds: null,
          resumable: false,
        };
        this.callbacks.onTransferUpsert(cancelledItem);
        this.recordHistoryFromItem(cancelledItem);
        return true;
      }
    }

    return false;
  }

  cancelAllTransfers(): void {
    const pendingIds = this.outgoingQueue.map((e) => e.transferId);
    for (const id of pendingIds) {
      this.cancelTransfer(id);
    }
    const suspendedIds = this.suspendedOutgoingForReconnect.map((e) => e.transferId);
    for (const id of suspendedIds) {
      this.cancelTransfer(id);
    }
    if (this.activeOutgoing) {
      this.cancelTransfer(this.activeOutgoing.transferId);
    }
    for (const tracked of Array.from(this.incomingTransferMeta.values())) {
      this.cancelTransfer(tracked.item.id);
    }
    for (const suspended of Array.from(this.suspendedIncomingByKey.values())) {
      this.cancelTransfer(suspended.item.id);
    }
  }

  closeConnection(notifyPeer = true, preserveResumableState = false): void {
    this.clearConnectTimeout();
    this.stopStatsPolling();
    this.clearTurnCredentialRefresh();
    this.stopInactivityMonitor();

    if (
      this.diagnostics.routeType === 'relay' &&
      this.roomId
    ) {
      signalingClient.reportTurnUsage({
        roomId: this.roomId,
        relayBytesDelta: 0,
        active: false,
      });
    }

    if (notifyPeer && this.roomId && this.remoteDeviceId) {
      void signalingClient.sendWebRTCSignal({
        targetDeviceId: this.remoteDeviceId,
        roomId: this.roomId,
        signalType: 'bye',
        payload: { reason: 'Connection closed' },
      });
    }

    if (!preserveResumableState) {
      this.cancelAllTransfers();
      for (const assembler of this.incomingAssemblers.values()) {
        assembler.release(false);
      }
      this.incomingAssemblers.clear();
      this.incomingTransferMeta.clear();
      this.suspendedIncomingByKey.clear();
      this.suspendedOutgoingForReconnect = [];
      this.replayChunkTracker.clearAll();
    }

    // Zeroize active session keys when closing or tearing down connection
    this.destroyCurrentE2EESession();

    if (this.dc) {
      this.dc.onopen = null;
      this.dc.onclose = null;
      this.dc.onerror = null;
      this.dc.onmessage = null;
      try {
        this.dc.close();
      } catch {
        // Ignore already closed channel
      }
      this.dc = null;
    }

    if (this.pc) {
      this.pc.onicecandidate = null;
      this.pc.onicecandidateerror = null;
      this.pc.oniceconnectionstatechange = null;
      this.pc.onconnectionstatechange = null;
      this.pc.onicegatheringstatechange = null;
      this.pc.ondatachannel = null;
      try {
        this.pc.close();
      } catch {
        // Ignore already closed peer connection
      }
      this.pc = null;
    }

    this.pendingIceCandidates = [];
    if (!preserveResumableState) {
      this.roomId = null;
    }
    this.remoteDeviceId = null;
    this.remoteDeviceName = null;
    this.lastReportedRelayBytes = 0;

    this.updateDiagnostics({
      peerConnectionState: 'idle',
      iceConnectionState: 'idle',
      iceGatheringState: 'idle',
      dataChannelState: 'idle',
      routeType: 'unknown',
      connectionTypeLabel: 'Idle',
      isDirectConnection: false,
      relayProtocol: null,
      selectedPairSummary: null,
      roundTripTimeMs: null,
      packetLossPercent: null,
      availableOutgoingBitrateBps: null,
      networkQuality: 'unknown',
      turnFallbackSuggested: false,
      relayAllocationFailed: false,
      relayBytesTransferred: 0,
      remoteDeviceId: null,
      remoteDeviceName: null,
      bufferedAmountBytes: 0,
      e2eeStatus: 'idle',
      dtlsVerified: false,
      e2eeSessionKeyId: null,
    });
  }

  private attachDataChannel(channel: RTCDataChannel): void {
    this.dc = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = BUFFERED_AMOUNT_LOW_THRESHOLD;

    this.updateDiagnostics({
      dataChannelState: channel.readyState,
      bufferedAmountBytes: channel.bufferedAmount,
    });

    channel.onopen = () => {
      this.clearConnectTimeout();
      this.touchActivity();
      this.updateDiagnostics({
        dataChannelState: 'open',
        lastError: null,
        bufferedAmountBytes: channel.bufferedAmount,
      });
      void this.inspectCandidatePairStats().then(() => {
        const routeNote =
          this.diagnostics.connectionTypeLabel === 'TURN Relay'
            ? `DTLS TURN Relay (${this.diagnostics.relayProtocol?.toUpperCase() ?? 'RELAY'}) connected with ${this.remoteDeviceName ?? 'peer'}.`
            : `DTLS peer channel ready with ${this.remoteDeviceName ?? 'peer'}.`;
        this.callbacks.onNotify(
          this.diagnostics.connectionTypeLabel === 'TURN Relay'
            ? 'TURN Relay channel open'
            : 'WebRTC DataChannel open',
          routeNote,
          'success'
        );
      });
      if (!this.isTabHidden) {
        this.startStatsPolling();
      }

      // Send key confirmation over the live DataChannel if session keys are derived
      if (this.e2eeSession && !this.e2eeSession.destroyed) {
        try {
          channel.send(
            JSON.stringify({
              kind: 'e2ee-confirm',
              sessionKeyId: this.e2eeSession.sessionKeyId,
              confirmChallengeHex: this.e2eeSession.confirmChallengeHex,
            })
          );
        } catch {
          // Will rely on signaling e2ee-confirm
        }
      }

      if (this.pendingEmptyFolders.length > 0 && this.isE2EEReadyForTransfer()) {
        void this.sendControlMessage({
          kind: 'folder-empty',
          emptyFolders: this.pendingEmptyFolders.splice(0),
        });
      }

      void this.onChannelReopened();
    };

    channel.onclose = () => {
      this.stopStatsPolling();
      this.updateDiagnostics({
        dataChannelState: 'closed',
        bufferedAmountBytes: 0,
      });
      void this.pauseInFlightForNetworkRecovery(
        'WebRTC DataChannel closed unexpectedly. Checkpoint saved; awaiting peer reconnection.'
      );
    };

    channel.onerror = () => {
      const msg = 'WebRTC DataChannel encountered a transport error.';
      this.updateDiagnostics({ lastError: msg });
      void this.pauseInFlightForNetworkRecovery(msg);
    };

    channel.onmessage = (event) => {
      this.touchActivity();
      if (typeof event.data === 'string') {
        void this.handleControlMessage(event.data);
      } else if (event.data instanceof ArrayBuffer) {
        void this.handleBinaryFrame(event.data);
      } else if (event.data instanceof Blob) {
        void event.data.arrayBuffer().then((buf) => this.handleBinaryFrame(buf));
      }
    };
  }

  private async onChannelReopened(): Promise<void> {
    if (!this.isE2EEReadyForTransfer()) {
      return;
    }
    await this.reconcileSuspendedTransfers();
    if (!this.queuePaused) {
      void this.processOutgoingQueue();
    }
  }

  private async reconcileSuspendedTransfers(): Promise<void> {
    if (this.suspendedOutgoingForReconnect.length === 0 || !this.isDataChannelOpen()) {
      return;
    }

    const toResume = [...this.suspendedOutgoingForReconnect];
    this.suspendedOutgoingForReconnect = [];

    for (const entry of toResume) {
      if (entry.cancelled) continue;
      const totalChunks =
        entry.queuedFile.size === 0
          ? 0
          : Math.ceil(entry.queuedFile.size / this.chunkSizeBytes);

      const ack = await this.probeRemoteCheckpoint(entry, totalChunks);
      if (entry.cancelled) continue;

      if (!ack.accepted) {
        const failedItem: TransferItem = {
          id: entry.transferId,
          transferSeq: entry.transferSeq,
          transferKey: entry.transferKey,
          fileName: entry.queuedFile.name,
          relativePath: entry.queuedFile.relativePath,
          folderName: entry.queuedFile.folderName,
          previewUrl: entry.queuedFile.previewUrl,
          fileSize: entry.queuedFile.size,
          fileType: entry.queuedFile.type,
          category: entry.queuedFile.category,
          direction: 'outgoing',
          senderName: entry.senderName,
          receiverName: this.remoteDeviceName ?? entry.receiverName,
          bytesSent: entry.bytesSent,
          bytesReceived: 0,
          progressPercent:
            entry.queuedFile.size > 0
              ? Math.round((entry.bytesSent / entry.queuedFile.size) * 100)
              : 0,
          currentSpeedBps: 0,
          averageSpeedBps: 0,
          etaSeconds: null,
          status: 'failed',
          paused: false,
          resumable: false,
          canRetry: true,
          roomCode: entry.roomId,
          errorMessage:
            ack.reason ||
            'Remote device does not hold a compatible checkpoint. Click Retry to restart cleanly.',
          createdAt: entry.queuedFile.addedAt,
        };
        this.callbacks.onTransferUpsert(failedItem);
        this.recordHistoryFromItem(failedItem);
        continue;
      }

      // Align sender state to receiver's verified contiguous chunk offset
      if (ack.nextChunkIndex !== entry.chunkIndex) {
        await this.realignSenderHashToChunk(entry, ack.nextChunkIndex);
      }

      entry.paused = false;
      entry.pausedByNetwork = false;
      this.outgoingQueue.unshift(entry);
      this.emitQueueState();
    }
  }

  private async realignSenderHashToChunk(
    entry: OutgoingQueueEntry,
    targetChunkIndex: number
  ): Promise<void> {
    const chunkSize = this.chunkSizeBytes;
    const targetBytes = Math.min(
      entry.queuedFile.size,
      targetChunkIndex * chunkSize
    );
    const hasher = new IncrementalSha256();
    let offset = 0;
    while (offset < targetBytes) {
      const nextEnd = Math.min(offset + chunkSize, targetBytes);
      const buf = await entry.queuedFile.file.slice(offset, nextEnd).arrayBuffer();
      hasher.update(new Uint8Array(buf));
      offset = nextEnd;
    }
    entry.hasher = hasher;
    entry.chunkIndex = targetChunkIndex;
    entry.bytesSent = targetBytes;
  }

  private probeRemoteCheckpoint(
    entry: OutgoingQueueEntry,
    totalChunks: number
  ): Promise<{
    accepted: boolean;
    nextChunkIndex: number;
    verifiedBytes: number;
    reason?: string;
  }> {
    return new Promise((resolve) => {
      let settled = false;
      const timeoutId = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        entry.resumeAckWaiter = undefined;
        resolve({
          accepted: false,
          nextChunkIndex: 0,
          verifiedBytes: 0,
          reason: 'Timed out waiting for receiver checkpoint confirmation.',
        });
      }, 6000);

      entry.resumeAckWaiter = (ack) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeoutId);
        entry.resumeAckWaiter = undefined;
        resolve(ack);
      };

      void this.sendControlMessage({
        kind: 'resume-probe',
        transferId: entry.transferId,
        transferKey: entry.transferKey,
        transferSeq: entry.transferSeq,
        fileName: entry.queuedFile.name,
        relativePath: entry.queuedFile.relativePath,
        fileSize: entry.queuedFile.size,
        mimeType: entry.queuedFile.type || 'application/octet-stream',
        chunkSize: this.chunkSizeBytes,
        totalChunks,
      }).then((sent) => {
        if (!sent && !settled) {
          settled = true;
          window.clearTimeout(timeoutId);
          entry.resumeAckWaiter = undefined;
          resolve({
            accepted: false,
            nextChunkIndex: 0,
            verifiedBytes: 0,
            reason: 'E2EE DataChannel closed or unverified while probing resume checkpoint.',
          });
        }
      });
    });
  }

  private async processOutgoingQueue(): Promise<void> {
    if (this.isSendingLoopRunning) return;
    this.isSendingLoopRunning = true;

    try {
      while (
        this.outgoingQueue.length > 0 &&
        this.isDataChannelOpen() &&
        this.isE2EEReadyForTransfer() &&
        !this.queuePaused
      ) {
        const entry = this.outgoingQueue.shift()!;
        this.emitQueueState();
        if (entry.cancelled) continue;
        this.activeOutgoing = entry;
        await this.sendSingleFile(entry);
        this.activeOutgoing = null;
      }
    } finally {
      this.isSendingLoopRunning = false;
      this.emitQueueState();
    }
  }

  private async sendSingleFile(entry: OutgoingQueueEntry): Promise<void> {
    const file = entry.queuedFile.file;
    const chunkSize = this.chunkSizeBytes;
    const totalChunks = file.size === 0 ? 0 : Math.ceil(file.size / chunkSize);
    const isResuming = entry.chunkIndex > 0;
    if (!isResuming) {
      entry.startedAt = Date.now();
    }

    const baseItem: TransferItem = {
      id: entry.transferId,
      transferSeq: entry.transferSeq,
      transferKey: entry.transferKey,
      fileName: entry.queuedFile.name,
      relativePath: entry.queuedFile.relativePath,
      folderName: entry.queuedFile.folderName,
      previewUrl: entry.queuedFile.previewUrl,
      fileSize: file.size,
      fileType: entry.queuedFile.type,
      category: entry.queuedFile.category,
      direction: 'outgoing',
      senderName: entry.senderName,
      receiverName: this.remoteDeviceName ?? entry.receiverName,
      bytesSent: entry.bytesSent,
      bytesReceived: 0,
      progressPercent:
        file.size > 0 ? Math.round((entry.bytesSent / file.size) * 100) : 0,
      currentSpeedBps: 0,
      averageSpeedBps: 0,
      etaSeconds: null,
      status: 'transferring',
      paused: entry.paused,
      totalChunks,
      verifiedChunks: entry.chunkIndex,
      chunkSize,
      roomCode: entry.roomId,
      createdAt: entry.queuedFile.addedAt,
      startedAt: entry.startedAt,
    };

    if (!this.isE2EEReadyForTransfer() || !this.e2eeSession || !this.localDeviceId || !this.remoteDeviceId) {
      const reason =
        this.peerVerification.identityChangedWarning
          ? 'Transfer blocked: peer identity key changed. Verify peer fingerprint before sending.'
          : 'Transfer blocked: End-to-End Encryption session is not active or peer is unverified.';
      this.callbacks.onTransferUpsert({
        ...baseItem,
        status: 'failed',
        canRetry: true,
        errorMessage: reason,
      });
      return;
    }

    const peerVerified = this.peerVerification.peerTrust === 'trusted';
    baseItem.e2eeEncrypted = true;
    baseItem.peerVerified = peerVerified;
    this.callbacks.onTransferUpsert(baseItem);

    if (!isResuming) {
      const sentOk = await this.sendControlMessage({
        kind: 'file-meta',
        transferId: entry.transferId,
        transferKey: entry.transferKey,
        transferSeq: entry.transferSeq,
        fileName: entry.queuedFile.name,
        relativePath: entry.queuedFile.relativePath,
        fileSize: file.size,
        mimeType: entry.queuedFile.type || 'application/octet-stream',
        chunkSize,
        totalChunks,
      });

      if (!sentOk) {
        this.suspendEntryForReconnect(entry, baseItem);
        return;
      }
    }

    let windowStartMs = Date.now();
    let windowBytes = 0;
    let pacingWindowStartMs = Date.now();
    let pacingWindowBytes = 0;
    let lastSpeedBps = 0;
    let lastUiUpdateMs = 0;

    try {
      while (entry.bytesSent < file.size) {
        if (entry.cancelled) {
          this.emitCancelledOutgoing(entry);
          return;
        }

        if (entry.pausedByNetwork) {
          return;
        }

        if (entry.paused) {
          this.callbacks.onTransferUpsert({
            ...baseItem,
            bytesSent: entry.bytesSent,
            verifiedChunks: entry.chunkIndex,
            progressPercent:
              file.size > 0
                ? Math.round((entry.bytesSent / file.size) * 100)
                : 0,
            currentSpeedBps: 0,
            etaSeconds: null,
            status: 'paused',
            paused: true,
            resumable: true,
          });
          await new Promise<void>((resolve) => {
            entry.pauseWaiters.push(resolve);
          });
          windowStartMs = Date.now();
          windowBytes = 0;
          pacingWindowStartMs = Date.now();
          pacingWindowBytes = 0;
          continue;
        }

        if (!this.dc || this.dc.readyState !== 'open' || !this.isE2EEReadyForTransfer() || !this.e2eeSession) {
          this.suspendEntryForReconnect(entry, baseItem);
          return;
        }

        if (this.dc.bufferedAmount >= BUFFERED_AMOUNT_HIGH_WATER) {
          await this.waitForBufferedAmountLow(entry);
          continue;
        }

        // Controlled transmission speed pacing when user configures a speed cap
        if (this.speedLimitBps && this.speedLimitBps > 0 && pacingWindowBytes > 0) {
          const expectedElapsedMs =
            (pacingWindowBytes / this.speedLimitBps) * 1000;
          const actualElapsedMs = Date.now() - pacingWindowStartMs;
          if (expectedElapsedMs > actualElapsedMs) {
            const delayMs = Math.min(250, expectedElapsedMs - actualElapsedMs);
            await new Promise<void>((r) => window.setTimeout(r, delayMs));
            continue;
          }
          if (actualElapsedMs > 1000) {
            pacingWindowStartMs = Date.now();
            pacingWindowBytes = 0;
          }
        }

        const nextEnd = Math.min(entry.bytesSent + chunkSize, file.size);
        const sliceBuffer = await file
          .slice(entry.bytesSent, nextEnd)
          .arrayBuffer();
        const payload = new Uint8Array(sliceBuffer);
        entry.hasher.update(payload);

        // Encrypt plaintext chunk with AES-256-GCM before sending over WebRTC/TURN
        const { iv, ciphertext } = await encryptAesGcmChunk({
          session: this.e2eeSession,
          transferSalt4: entry.transferSalt4,
          transferSeq: entry.transferSeq,
          chunkIndex: entry.chunkIndex,
          plaintext: payload,
          senderDeviceId: this.localDeviceId,
          receiverDeviceId: this.remoteDeviceId,
        });

        const frame = encodeEncryptedBinaryChunkFrame(
          entry.transferSeq,
          entry.chunkIndex,
          iv,
          ciphertext
        );
        if (!this.dc || this.dc.readyState !== 'open') {
          this.suspendEntryForReconnect(entry, baseItem);
          return;
        }
        this.dc.send(frame);
        this.touchActivity();

        entry.bytesSent = nextEnd;
        entry.chunkIndex += 1;
        windowBytes += payload.byteLength;
        pacingWindowBytes += payload.byteLength;

        const now = Date.now();
        const windowElapsedMs = now - windowStartMs;
        if (windowElapsedMs >= 500) {
          lastSpeedBps = (windowBytes * 1000) / windowElapsedMs;
          windowStartMs = now;
          windowBytes = 0;
        }

        if (now - lastUiUpdateMs >= 120 || entry.bytesSent === file.size) {
          lastUiUpdateMs = now;
          const totalElapsedSec = Math.max(0.05, (now - entry.startedAt) / 1000);
          const avgSpeedBps = entry.bytesSent / totalElapsedSec;
          const effectiveSpeed = lastSpeedBps > 0 ? lastSpeedBps : avgSpeedBps;
          const remainingBytes = Math.max(0, file.size - entry.bytesSent);
          const etaSeconds =
            effectiveSpeed > 0 ? remainingBytes / effectiveSpeed : null;

          this.updateDiagnostics({
            bufferedAmountBytes: this.dc.bufferedAmount,
          });

          this.callbacks.onTransferUpsert({
            ...baseItem,
            bytesSent: entry.bytesSent,
            verifiedChunks: entry.chunkIndex,
            progressPercent:
              file.size > 0
                ? Math.min(100, Math.round((entry.bytesSent / file.size) * 100))
                : 100,
            currentSpeedBps: effectiveSpeed,
            averageSpeedBps: avgSpeedBps,
            etaSeconds,
            status: 'transferring',
            paused: entry.paused,
          });
        }
      }

      const sha256 = entry.hasher.digestHex();
      const completeSent = await this.sendControlMessage({
        kind: 'file-complete',
        transferId: entry.transferId,
        transferSeq: entry.transferSeq,
        sha256,
        totalBytes: file.size,
        totalChunks,
      });

      if (!completeSent) {
        this.suspendEntryForReconnect(entry, baseItem);
        return;
      }

      const totalElapsedSec = Math.max(0.05, (Date.now() - entry.startedAt) / 1000);
      const avgSpeedBps = file.size / totalElapsedSec;

      const completedItem: TransferItem = {
        ...baseItem,
        bytesSent: file.size,
        verifiedChunks: totalChunks,
        progressPercent: 100,
        currentSpeedBps: 0,
        averageSpeedBps: avgSpeedBps,
        etaSeconds: 0,
        status: 'completed',
        paused: false,
        resumable: false,
        canRetry: false,
        sha256,
        integrityVerified: true,
        e2eeEncrypted: true,
        peerVerified: this.peerVerification.peerTrust === 'trusted',
        completedAt: Date.now(),
      };
      this.callbacks.onTransferUpsert(completedItem);
      this.recordHistoryFromItem(completedItem);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'File transfer failed unexpectedly.';
      const failedItem: TransferItem = {
        ...baseItem,
        bytesSent: entry.bytesSent,
        verifiedChunks: entry.chunkIndex,
        progressPercent:
          file.size > 0
            ? Math.round((entry.bytesSent / file.size) * 100)
            : 0,
        currentSpeedBps: 0,
        etaSeconds: null,
        status: 'failed',
        paused: false,
        canRetry: true,
        errorMessage: msg,
      };
      this.callbacks.onTransferUpsert(failedItem);
      this.recordHistoryFromItem(failedItem);
    }
  }

  private suspendEntryForReconnect(
    entry: OutgoingQueueEntry,
    baseItem: TransferItem
  ): void {
    entry.pausedByNetwork = true;
    entry.paused = true;
    if (
      !this.suspendedOutgoingForReconnect.some(
        (e) => e.transferId === entry.transferId
      )
    ) {
      this.suspendedOutgoingForReconnect.push(entry);
    }
    this.callbacks.onTransferUpsert({
      ...baseItem,
      bytesSent: entry.bytesSent,
      verifiedChunks: entry.chunkIndex,
      progressPercent:
        entry.queuedFile.size > 0
          ? Math.round((entry.bytesSent / entry.queuedFile.size) * 100)
          : 0,
      currentSpeedBps: 0,
      etaSeconds: null,
      status: 'paused',
      paused: true,
      pausedByNetwork: true,
      resumable: true,
      canRetry: true,
    });
  }

  private async pauseInFlightForNetworkRecovery(reason: string): Promise<void> {
    if (this.activeOutgoing && !this.activeOutgoing.cancelled) {
      const entry = this.activeOutgoing;
      entry.pausedByNetwork = true;
      entry.paused = true;
      while (entry.pauseWaiters.length > 0) {
        entry.pauseWaiters.shift()?.();
      }
      if (
        !this.suspendedOutgoingForReconnect.some(
          (e) => e.transferId === entry.transferId
        )
      ) {
        this.suspendedOutgoingForReconnect.push(entry);
      }

      this.callbacks.onTransferUpsert({
        id: entry.transferId,
        transferSeq: entry.transferSeq,
        transferKey: entry.transferKey,
        fileName: entry.queuedFile.name,
        relativePath: entry.queuedFile.relativePath,
        folderName: entry.queuedFile.folderName,
        previewUrl: entry.queuedFile.previewUrl,
        fileSize: entry.queuedFile.size,
        fileType: entry.queuedFile.type,
        category: entry.queuedFile.category,
        direction: 'outgoing',
        senderName: entry.senderName,
        receiverName: this.remoteDeviceName ?? entry.receiverName,
        bytesSent: entry.bytesSent,
        bytesReceived: 0,
        progressPercent:
          entry.queuedFile.size > 0
            ? Math.round((entry.bytesSent / entry.queuedFile.size) * 100)
            : 0,
        currentSpeedBps: 0,
        averageSpeedBps: 0,
        etaSeconds: null,
        status: 'paused',
        paused: true,
        pausedByNetwork: true,
        resumable: true,
        canRetry: true,
        verifiedChunks: entry.chunkIndex,
        totalChunks:
          entry.queuedFile.size === 0
            ? 0
            : Math.ceil(entry.queuedFile.size / this.chunkSizeBytes),
        chunkSize: this.chunkSizeBytes,
        roomCode: entry.roomId,
        errorMessage: reason,
        createdAt: entry.queuedFile.addedAt,
      });
    }

    // Flush active incoming transfers to IndexedDB checkpoints
    for (const [seq, tracked] of Array.from(this.incomingTransferMeta.entries())) {
      const assembler = this.incomingAssemblers.get(seq);
      if (!assembler) continue;
      const flushed = await assembler.flushCheckpoint();
      this.incomingAssemblers.delete(seq);
      this.incomingTransferMeta.delete(seq);

      const pausedItem: TransferItem = {
        ...tracked.item,
        bytesReceived: flushed.verifiedBytes,
        verifiedChunks: flushed.nextChunkIndex,
        progressPercent:
          tracked.item.fileSize > 0
            ? Math.round((flushed.verifiedBytes / tracked.item.fileSize) * 100)
            : 0,
        currentSpeedBps: 0,
        etaSeconds: null,
        status: 'paused',
        paused: true,
        pausedByNetwork: true,
        resumable: true,
        errorMessage: reason,
      };

      this.suspendedIncomingByKey.set(assembler.meta.transferKey, {
        assembler,
        item: pausedItem,
        startedAt: tracked.startedAt,
      });

      this.callbacks.onTransferUpsert(pausedItem);
    }
  }

  private waitForBufferedAmountLow(entry: OutgoingQueueEntry): Promise<void> {
    return new Promise((resolve) => {
      const channel = this.dc;
      if (
        !channel ||
        channel.readyState !== 'open' ||
        entry.cancelled ||
        entry.pausedByNetwork
      ) {
        resolve();
        return;
      }

      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        channel.removeEventListener('bufferedamountlow', done);
        channel.removeEventListener('close', done);
        window.clearInterval(pollId);
        resolve();
      };

      channel.addEventListener('bufferedamountlow', done);
      channel.addEventListener('close', done);

      const pollId = window.setInterval(() => {
        if (
          entry.cancelled ||
          entry.pausedByNetwork ||
          channel.readyState !== 'open' ||
          channel.bufferedAmount <= BUFFERED_AMOUNT_LOW_THRESHOLD
        ) {
          done();
        }
      }, 40);
    });
  }

  private async handleControlMessage(rawText: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return;
    }

    if (!parsed || typeof parsed !== 'object') return;
    const rawObj = parsed as Record<string, unknown>;

    // Allow DataChannel-level E2EE key confirmation handshake prior to encrypted control flow
    if (rawObj.kind === 'e2ee-confirm') {
      if (this.roomId && this.remoteDeviceId) {
        this.handleRemoteE2EEConfirm(this.remoteDeviceId, this.roomId, rawObj);
      }
      return;
    }

    // Fail closed: reject any unencrypted control payload
    if (rawObj.kind !== 'e2ee-ctrl' || !this.e2eeSession || this.e2eeSession.destroyed) {
      signalingClient.reportSecurityEvent(
        'encryption_failure',
        'Rejected unencrypted or unauthenticated DataChannel control message'
      );
      this.callbacks.onSecurityWarning?.(
        'Unencrypted control message blocked',
        'A peer attempted to send an unencrypted control frame. Connection protected.'
      );
      return;
    }

    const decrypted = await decryptControlMessage(this.e2eeSession, rawObj);
    if (!decrypted.ok || !decrypted.payload) {
      const reason = decrypted.error || 'Encrypted control envelope rejected.';
      signalingClient.reportSecurityEvent('encryption_failure', reason);
      this.callbacks.onSecurityWarning?.('Control authentication failed', reason);
      this.failInFlightTransfers(reason);
      return;
    }

    const msg = decrypted.payload;

    if (msg.kind === 'folder-empty' && Array.isArray(msg.emptyFolders)) {
      const sanitized = msg.emptyFolders
        .map((f) => sanitizeRelativePath(f))
        .filter(Boolean);
      if (sanitized.length > 0) {
        this.callbacks.onEmptyFoldersReceived?.(sanitized);
      }
      return;
    }

    if (msg.kind === 'resume-probe') {
      await this.handleResumeProbe(msg);
      return;
    }

    if (msg.kind === 'resume-ack' && typeof msg.transferKey === 'string') {
      const waiterTarget =
        this.activeOutgoing?.transferKey === msg.transferKey
          ? this.activeOutgoing
          : this.suspendedOutgoingForReconnect.find(
              (e) => e.transferKey === msg.transferKey
            ) ||
            this.outgoingQueue.find((e) => e.transferKey === msg.transferKey);
      const matched = this.findPendingProbeWaiter(msg.transferKey);
      const target = waiterTarget || matched;
      if (target?.resumeAckWaiter) {
        target.resumeAckWaiter({
          accepted: Boolean(msg.accepted),
          nextChunkIndex:
            typeof msg.nextChunkIndex === 'number' ? msg.nextChunkIndex : 0,
          verifiedBytes:
            typeof msg.verifiedBytes === 'number' ? msg.verifiedBytes : 0,
          reason: typeof msg.reason === 'string' ? msg.reason : undefined,
        });
      }
      return;
    }

    if (msg.kind === 'file-pause' && typeof msg.transferSeq === 'number') {
      const tracked = this.incomingTransferMeta.get(msg.transferSeq);
      if (tracked) {
        const assembler = this.incomingAssemblers.get(msg.transferSeq);
        if (assembler) {
          void assembler.flushCheckpoint();
        }
        tracked.item = {
          ...tracked.item,
          status: 'paused',
          paused: true,
          pausedByNetwork: Boolean(msg.pausedByNetwork),
          currentSpeedBps: 0,
          etaSeconds: null,
        };
        this.callbacks.onTransferUpsert(tracked.item);
      }
      return;
    }

    if (msg.kind === 'file-resume' && typeof msg.transferSeq === 'number') {
      const tracked = this.incomingTransferMeta.get(msg.transferSeq);
      if (tracked) {
        tracked.windowStartMs = Date.now();
        tracked.windowBytes = 0;
        tracked.item = {
          ...tracked.item,
          status: 'transferring',
          paused: false,
          pausedByNetwork: false,
        };
        this.callbacks.onTransferUpsert(tracked.item);
      }
      return;
    }

    if (msg.kind === 'file-meta') {
      if (!this.isE2EEReadyForTransfer()) {
        this.callbacks.onSecurityWarning?.(
          'Incoming transfer held for verification',
          'Verify the peer Safety Number before accepting incoming files.'
        );
        return;
      }

      const validMeta = validateFileMetaMessage(msg);
      if (!validMeta) return;

      const assembler = new IncomingFileAssembler(validMeta, {
        roomCode: this.roomId ?? 'Paired Room',
        peerIdentityFingerprint:
          this.peerVerification.remoteIdentityFingerprint ?? undefined,
      });
      this.incomingAssemblers.set(validMeta.transferSeq, assembler);

      const now = Date.now();
      const folderName = validMeta.relativePath?.includes('/')
        ? validMeta.relativePath.slice(0, validMeta.relativePath.indexOf('/'))
        : undefined;

      const item: TransferItem = {
        id: validMeta.transferId,
        transferSeq: validMeta.transferSeq,
        transferKey: validMeta.transferKey,
        fileName: validMeta.fileName,
        relativePath: validMeta.relativePath,
        folderName,
        fileSize: validMeta.fileSize,
        fileType: validMeta.mimeType,
        category: detectFileCategory(validMeta.mimeType, validMeta.fileName),
        direction: 'incoming',
        senderName: this.remoteDeviceName ?? 'Remote Sender',
        receiverName: this.localDeviceName,
        bytesSent: 0,
        bytesReceived: 0,
        progressPercent: validMeta.fileSize === 0 ? 100 : 0,
        currentSpeedBps: 0,
        averageSpeedBps: 0,
        etaSeconds: null,
        status: 'transferring',
        paused: false,
        totalChunks: validMeta.totalChunks,
        verifiedChunks: 0,
        chunkSize: validMeta.chunkSize,
        roomCode: this.roomId ?? 'Paired Room',
        e2eeEncrypted: true,
        peerVerified: this.peerVerification.peerTrust === 'trusted',
        createdAt: now,
        startedAt: now,
      };

      this.incomingTransferMeta.set(validMeta.transferSeq, {
        item,
        windowStartMs: now,
        windowBytes: 0,
        startedAt: now,
      });

      this.callbacks.onTransferUpsert(item);
      return;
    }

    if (msg.kind === 'file-complete' && typeof msg.transferSeq === 'number') {
      const seq = msg.transferSeq;
      const assembler = this.incomingAssemblers.get(seq);
      const tracked = this.incomingTransferMeta.get(seq);
      if (!assembler || !tracked) return;

      this.incomingAssemblers.delete(seq);
      this.incomingTransferMeta.delete(seq);
      this.replayChunkTracker.clearTransfer(seq);

      const expectedSha = typeof msg.sha256 === 'string' ? msg.sha256 : '';
      void assembler.finalizeAsync(expectedSha).then((result) => {
        if (!result.ok || !result.blob) {
          signalingClient.reportSecurityEvent(
            'integrity_failure',
            result.error || 'SHA-256 verification failed after decryption'
          );
          const failedItem: TransferItem = {
            ...tracked.item,
            bytesReceived: assembler.bytesReceived,
            currentSpeedBps: 0,
            etaSeconds: null,
            status: 'failed',
            integrityVerified: false,
            errorMessage: result.error || 'File integrity verification failed.',
          };
          this.callbacks.onTransferUpsert(failedItem);
          this.recordHistoryFromItem(failedItem);
          this.callbacks.onNotify(
            'File verification failed',
            result.error ||
              'Received file did not match expected size or SHA-256.',
            'error'
          );
          return;
        }

        const elapsedSec = Math.max(
          0.05,
          (Date.now() - tracked.startedAt) / 1000
        );
        const avgSpeed = tracked.item.fileSize / elapsedSec;
        const peerVerified = this.peerVerification.peerTrust === 'trusted';

        const completedItem: TransferItem = {
          ...tracked.item,
          bytesReceived: tracked.item.fileSize,
          verifiedChunks: tracked.item.totalChunks,
          progressPercent: 100,
          currentSpeedBps: 0,
          averageSpeedBps: avgSpeed,
          etaSeconds: 0,
          status: 'completed',
          paused: false,
          resumable: false,
          sha256: result.sha256,
          integrityVerified: true,
          e2eeEncrypted: true,
          peerVerified,
          completedAt: Date.now(),
        };

        this.callbacks.onTransferUpsert(completedItem);
        this.recordHistoryFromItem(completedItem);

        const blobUrl = URL.createObjectURL(result.blob);
        this.callbacks.onReceivedFile({
          id: tracked.item.id,
          fileName: tracked.item.fileName,
          relativePath: tracked.item.relativePath,
          folderName: tracked.item.folderName,
          fileSize: tracked.item.fileSize,
          mimeType: tracked.item.fileType,
          category: tracked.item.category,
          blobUrl,
          blob: result.blob,
          sha256: result.sha256 ?? '',
          integrityVerified: Boolean(result.integrityVerified),
          e2eeEncrypted: true,
          peerVerified,
          senderName: tracked.item.senderName,
          roomCode: tracked.item.roomCode,
          receivedAt: Date.now(),
        });

        this.callbacks.onNotify(
          'Encrypted file received & verified',
          `${tracked.item.relativePath || tracked.item.fileName} decrypted cleanly (AES-256-GCM + SHA-256).`,
          'success'
        );
      });
      return;
    }

    if (msg.kind === 'file-cancel' && typeof msg.transferSeq === 'number') {
      const seq = msg.transferSeq;
      const assembler = this.incomingAssemblers.get(seq);
      const tracked = this.incomingTransferMeta.get(seq);
      this.replayChunkTracker.clearTransfer(seq);
      if (assembler) {
        assembler.release(true);
        this.incomingAssemblers.delete(seq);
      }
      if (tracked) {
        this.incomingTransferMeta.delete(seq);
        const cancelledItem: TransferItem = {
          ...tracked.item,
          status: 'cancelled',
          currentSpeedBps: 0,
          etaSeconds: null,
          errorMessage:
            typeof msg.reason === 'string' ? msg.reason : 'Transfer cancelled',
        };
        this.callbacks.onTransferUpsert(cancelledItem);
        this.recordHistoryFromItem(cancelledItem);
      }

      if (this.activeOutgoing?.transferSeq === seq) {
        this.activeOutgoing.cancelled = true;
      }
    }
  }

  private async handleResumeProbe(raw: unknown): Promise<void> {
    const probe = validateResumeProbeMessage(raw);
    if (!probe) return;

    // Never resume an encrypted checkpoint with an unverified/changed or inactive E2EE peer
    if (!this.isE2EEReadyForTransfer() || !this.peerVerification.remoteIdentityFingerprint) {
      void this.sendControlMessage({
        kind: 'resume-ack',
        transferId: probe.transferId,
        transferKey: probe.transferKey,
        transferSeq: probe.transferSeq,
        accepted: false,
        nextChunkIndex: 0,
        verifiedBytes: 0,
        reason: 'Peer identity must be verified under an active E2EE session before resuming.',
      });
      return;
    }

    const suspended = this.suspendedIncomingByKey.get(probe.transferKey);
    if (
      suspended &&
      suspended.assembler.meta.fileSize === probe.fileSize &&
      suspended.assembler.meta.chunkSize === probe.chunkSize &&
      suspended.assembler.meta.totalChunks === probe.totalChunks
    ) {
      const flushed = await suspended.assembler.flushCheckpoint();
      this.suspendedIncomingByKey.delete(probe.transferKey);

      const resumedAssembler = suspended.assembler;
      resumedAssembler.meta.transferSeq = probe.transferSeq;
      resumedAssembler.meta.transferId = probe.transferId;
      this.replayChunkTracker.seedCompletedRange(probe.transferSeq, flushed.nextChunkIndex);

      const resumedItem: TransferItem = {
        ...suspended.item,
        id: probe.transferId,
        transferSeq: probe.transferSeq,
        status: 'transferring',
        paused: false,
        pausedByNetwork: false,
        e2eeEncrypted: true,
        peerVerified: this.peerVerification.peerTrust === 'trusted',
        errorMessage: undefined,
      };

      this.incomingAssemblers.set(probe.transferSeq, resumedAssembler);
      this.incomingTransferMeta.set(probe.transferSeq, {
        item: resumedItem,
        windowStartMs: Date.now(),
        windowBytes: 0,
        startedAt: suspended.startedAt,
      });
      this.callbacks.onTransferUpsert(resumedItem);

      await this.sendControlMessage({
        kind: 'resume-ack',
        transferId: probe.transferId,
        transferKey: probe.transferKey,
        transferSeq: probe.transferSeq,
        accepted: true,
        nextChunkIndex: flushed.nextChunkIndex,
        verifiedBytes: flushed.verifiedBytes,
      });
      return;
    }

    // Check IndexedDB checkpoint — bind strictly to matching peerIdentityFingerprint
    const checkpoint = await transferStore.getCheckpoint(probe.transferKey);
    if (
      checkpoint &&
      checkpoint.fileSize === probe.fileSize &&
      checkpoint.chunkSize === probe.chunkSize &&
      checkpoint.totalChunks === probe.totalChunks &&
      checkpoint.nextChunkIndex > 0 &&
      checkpoint.nextChunkIndex <= probe.totalChunks &&
      (!checkpoint.peerIdentityFingerprint ||
        checkpoint.peerIdentityFingerprint === this.peerVerification.remoteIdentityFingerprint) &&
      !this.peerVerification.identityChangedWarning
    ) {
      const persisted = await transferStore.readPersistedChunks(
        probe.transferKey,
        checkpoint.nextChunkIndex
      );
      if (persisted) {
        const meta = {
          kind: 'file-meta' as const,
          transferId: probe.transferId,
          transferKey: probe.transferKey,
          transferSeq: probe.transferSeq,
          fileName: probe.fileName,
          relativePath: probe.relativePath,
          fileSize: probe.fileSize,
          mimeType: probe.mimeType,
          chunkSize: probe.chunkSize,
          totalChunks: probe.totalChunks,
        };
        const restoredAssembler = new IncomingFileAssembler(meta, {
          roomCode: this.roomId ?? checkpoint.roomCode,
          peerIdentityFingerprint:
            this.peerVerification.remoteIdentityFingerprint ?? undefined,
          persistedChunkCount: checkpoint.nextChunkIndex,
          verifiedBytes: checkpoint.verifiedBytes,
          sha256State: checkpoint.sha256State,
        });
        this.replayChunkTracker.seedCompletedRange(
          probe.transferSeq,
          checkpoint.nextChunkIndex
        );
        const now = Date.now();
        const resumedItem: TransferItem = {
          id: probe.transferId,
          transferSeq: probe.transferSeq,
          transferKey: probe.transferKey,
          fileName: probe.fileName,
          relativePath: probe.relativePath,
          fileSize: probe.fileSize,
          fileType: probe.mimeType,
          category: detectFileCategory(probe.mimeType, probe.fileName),
          direction: 'incoming',
          senderName: this.remoteDeviceName ?? 'Remote Sender',
          receiverName: this.localDeviceName,
          bytesSent: 0,
          bytesReceived: checkpoint.verifiedBytes,
          verifiedChunks: checkpoint.nextChunkIndex,
          totalChunks: probe.totalChunks,
          chunkSize: probe.chunkSize,
          progressPercent:
            probe.fileSize > 0
              ? Math.round((checkpoint.verifiedBytes / probe.fileSize) * 100)
              : 0,
          currentSpeedBps: 0,
          averageSpeedBps: 0,
          etaSeconds: null,
          status: 'transferring',
          paused: false,
          resumable: true,
          e2eeEncrypted: true,
          peerVerified: this.peerVerification.peerTrust === 'trusted',
          roomCode: this.roomId ?? checkpoint.roomCode,
          createdAt: now,
          startedAt: now,
        };

        this.incomingAssemblers.set(probe.transferSeq, restoredAssembler);
        this.incomingTransferMeta.set(probe.transferSeq, {
          item: resumedItem,
          windowStartMs: now,
          windowBytes: 0,
          startedAt: now,
        });
        this.callbacks.onTransferUpsert(resumedItem);

        await this.sendControlMessage({
          kind: 'resume-ack',
          transferId: probe.transferId,
          transferKey: probe.transferKey,
          transferSeq: probe.transferSeq,
          accepted: true,
          nextChunkIndex: checkpoint.nextChunkIndex,
          verifiedBytes: checkpoint.verifiedBytes,
        });
        return;
      }
    }

    await this.sendControlMessage({
      kind: 'resume-ack',
      transferId: probe.transferId,
      transferKey: probe.transferKey,
      transferSeq: probe.transferSeq,
      accepted: false,
      nextChunkIndex: 0,
      verifiedBytes: 0,
      reason: 'No verified compatible checkpoint found on receiving device.',
    });
  }

  private findPendingProbeWaiter(
    transferKey: string
  ): OutgoingQueueEntry | undefined {
    const all = [
      ...(this.activeOutgoing ? [this.activeOutgoing] : []),
      ...this.suspendedOutgoingForReconnect,
      ...this.outgoingQueue,
    ];
    return all.find(
      (e) => e.transferKey === transferKey && Boolean(e.resumeAckWaiter)
    );
  }

  private async handleBinaryFrame(buffer: ArrayBuffer): Promise<void> {
    if (!this.isE2EEReadyForTransfer() || !this.e2eeSession || !this.remoteDeviceId || !this.localDeviceId) {
      signalingClient.reportSecurityEvent(
        'encryption_failure',
        'Rejected binary frame while E2EE session inactive'
      );
      return;
    }

    const decoded = decodeEncryptedBinaryChunkFrame(buffer);
    if (!decoded) {
      signalingClient.reportSecurityEvent(
        'encryption_failure',
        'Malformed encrypted binary chunk frame rejected'
      );
      return;
    }

    const assembler = this.incomingAssemblers.get(decoded.transferSeq);
    const tracked = this.incomingTransferMeta.get(decoded.transferSeq);
    if (!assembler || !tracked) return;

    if (!this.replayChunkTracker.markIfUnseen(decoded.transferSeq, decoded.chunkIndex)) {
      signalingClient.reportSecurityEvent(
        'encryption_failure',
        `Rejected replayed chunk ${decoded.chunkIndex} on transfer #${decoded.transferSeq}`
      );
      this.callbacks.onSecurityWarning?.(
        'Replay chunk rejected',
        `Duplicate encrypted chunk #${decoded.chunkIndex} was blocked to prevent replay tampering.`
      );
      return;
    }

    let plaintext: Uint8Array;
    try {
      plaintext = await decryptAesGcmChunk({
        session: this.e2eeSession,
        transferSeq: decoded.transferSeq,
        chunkIndex: decoded.chunkIndex,
        iv: decoded.iv,
        ciphertext: decoded.ciphertext,
        senderDeviceId: this.remoteDeviceId,
        receiverDeviceId: this.localDeviceId,
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'AES-256-GCM decryption/authentication failed for received chunk.';
      signalingClient.reportSecurityEvent('encryption_failure', msg);
      assembler.release(true);
      this.incomingAssemblers.delete(decoded.transferSeq);
      this.incomingTransferMeta.delete(decoded.transferSeq);
      const failedItem: TransferItem = {
        ...tracked.item,
        status: 'failed',
        errorMessage: msg,
      };
      this.callbacks.onTransferUpsert(failedItem);
      this.recordHistoryFromItem(failedItem);
      this.callbacks.onSecurityWarning?.('Encrypted chunk rejected', msg);
      return;
    }

    const res = assembler.appendChunk(decoded.chunkIndex, plaintext);
    if (!res.accepted) {
      if (!res.duplicate && res.error) {
        assembler.release(true);
        this.incomingAssemblers.delete(decoded.transferSeq);
        this.incomingTransferMeta.delete(decoded.transferSeq);
        const failedItem: TransferItem = {
          ...tracked.item,
          status: 'failed',
          errorMessage: res.error,
        };
        this.callbacks.onTransferUpsert(failedItem);
        this.recordHistoryFromItem(failedItem);
      }
      return;
    }

    tracked.windowBytes += plaintext.byteLength;
    const now = Date.now();
    const windowMs = now - tracked.windowStartMs;

    if (windowMs >= 250 || assembler.bytesReceived === tracked.item.fileSize) {
      const speedBps =
        windowMs > 0
          ? (tracked.windowBytes * 1000) / windowMs
          : tracked.item.currentSpeedBps;
      tracked.windowStartMs = now;
      tracked.windowBytes = 0;

      const totalElapsedSec = Math.max(0.05, (now - tracked.startedAt) / 1000);
      const avgSpeed = assembler.bytesReceived / totalElapsedSec;
      const effective = speedBps > 0 ? speedBps : avgSpeed;
      const remaining = Math.max(
        0,
        tracked.item.fileSize - assembler.bytesReceived
      );
      const eta = effective > 0 ? remaining / effective : null;

      tracked.item = {
        ...tracked.item,
        bytesReceived: assembler.bytesReceived,
        verifiedChunks: assembler.chunkCount,
        progressPercent:
          tracked.item.fileSize > 0
            ? Math.min(
                100,
                Math.round(
                  (assembler.bytesReceived / tracked.item.fileSize) * 100
                )
              )
            : 100,
        currentSpeedBps: effective,
        averageSpeedBps: avgSpeed,
        etaSeconds: eta,
        status: 'transferring',
        paused: false,
      };

      this.callbacks.onTransferUpsert(tracked.item);
    }
  }

  private sendControlMessage(msg: TransferControlMessage): Promise<boolean> {
    this.controlSendChain = this.controlSendChain.then(async () => {
      if (
        !this.dc ||
        this.dc.readyState !== 'open' ||
        !this.e2eeSession ||
        this.e2eeSession.destroyed
      ) {
        return false;
      }
      try {
        const envelope = await encryptControlMessage(this.e2eeSession, msg);
        if (!this.dc || this.dc.readyState !== 'open') return false;
        this.dc.send(JSON.stringify(envelope));
        this.touchActivity();
        return true;
      } catch {
        return false;
      }
    });
    return this.controlSendChain;
  }

  private emitCancelledOutgoing(entry: OutgoingQueueEntry): void {
    const item: TransferItem = {
      id: entry.transferId,
      transferSeq: entry.transferSeq,
      transferKey: entry.transferKey,
      fileName: entry.queuedFile.name,
      relativePath: entry.queuedFile.relativePath,
      folderName: entry.queuedFile.folderName,
      previewUrl: entry.queuedFile.previewUrl,
      fileSize: entry.queuedFile.size,
      fileType: entry.queuedFile.type,
      category: entry.queuedFile.category,
      direction: 'outgoing',
      senderName: entry.senderName,
      receiverName: entry.receiverName,
      bytesSent: entry.bytesSent,
      bytesReceived: 0,
      progressPercent:
        entry.queuedFile.size > 0
          ? Math.round((entry.bytesSent / entry.queuedFile.size) * 100)
          : 0,
      currentSpeedBps: 0,
      averageSpeedBps: 0,
      etaSeconds: null,
      status: 'cancelled',
      paused: false,
      canRetry: true,
      roomCode: entry.roomId,
      createdAt: entry.queuedFile.addedAt,
    };
    this.callbacks.onTransferUpsert(item);
    this.recordHistoryFromItem(item);
  }

  private failInFlightTransfers(reason: string): void {
    const markFailed = (e: OutgoingQueueEntry) => {
      e.cancelled = true;
      const failed: TransferItem = {
        id: e.transferId,
        transferSeq: e.transferSeq,
        transferKey: e.transferKey,
        fileName: e.queuedFile.name,
        relativePath: e.queuedFile.relativePath,
        folderName: e.queuedFile.folderName,
        previewUrl: e.queuedFile.previewUrl,
        fileSize: e.queuedFile.size,
        fileType: e.queuedFile.type,
        category: e.queuedFile.category,
        direction: 'outgoing',
        senderName: e.senderName,
        receiverName: e.receiverName,
        bytesSent: e.bytesSent,
        bytesReceived: 0,
        progressPercent:
          e.queuedFile.size > 0
            ? Math.round((e.bytesSent / e.queuedFile.size) * 100)
            : 0,
        currentSpeedBps: 0,
        averageSpeedBps: 0,
        etaSeconds: null,
        status: 'failed',
        paused: false,
        canRetry: true,
        roomCode: e.roomId,
        errorMessage: reason,
        createdAt: e.queuedFile.addedAt,
      };
      this.callbacks.onTransferUpsert(failed);
      this.recordHistoryFromItem(failed);
    };

    if (this.activeOutgoing && !this.activeOutgoing.cancelled) {
      markFailed(this.activeOutgoing);
    }

    while (this.suspendedOutgoingForReconnect.length > 0) {
      markFailed(this.suspendedOutgoingForReconnect.shift()!);
    }

    while (this.outgoingQueue.length > 0) {
      markFailed(this.outgoingQueue.shift()!);
    }

    for (const [seq, tracked] of this.incomingTransferMeta.entries()) {
      this.incomingAssemblers.get(seq)?.release(true);
      this.incomingAssemblers.delete(seq);
      this.incomingTransferMeta.delete(seq);
      const failed: TransferItem = {
        ...tracked.item,
        status: 'failed',
        currentSpeedBps: 0,
        etaSeconds: null,
        errorMessage: reason,
      };
      this.callbacks.onTransferUpsert(failed);
      this.recordHistoryFromItem(failed);
    }

    for (const [key, suspended] of this.suspendedIncomingByKey.entries()) {
      suspended.assembler.release(true);
      this.suspendedIncomingByKey.delete(key);
      const failed: TransferItem = {
        ...suspended.item,
        status: 'failed',
        currentSpeedBps: 0,
        etaSeconds: null,
        errorMessage: reason,
      };
      this.callbacks.onTransferUpsert(failed);
      this.recordHistoryFromItem(failed);
    }

    this.emitQueueState();
  }

  private recordHistoryFromItem(item: TransferItem): void {
    if (
      item.status !== 'completed' &&
      item.status !== 'failed' &&
      item.status !== 'cancelled'
    ) {
      return;
    }

    const durationMs = item.startedAt
      ? Math.max(0, (item.completedAt ?? Date.now()) - item.startedAt)
      : 0;

    const entry: TransferHistoryEntry = {
      id: item.id,
      fileName: item.fileName,
      relativePath: item.relativePath,
      fileSize: item.fileSize,
      direction: item.direction,
      timestamp: item.completedAt ?? Date.now(),
      deviceName:
        item.direction === 'outgoing' ? item.receiverName : item.senderName,
      durationMs,
      status: item.status,
      integrityVerified: Boolean(item.integrityVerified),
      e2eeEncrypted: Boolean(item.e2eeEncrypted),
      sha256: item.sha256,
      errorMessage: item.errorMessage,
    };

    if (this.securitySettings.saveLocalHistory) {
      void transferStore.addHistoryEntry(entry);
    }
    this.callbacks.onHistoryRecorded?.(entry);
  }

  private buildTransferKey(qFile: QueuedFile, roomId: string): string {
    const pathPart = qFile.relativePath || qFile.name;
    return `${roomId}::${pathPart}::${qFile.size}::${qFile.file.lastModified || qFile.addedAt}`;
  }

  private emitQueueState(): void {
    this.callbacks.onQueueStateChange?.({
      queuePaused: this.queuePaused,
      queuedIds: this.outgoingQueue.map((e) => e.transferId),
    });
  }

  private async flushPendingCandidates(): Promise<void> {
    if (!this.pc || !this.pc.remoteDescription) return;
    while (this.pendingIceCandidates.length > 0) {
      const candidate = this.pendingIceCandidates.shift()!;
      try {
        await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // Ignore stale candidates after renegotiation
      }
    }
  }

  private async inspectCandidatePairStats(): Promise<void> {
    if (!this.pc) return;
    try {
      const stats = await this.pc.getStats();
      let selectedPair: Record<string, unknown> | null = null;
      let totalPacketsLost: number | null = null;
      let totalPacketsExpected: number | null = null;
      let dtlsVerified = this.peerVerification.dtlsVerified;

      stats.forEach((report) => {
        if (report.type === 'transport') {
          const dtlsState = (report as { dtlsState?: string }).dtlsState;
          if (dtlsState === 'connected') {
            dtlsVerified = true;
          } else if (dtlsState === 'failed') {
            dtlsVerified = false;
          }
        }
        if (
          report.type === 'candidate-pair' &&
          (report as { nominated?: boolean; state?: string }).nominated &&
          (report as { state?: string }).state === 'succeeded'
        ) {
          selectedPair = report as Record<string, unknown>;
        }
        if (
          report.type === 'remote-inbound-rtp' ||
          report.type === 'inbound-rtp'
        ) {
          const r = report as {
            packetsLost?: number;
            packetsReceived?: number;
          };
          if (typeof r.packetsLost === 'number' && typeof r.packetsReceived === 'number') {
            totalPacketsLost = (totalPacketsLost ?? 0) + Math.max(0, r.packetsLost);
            totalPacketsExpected =
              (totalPacketsExpected ?? 0) +
              Math.max(0, r.packetsReceived) +
              Math.max(0, r.packetsLost);
          }
        }
      });

      if (dtlsVerified !== this.peerVerification.dtlsVerified) {
        this.updateVerification({ dtlsVerified });
      }
      this.updateDiagnostics({ dtlsVerified });

      if (!selectedPair) return;

      const localId = (selectedPair as { localCandidateId?: string }).localCandidateId;
      const remoteId = (selectedPair as { remoteCandidateId?: string }).remoteCandidateId;
      const localCandidate = localId
        ? (stats.get(localId) as Record<string, unknown> | undefined)
        : undefined;
      const remoteCandidate = remoteId
        ? (stats.get(remoteId) as Record<string, unknown> | undefined)
        : undefined;

      const classified = classifyConnectionRoute({
        localCandidateType: localCandidate?.candidateType,
        remoteCandidateType: remoteCandidate?.candidateType,
        localRelayProtocol: localCandidate?.relayProtocol,
        localProtocol: localCandidate?.protocol,
      });

      const rawRttSec = (selectedPair as { currentRoundTripTime?: unknown })
        .currentRoundTripTime;
      const roundTripTimeMs =
        typeof rawRttSec === 'number' && Number.isFinite(rawRttSec) && rawRttSec >= 0
          ? Math.round(rawRttSec * 1000)
          : null;

      const rawBitrate = (selectedPair as { availableOutgoingBitrate?: unknown })
        .availableOutgoingBitrate;
      const availableOutgoingBitrateBps =
        typeof rawBitrate === 'number' && Number.isFinite(rawBitrate) && rawBitrate > 0
          ? Math.round(rawBitrate)
          : null;

      const packetLossPercent =
        totalPacketsLost !== null &&
        totalPacketsExpected !== null &&
        totalPacketsExpected > 0
          ? Math.round((totalPacketsLost / totalPacketsExpected) * 1000) / 10
          : null;

      const networkQuality = evaluateNetworkQuality({
        roundTripTimeMs,
        packetLossPercent,
        routeType: classified.routeType,
      });

      const pairBytesSent =
        typeof (selectedPair as { bytesSent?: unknown }).bytesSent === 'number'
          ? (selectedPair as { bytesSent: number }).bytesSent
          : 0;
      const pairBytesRecv =
        typeof (selectedPair as { bytesReceived?: unknown }).bytesReceived === 'number'
          ? (selectedPair as { bytesReceived: number }).bytesReceived
          : 0;
      const cumulativePairBytes = pairBytesSent + pairBytesRecv;

      let relayBytesTransferred = this.diagnostics.relayBytesTransferred;
      if (classified.routeType === 'relay' && this.roomId) {
        const delta = Math.max(0, cumulativePairBytes - this.lastReportedRelayBytes);
        this.lastReportedRelayBytes = cumulativePairBytes;
        relayBytesTransferred = cumulativePairBytes;
        if (delta > 0 || this.diagnostics.routeType !== 'relay') {
          signalingClient.reportTurnUsage({
            roomId: this.roomId,
            relayBytesDelta: delta,
            relayProtocol: classified.relayProtocol,
            active: true,
          });
        }
      }

      // Only adapt chunk size when no outgoing file is currently mid-stream
      if (this.adaptiveChunkMode && !this.activeOutgoing) {
        const recommended = computeAdaptiveChunkSize({
          currentChunkSize: this.chunkSizeBytes,
          networkQuality,
          roundTripTimeMs,
          routeType: classified.routeType,
        });
        if (recommended !== this.chunkSizeBytes) {
          this.chunkSizeBytes = recommended;
        }
      }

      this.updateDiagnostics({
        routeType: classified.routeType,
        connectionTypeLabel: classified.connectionTypeLabel,
        isDirectConnection: classified.isDirectConnection,
        relayProtocol: classified.relayProtocol,
        selectedPairSummary: classified.selectedPairSummary,
        roundTripTimeMs,
        packetLossPercent,
        availableOutgoingBitrateBps,
        networkQuality,
        relayBytesTransferred,
        chunkSizeBytes: this.chunkSizeBytes,
        bufferedAmountBytes: this.dc?.bufferedAmount ?? 0,
      });
    } catch {
      // Browser getStats unavailable or closed
    }
  }

  private scheduleTurnCredentialRefresh(expiresAt: number | null): void {
    this.clearTurnCredentialRefresh();
    if (!expiresAt) return;
    const msUntilRefresh = Math.max(30_000, expiresAt - Date.now() - 120_000);
    this.turnRefreshTimeoutId = window.setTimeout(async () => {
      if (!this.pc || !this.roomId) return;
      const refreshed = await signalingClient.requestTurnCredentials(this.roomId);
      if (refreshed && this.pc) {
        this.iceConfig = refreshed;
        try {
          this.pc.setConfiguration({
            iceServers: refreshed.iceServers,
            iceTransportPolicy:
              this.iceTransportPolicy === 'relay' && refreshed.turnConfigured
                ? 'relay'
                : 'all',
          });
        } catch {
          // Some browsers restrict setConfiguration changes while closed
        }
        this.updateDiagnostics({
          turnCredentialExpiresAt: refreshed.expiresAt ?? null,
        });
        this.scheduleTurnCredentialRefresh(refreshed.expiresAt ?? null);
      }
    }, msUntilRefresh);
  }

  private clearTurnCredentialRefresh(): void {
    if (this.turnRefreshTimeoutId !== null) {
      window.clearTimeout(this.turnRefreshTimeoutId);
      this.turnRefreshTimeoutId = null;
    }
  }

  private startConnectTimeout(): void {
    this.clearConnectTimeout();
    this.connectTimeoutId = window.setTimeout(() => {
      if (this.dc?.readyState === 'open') return;
      const turnConfigured = Boolean(this.iceConfig?.turnConfigured);
      const reason = turnConfigured
        ? 'Peer connection timed out over STUN/TURN. Check firewall rules or retry ICE negotiation.'
        : 'Peer-to-peer connection timed out. Symmetric NAT or firewall rules may require a configured TURN relay.';
      this.updateDiagnostics({
        lastError: reason,
        turnFallbackSuggested: !turnConfigured,
      });
      this.callbacks.onNotify('Connection timed out', reason, 'error');
    }, DEFAULT_CONNECT_TIMEOUT_MS);
  }

  private clearConnectTimeout(): void {
    if (this.connectTimeoutId !== null) {
      window.clearTimeout(this.connectTimeoutId);
      this.connectTimeoutId = null;
    }
  }

  private startStatsPolling(): void {
    this.stopStatsPolling();
    this.statsPollId = window.setInterval(() => {
      void this.inspectCandidatePairStats();
    }, 3000);
  }

  private stopStatsPolling(): void {
    if (this.statsPollId !== null) {
      window.clearInterval(this.statsPollId);
      this.statsPollId = null;
    }
  }

  private updateDiagnostics(patch: Partial<WebRTCDiagnostics>): void {
    this.diagnostics = {
      ...this.diagnostics,
      ...patch,
      concurrencyLimit: this.concurrencyLimit,
    };
    this.callbacks.onDiagnosticsChange(this.diagnostics);
  }

  private updateVerification(patch: Partial<PeerVerificationState>): void {
    this.peerVerification = {
      ...this.peerVerification,
      ...patch,
    };
    this.callbacks.onVerificationChange?.(this.peerVerification);
  }

  private touchActivity(): void {
    this.lastActivityAt = Date.now();
  }

  private startInactivityMonitor(): void {
    this.stopInactivityMonitor();
    this.inactivityCheckId = window.setInterval(() => {
      if (!this.e2eeSession || this.e2eeSession.destroyed) return;
      const idleLimitMs = this.securitySettings.inactivityTimeoutMinutes * 60_000;
      if (Date.now() - this.lastActivityAt >= idleLimitMs) {
        void this.revokeActiveSession(
          `Session auto-locked after ${this.securitySettings.inactivityTimeoutMinutes} minutes of inactivity.`
        );
      }
    }, 15_000);
  }

  private stopInactivityMonitor(): void {
    if (this.inactivityCheckId !== null) {
      window.clearInterval(this.inactivityCheckId);
      this.inactivityCheckId = null;
    }
  }

  private destroyCurrentE2EESession(): void {
    destroyE2EESession(this.e2eeSession);
    this.e2eeSession = null;
    this.localEcdhPair = null;
    this.localEcdhEpoch = null;
    this.remoteHelloPending = null;
    this.pendingRemoteConfirm = null;
    this.peerConfirmedKey = false;
    this.controlSendChain = Promise.resolve(true);

    this.updateVerification({
      status: 'idle',
      peerTrust: 'unverified',
      remoteDeviceId: null,
      remoteDeviceName: null,
      remoteIdentityFingerprint: null,
      previousTrustedFingerprint: null,
      safetyNumber: null,
      sessionKeyId: null,
      sessionEpoch: null,
      identityChangedWarning: false,
      dtlsVerified: false,
      errorMessage: null,
    });
  }

  private async initiateE2EEHandshake(
    roomId: string,
    remoteDeviceId: string,
    remoteDeviceName: string
  ): Promise<void> {
    try {
      if (!this.localIdentity) {
        this.localIdentity = await transferStore.getOrCreateLocalIdentity();
      }
      this.localEcdhPair = await generateEphemeralEcdhKeyPair();
      this.localEcdhEpoch = generateSecureEpochId();
      this.peerConfirmedKey = false;

      this.updateVerification({
        status: 'negotiating',
        peerTrust: 'unverified',
        remoteDeviceId,
        remoteDeviceName,
        localIdentityFingerprint: this.localIdentity.fingerprint,
        remoteIdentityFingerprint: null,
        previousTrustedFingerprint: null,
        safetyNumber: null,
        sessionKeyId: null,
        sessionEpoch: this.localEcdhEpoch,
        identityChangedWarning: false,
        errorMessage: null,
      });

      const hello = await signKeyExchangeHello({
        identity: this.localIdentity,
        ecdhPair: this.localEcdhPair,
        roomId,
        localDeviceId: this.localDeviceId!,
        remoteDeviceId,
        sessionEpoch: this.localEcdhEpoch,
      });

      await signalingClient.sendWebRTCSignal({
        targetDeviceId: remoteDeviceId,
        roomId,
        signalType: 'e2ee-hello',
        payload: hello,
      });

      if (
        this.remoteHelloPending &&
        this.remoteHelloPending.roomId === roomId &&
        this.remoteHelloPending.fromDeviceId === remoteDeviceId
      ) {
        const queued = this.remoteHelloPending;
        this.remoteHelloPending = null;
        await this.handleRemoteE2EEHello(
          queued.fromDeviceId,
          queued.roomId,
          queued.hello
        );
      }
    } catch (err) {
      const reason =
        err instanceof Error
          ? `E2EE initialization failed: ${err.message}`
          : 'E2EE key exchange failed.';
      this.updateVerification({
        status: 'failed',
        errorMessage: reason,
      });
      this.updateDiagnostics({ e2eeStatus: 'failed', lastError: reason });
      signalingClient.reportSecurityEvent('encryption_failure', reason);
      this.callbacks.onSecurityWarning?.('Encryption failed', reason);
    }
  }

  private async handleRemoteE2EEHello(
    fromDeviceId: string,
    roomId: string,
    payload: unknown
  ): Promise<void> {
    if (!this.localEcdhPair || !this.localIdentity || !this.localDeviceId || this.roomId !== roomId) {
      this.remoteHelloPending = { fromDeviceId, roomId, hello: payload };
      return;
    }

    const check = await verifyKeyExchangeHello({
      hello: payload,
      expectedRoomId: roomId,
      senderDeviceId: fromDeviceId,
      receiverDeviceId: this.localDeviceId,
    });

    if (!check.valid || !check.parsed || !check.remoteIdentityFingerprint) {
      const reason = check.reason || 'Peer E2EE signature verification failed.';
      this.updateVerification({ status: 'failed', errorMessage: reason });
      this.updateDiagnostics({ e2eeStatus: 'failed', lastError: reason });
      signalingClient.reportSecurityEvent('encryption_failure', reason);
      this.callbacks.onSecurityWarning?.('Key exchange rejected', reason);
      return;
    }

    const combinedEpoch = [this.localEcdhEpoch || '', check.parsed.sessionEpoch]
      .sort()
      .join(':');

    const session = await deriveE2EESession({
      roomId,
      localDeviceId: this.localDeviceId,
      remoteDeviceId: fromDeviceId,
      localIdentityFingerprint: this.localIdentity.fingerprint,
      remoteIdentityFingerprint: check.remoteIdentityFingerprint,
      localEcdhPair: this.localEcdhPair,
      remoteEcdhPublicSpkiB64: check.parsed.ecdhPublicSpkiB64,
      remoteNonceHex: check.parsed.ecdhNonceHex,
      sessionEpoch: combinedEpoch,
    });

    this.e2eeSession = session;

    const trustCheck = await transferStore.checkPeerIdentity(
      fromDeviceId,
      check.remoteIdentityFingerprint
    );

    const identityChanged = trustCheck.trustStatus === 'changed';
    if (identityChanged) {
      signalingClient.reportSecurityEvent(
        'identity_mismatch',
        'Remote peer identity fingerprint changed from previously trusted value'
      );
      this.callbacks.onSecurityWarning?.(
        'Peer Identity Key Changed',
        'This device presented a different cryptographic identity key than before. Compare the Safety Number carefully before verifying.'
      );
    }

    this.updateVerification({
      peerTrust: trustCheck.trustStatus,
      remoteDeviceId: fromDeviceId,
      remoteDeviceName: this.remoteDeviceName,
      remoteIdentityFingerprint: check.remoteIdentityFingerprint,
      previousTrustedFingerprint: trustCheck.previousFingerprint,
      safetyNumber: session.safetyNumber,
      sessionKeyId: session.sessionKeyId,
      sessionEpoch: combinedEpoch,
      identityChangedWarning: identityChanged,
      lastHandshakeAt: Date.now(),
      errorMessage: identityChanged
        ? 'Peer identity key changed since last verification.'
        : null,
    });
    this.updateDiagnostics({ e2eeSessionKeyId: session.sessionKeyId });

    // Send key-confirmation proof over signaling and DataChannel if open
    const confirmPayload = {
      kind: 'e2ee-confirm',
      sessionKeyId: session.sessionKeyId,
      confirmChallengeHex: session.confirmChallengeHex,
    };
    void signalingClient.sendWebRTCSignal({
      targetDeviceId: fromDeviceId,
      roomId,
      signalType: 'e2ee-confirm',
      payload: confirmPayload,
    });
    if (this.dc && this.dc.readyState === 'open') {
      try {
        this.dc.send(JSON.stringify(confirmPayload));
      } catch {
        // Handled cleanly via signaling fallback
      }
    }

    if (
      this.pendingRemoteConfirm &&
      this.pendingRemoteConfirm.roomId === roomId &&
      this.pendingRemoteConfirm.fromDeviceId === fromDeviceId
    ) {
      const pending = this.pendingRemoteConfirm;
      this.pendingRemoteConfirm = null;
      this.handleRemoteE2EEConfirm(pending.fromDeviceId, pending.roomId, pending.payload);
    }
  }

  private handleRemoteE2EEConfirm(
    fromDeviceId: string,
    roomId: string,
    payload: unknown
  ): void {
    if (!this.e2eeSession || this.e2eeSession.destroyed || this.roomId !== roomId) {
      this.pendingRemoteConfirm = { fromDeviceId, roomId, payload };
      return;
    }
    if (!payload || typeof payload !== 'object') return;
    const obj = payload as Record<string, unknown>;
    if (
      typeof obj.sessionKeyId !== 'string' ||
      typeof obj.confirmChallengeHex !== 'string'
    ) {
      return;
    }

    if (
      obj.sessionKeyId !== this.e2eeSession.sessionKeyId ||
      obj.confirmChallengeHex !== this.e2eeSession.confirmChallengeHex
    ) {
      const reason = 'E2EE key confirmation mismatch between peers. Aborting session.';
      this.destroyCurrentE2EESession();
      this.updateVerification({ status: 'failed', errorMessage: reason });
      this.updateDiagnostics({ e2eeStatus: 'failed', lastError: reason });
      signalingClient.reportSecurityEvent('encryption_failure', reason);
      this.callbacks.onSecurityWarning?.('Key verification mismatch', reason);
      return;
    }

    this.peerConfirmedKey = true;
    const nextStatus = this.peerVerification.identityChangedWarning
      ? 'identity_changed'
      : this.peerVerification.peerTrust === 'trusted'
        ? 'encrypted_verified'
        : 'encrypted_unverified';

    this.updateVerification({
      status: nextStatus,
      dtlsVerified: true,
    });
    this.updateDiagnostics({
      e2eeStatus: nextStatus,
      dtlsVerified: true,
      e2eeSessionKeyId: this.e2eeSession.sessionKeyId,
    });

    if (this.isDataChannelOpen() && this.isE2EEReadyForTransfer()) {
      void this.onChannelReopened();
    }
  }
}
