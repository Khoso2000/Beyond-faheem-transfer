import type {
  IceConfiguration,
  IceTransportPolicyMode,
  PeerConnectionState,
  TransferItem,
} from '../types/transfer';

/**
 * Phase 6 -> Phase 7 Architecture Contract
 * ---------------------------------------
 * Phase 6 implements application-layer End-to-End Encryption & Peer Verification:
 * - Persistent ECDSA P-256 device identity keys + trust-on-first-use fingerprint tracking
 * - Ephemeral ECDH P-256 per-session key exchange + HKDF-SHA-256 transcript-bound derivation
 * - AES-256-GCM authenticated encryption on every file chunk and DataChannel control envelope
 * - Strict anti-replay sequence counters, single-use QR tokens, and inactivity auto-revocation
 *
 * Phase 7 (Upcoming: Production Launch, Turnkey Scalability & Telemetry)
 * plugs into `Phase7ProductionContract`.
 */
export interface PeerTransportAdapter {
  readonly phase: 1 | 2 | 3 | 4 | 5 | 6;
  readonly isSignalingAvailable: boolean;
  createSessionRoom: (roomCode: string, securityCode: string) => PeerConnectionState;
  requestPeerJoin: (roomCode: string, securityCode: string) => {
    accepted: boolean;
    reason: string;
  };
  prepareTransferQueue: (
    files: Array<{ name: string; size: number; type: string }>,
    roomCode: string,
    senderName: string
  ) => TransferItem[];
}

export interface Phase4LargeFileSinkContract {
  supportsStreamingFileWriter: boolean;
  supportsPersistentResume: boolean;
  maxRecommendedBrowserBlobBytes: number;
  createChunkWriter?: (fileName: string, mimeType: string) => Promise<{
    writeChunk: (offset: number, data: Uint8Array) => Promise<void>;
    close: () => Promise<void>;
    abort: () => Promise<void>;
  }>;
}

export interface Phase5GlobalRelayContract {
  turnAuthStrategy: 'static' | 'ephemeral-hmac';
  iceTransportPolicy: IceTransportPolicyMode;
  adaptiveChunkSizing: boolean;
  requestEphemeralIceServers: (roomId?: string) => Promise<IceConfiguration | null>;
}

export interface Phase6SecurityContract {
  applicationLayerE2EE: boolean;
  keyExchangeAlgorithm: 'ECDH-P256-HKDF-SHA256-AES256-GCM';
  identitySignatureAlgorithm: 'ECDSA-P256-SHA256';
  supportsSafetyNumberVerification: boolean;
  supportsSingleUseQrTokens: boolean;
}

export interface Phase7ProductionContract {
  distributedSignalingAdapter: 'in-memory' | 'redis-pubsub';
  multiRegionTurnMesh: boolean;
  automatedSecurityAuditPipeline: boolean;
}

export interface Phase3WebRTCBridge {
  iceConfig: IceConfiguration;
  roomId: string;
  localDeviceId: string;
  remoteDeviceId: string;
  isDataChannelReady: boolean;
}

export const phase6TransportAdapter: PeerTransportAdapter = {
  phase: 6,
  isSignalingAvailable: true,

  createSessionRoom(roomCode, securityCode) {
    return {
      stage: 'channel_standby',
      roomCode,
      securityCode,
      remoteDeviceName: null,
      isLiveDiscoveryEnabled: true,
    };
  },

  requestPeerJoin(roomCode, securityCode) {
    const cleanRoom = roomCode.trim().toUpperCase();
    const cleanCode = securityCode.trim();

    if (!cleanRoom || cleanRoom.length < 6) {
      return {
        accepted: false,
        reason: 'Please enter a valid Room ID (for example, BF-8492-K7A2).',
      };
    }

    if (!/^\d{6}$/.test(cleanCode)) {
      return {
        accepted: false,
        reason: 'Please enter the 6-digit numeric pairing code.',
      };
    }

    return {
      accepted: true,
      reason: 'Submitting pairing request to signaling server.',
    };
  },

  prepareTransferQueue() {
    return [];
  },
};

export const phase5TransportAdapter = phase6TransportAdapter;
export const phase4TransportAdapter = phase6TransportAdapter;
export const phase3TransportAdapter = phase6TransportAdapter;
