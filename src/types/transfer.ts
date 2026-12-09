export type ThemeMode = 'dark' | 'light';

export type WorkspaceTab = 'send' | 'receive';

export type FileCategory = 'image' | 'video' | 'document' | 'archive' | 'other';

export interface QueuedFile {
  id: string;
  file: File;
  name: string;
  relativePath?: string;
  folderName?: string;
  dedupeKey?: string;
  size: number;
  type: string;
  category: FileCategory;
  previewUrl?: string;
  addedAt: number;
}

export type TransferStatus =
  | 'waiting'
  | 'connecting'
  | 'connected'
  | 'transferring'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface TransferItem {
  id: string;
  transferSeq?: number;
  transferKey?: string;
  fileName: string;
  relativePath?: string;
  folderName?: string;
  previewUrl?: string;
  fileSize: number;
  fileType: string;
  category: FileCategory;
  direction: 'outgoing' | 'incoming';
  senderName: string;
  receiverName: string;
  bytesSent: number;
  bytesReceived: number;
  progressPercent: number;
  currentSpeedBps: number;
  averageSpeedBps: number;
  etaSeconds: number | null;
  status: TransferStatus;
  paused: boolean;
  pausedByNetwork?: boolean;
  resumable?: boolean;
  canRetry?: boolean;
  verifiedChunks?: number;
  totalChunks?: number;
  chunkSize?: number;
  roomCode: string;
  sha256?: string;
  integrityVerified?: boolean;
  e2eeEncrypted?: boolean;
  peerVerified?: boolean;
  errorMessage?: string;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
}

export interface ReceivedFileItem {
  id: string;
  fileName: string;
  relativePath?: string;
  folderName?: string;
  fileSize: number;
  mimeType: string;
  category: FileCategory;
  blobUrl: string;
  blob?: Blob;
  sha256: string;
  integrityVerified: boolean;
  e2eeEncrypted?: boolean;
  peerVerified?: boolean;
  senderName: string;
  roomCode: string;
  receivedAt: number;
}

export interface TransferHistoryEntry {
  id: string;
  fileName: string;
  relativePath?: string;
  fileSize: number;
  direction: 'outgoing' | 'incoming';
  timestamp: number;
  deviceName: string;
  durationMs: number;
  status: 'completed' | 'failed' | 'cancelled';
  integrityVerified: boolean;
  e2eeEncrypted?: boolean;
  sha256?: string;
  errorMessage?: string;
}

export type DeviceCategory = 'desktop' | 'tablet' | 'mobile';

export interface LocalDeviceProfile {
  name: string;
  type: DeviceCategory;
  osLabel: string;
  browserLabel: string;
}

export type ConnectionStage =
  | 'local_ready'
  | 'awaiting_signaling'
  | 'channel_standby';

export interface PeerConnectionState {
  stage: ConnectionStage;
  roomCode: string;
  securityCode: string;
  remoteDeviceName: string | null;
  isLiveDiscoveryEnabled: boolean;
}

export type ToastVariant = 'info' | 'success' | 'warning' | 'error';

export interface ToastNotification {
  id: string;
  title: string;
  description?: string;
  variant: ToastVariant;
}

/* Phase 2 Real-Time Discovery & Signaling Types */

export type SignalingStatus =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected';

export interface OnlineDevice {
  deviceId: string;
  name: string;
  deviceType: DeviceCategory;
  status: 'online' | 'offline';
  currentRoomId: string | null;
  connectedAt: number;
  lastSeenAt: number;
}

export interface RoomMember extends OnlineDevice {
  role: 'host' | 'peer';
  joinedAt: number;
}

export interface ActiveRoom {
  roomId: string;
  hostDeviceId: string;
  members: RoomMember[];
  createdAt: number;
  expiresAt: number;
  pairingCode?: string;
  pairingCodeExpiresAt?: number;
  pairingCodeLocked?: boolean;
  qrTokenExpiresAt?: number;
}

export interface IncomingPairingRequest {
  requestId: string;
  roomId: string;
  requester: OnlineDevice;
  method: 'code' | 'qr' | 'direct';
  expiresAt: number;
}

export interface PendingJoinConfirmation {
  roomId: string;
  pairingCode?: string;
  qrToken?: string;
  hostName: string;
  memberCount: number;
  expiresAt: number;
  source: 'qr' | 'manual';
}

export type IceTransportPolicyMode = 'all' | 'relay';

export type IceRelayProtocol = 'udp' | 'tcp' | 'tls';

export type NetworkQualityRating =
  | 'excellent'
  | 'good'
  | 'fair'
  | 'poor'
  | 'unknown';

export type ConnectionTypeLabel =
  | 'Idle'
  | 'Direct P2P'
  | 'STUN-assisted P2P'
  | 'TURN Relay'
  | 'Unknown';

export interface IceConfiguration {
  iceServers: Array<{
    urls: string;
    username?: string;
    credential?: string;
  }>;
  turnConfigured: boolean;
  turnAuthMode?: 'ephemeral-hmac' | 'static-legacy' | 'none';
  protocols?: IceRelayProtocol[];
  realm?: string;
  expiresAt?: number | null;
  ttlSeconds?: number | null;
  turnNote: string;
}

export type WebRTCSignalType =
  | 'offer'
  | 'answer'
  | 'ice-candidate'
  | 'ice-restart'
  | 'bye'
  | 'e2ee-hello'
  | 'e2ee-confirm';

export interface WebRTCSignalMessage {
  fromDeviceId: string;
  roomId: string;
  signalType: WebRTCSignalType;
  payload: unknown;
}

/* Phase 6 End-to-End Encryption & Peer Verification Types */

export type E2EEStatus =
  | 'idle'
  | 'negotiating'
  | 'encrypted_unverified'
  | 'encrypted_verified'
  | 'identity_changed'
  | 'failed';

export type PeerTrustStatus = 'trusted' | 'unverified' | 'changed';

export interface PeerVerificationState {
  status: E2EEStatus;
  peerTrust: PeerTrustStatus;
  remoteDeviceId: string | null;
  remoteDeviceName: string | null;
  localIdentityFingerprint: string | null;
  remoteIdentityFingerprint: string | null;
  previousTrustedFingerprint: string | null;
  safetyNumber: string | null;
  sessionKeyId: string | null;
  sessionEpoch: string | null;
  identityChangedWarning: boolean;
  dtlsVerified: boolean;
  lastHandshakeAt: number | null;
  errorMessage: string | null;
}

export interface SecurityPrivacySettings {
  requirePeerVerification: boolean;
  inactivityTimeoutMinutes: 5 | 15 | 30;
  saveLocalHistory: boolean;
}

export interface TrustedPeerRecord {
  deviceId: string;
  fingerprint: string;
  label: string;
  verifiedAt: number;
  lastSeenAt: number;
}

/* Phase 3, 4, 5 & 6 WebRTC Connection & Diagnostics Types */

export type CandidateRouteType =
  | 'host'
  | 'srflx'
  | 'prflx'
  | 'relay'
  | 'unknown';

export interface WebRTCDiagnostics {
  peerConnectionState: RTCPeerConnectionState | 'idle';
  iceConnectionState: RTCIceConnectionState | 'idle';
  iceGatheringState: RTCIceGatheringState | 'idle';
  dataChannelState: RTCDataChannelState | 'idle';
  routeType: CandidateRouteType;
  connectionTypeLabel: ConnectionTypeLabel;
  isDirectConnection: boolean;
  relayProtocol: IceRelayProtocol | null;
  selectedPairSummary: string | null;
  roundTripTimeMs: number | null;
  packetLossPercent: number | null;
  availableOutgoingBitrateBps: number | null;
  networkQuality: NetworkQualityRating;
  iceTransportPolicy: IceTransportPolicyMode;
  adaptiveChunkMode: boolean;
  turnFallbackSuggested: boolean;
  relayAllocationFailed: boolean;
  turnCredentialExpiresAt: number | null;
  relayBytesTransferred: number;
  remoteDeviceId: string | null;
  remoteDeviceName: string | null;
  chunkSizeBytes: number;
  speedLimitBps?: number | null;
  concurrencyLimit?: number;
  bufferedAmountBytes?: number;
  e2eeStatus?: E2EEStatus;
  dtlsVerified?: boolean;
  e2eeSessionKeyId?: string | null;
  lastError: string | null;
}
