import { io, type Socket } from 'socket.io-client';
import type {
  ActiveRoom,
  IceConfiguration,
  IncomingPairingRequest,
  LocalDeviceProfile,
  OnlineDevice,
  WebRTCSignalMessage,
} from '../types/transfer';

const RECONNECT_TOKEN_STORAGE_KEY = 'bf-transfer-session-token';
const SESSION_AUTH_STORAGE_KEY = 'bf-transfer-session-auth';

export interface RegisterAck {
  ok: boolean;
  device: OnlineDevice;
  reconnectToken: string;
  sessionAuthToken?: string;
  isReconnected: boolean;
  iceConfig: IceConfiguration;
  onlineDevices: OnlineDevice[];
}

export interface RoomActionAck {
  ok: boolean;
  message?: string;
  room?: ActiveRoom;
  qrPayload?: string;
  qrTokenExpiresAt?: number;
}

export interface ValidateRoomAck {
  ok: boolean;
  message?: string;
  roomId?: string;
  qrToken?: string;
  qrTokenExpiresAt?: number;
  pairingCode?: string;
  hostName?: string;
  memberCount?: number;
  expiresAt?: number;
}

export interface JoinRequestAck {
  ok: boolean;
  message?: string;
  requestId?: string;
  roomId?: string;
  remainingAttempts?: number;
}

export interface SignalingHandlers {
  onConnect?: () => void;
  onDisconnect?: (reason: string) => void;
  onReconnecting?: () => void;
  onDevicesUpdated?: (devices: OnlineDevice[]) => void;
  onRoomUpdated?: (room: ActiveRoom) => void;
  onRoomClosed?: (payload: { roomId: string; reason: string }) => void;
  onRoomExpired?: (payload: { roomId: string; reason: string }) => void;
  onRoomCodeStatus?: (payload: { roomId: string; locked: boolean }) => void;
  onQrRefreshed?: (payload: {
    roomId: string;
    qrPayload: string;
    qrTokenExpiresAt: number;
  }) => void;
  onSessionRevoked?: (payload: {
    roomId: string;
    revokedByDeviceId: string;
    reason: string;
  }) => void;
  onPairingRequest?: (request: IncomingPairingRequest) => void;
  onPairingApproved?: (payload: { requestId: string; room: ActiveRoom }) => void;
  onPairingRejected?: (payload: { requestId: string; roomId: string; reason: string }) => void;
  onWebRTCSignal?: (signal: WebRTCSignalMessage) => void;
  onTurnBandwidthAlert?: (payload: {
    totalRelayBytes: number;
    thresholdBytes: number;
    message: string;
  }) => void;
  onSignalingError?: (message: string) => void;
}

export class SignalingClient {
  private socket: Socket | null = null;
  private handlers: SignalingHandlers = {};
  private baseHttpUrl = '';
  private heartbeatId: number | null = null;

  connect(profile: LocalDeviceProfile, handlers: SignalingHandlers): Socket {
    this.handlers = handlers;

    if (this.socket) {
      return this.socket;
    }

    const configuredUrl = (import.meta.env.VITE_SIGNALING_URL || '').trim();
    const targetUrl = configuredUrl || window.location.origin;
    this.baseHttpUrl = targetUrl.replace(/\/+$/, '');

    const socket = io(targetUrl, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
    });

    this.socket = socket;

    const registerCurrentDevice = () => {
      const savedToken = window.sessionStorage.getItem(RECONNECT_TOKEN_STORAGE_KEY);
      socket.emit(
        'device:register',
        {
          preferredName: profile.name,
          deviceType: profile.type,
          osLabel: profile.osLabel,
          browserLabel: profile.browserLabel,
          reconnectToken: savedToken || undefined,
        },
        (ack: RegisterAck) => {
          if (ack?.ok && ack.reconnectToken) {
            window.sessionStorage.setItem(RECONNECT_TOKEN_STORAGE_KEY, ack.reconnectToken);
          }
          if (ack?.ok && ack.sessionAuthToken) {
            window.sessionStorage.setItem(SESSION_AUTH_STORAGE_KEY, ack.sessionAuthToken);
          }
        }
      );
    };

    const startHeartbeat = () => {
      if (this.heartbeatId !== null) {
        window.clearInterval(this.heartbeatId);
      }
      this.heartbeatId = window.setInterval(() => {
        if (this.socket?.connected) {
          this.socket.emit('device:heartbeat', {});
        }
      }, 30_000);
    };

    const stopHeartbeat = () => {
      if (this.heartbeatId !== null) {
        window.clearInterval(this.heartbeatId);
        this.heartbeatId = null;
      }
    };

    socket.on('connect', () => {
      this.handlers.onConnect?.();
      registerCurrentDevice();
      startHeartbeat();
    });

    socket.io.on('reconnect_attempt', () => {
      this.handlers.onReconnecting?.();
    });

    socket.on('disconnect', (reason) => {
      stopHeartbeat();
      this.handlers.onDisconnect?.(reason);
    });

    socket.on('devices:updated', (payload: { devices: OnlineDevice[] }) => {
      if (Array.isArray(payload?.devices)) {
        this.handlers.onDevicesUpdated?.(payload.devices);
      }
    });

    socket.on('room:updated', (payload: { room: ActiveRoom }) => {
      if (payload?.room) {
        this.handlers.onRoomUpdated?.(payload.room);
      }
    });

    socket.on('room:closed', (payload: { roomId: string; reason: string }) => {
      this.handlers.onRoomClosed?.(payload);
    });

    socket.on('room:expired', (payload: { roomId: string; reason: string }) => {
      this.handlers.onRoomExpired?.(payload);
    });

    socket.on('room:code_status', (payload: { roomId: string; locked: boolean }) => {
      this.handlers.onRoomCodeStatus?.(payload);
    });

    socket.on(
      'room:qr_refreshed',
      (payload: { roomId: string; qrPayload: string; qrTokenExpiresAt: number }) => {
        this.handlers.onQrRefreshed?.(payload);
      }
    );

    socket.on(
      'session:revoked',
      (payload: { roomId: string; revokedByDeviceId: string; reason: string }) => {
        this.handlers.onSessionRevoked?.(payload);
      }
    );

    socket.on('pairing:request', (request: IncomingPairingRequest) => {
      this.handlers.onPairingRequest?.(request);
    });

    socket.on('pairing:approved', (payload: { requestId: string; room: ActiveRoom }) => {
      this.handlers.onPairingApproved?.(payload);
    });

    socket.on(
      'pairing:rejected',
      (payload: { requestId: string; roomId: string; reason: string }) => {
        this.handlers.onPairingRejected?.(payload);
      }
    );

    socket.on('webrtc:signal', (signal: WebRTCSignalMessage) => {
      this.handlers.onWebRTCSignal?.(signal);
    });

    socket.on(
      'turn:bandwidth_alert',
      (payload: {
        totalRelayBytes: number;
        thresholdBytes: number;
        message: string;
      }) => {
        this.handlers.onTurnBandwidthAlert?.(payload);
      }
    );

    socket.on('signaling:error', (payload: { message?: string }) => {
      if (payload?.message) {
        this.handlers.onSignalingError?.(payload.message);
      }
    });

    return socket;
  }

  getSocket(): Socket | null {
    return this.socket;
  }

  updateHandlers(handlers: SignalingHandlers): void {
    this.handlers = handlers;
  }

  renameDevice(name: string): Promise<{ ok: boolean; device?: OnlineDevice; message?: string }> {
    return this.emitWithAck('device:rename', { name });
  }

  createRoom(): Promise<RoomActionAck> {
    return this.emitWithAck('room:create', {});
  }

  validateRoom(payload: {
    roomId?: string;
    pairingCode?: string;
    qrRaw?: string;
  }): Promise<ValidateRoomAck> {
    return this.emitWithAck('room:validate', payload);
  }

  requestJoinRoom(payload: {
    roomId: string;
    pairingCode?: string;
    qrToken?: string;
    method: 'code' | 'qr';
  }): Promise<JoinRequestAck> {
    return this.emitWithAck('room:join_request', payload);
  }

  requestDirectPair(targetDeviceId: string): Promise<JoinRequestAck> {
    return this.emitWithAck('pairing:direct_request', { targetDeviceId });
  }

  respondToPairing(
    requestId: string,
    decision: 'accepted' | 'rejected'
  ): Promise<{ ok: boolean; decision?: string; room?: ActiveRoom; message?: string }> {
    return this.emitWithAck('pairing:respond', { requestId, decision });
  }

  rotatePairingCode(): Promise<RoomActionAck> {
    return this.emitWithAck('room:rotate_code', {});
  }

  refreshQrToken(): Promise<RoomActionAck> {
    return this.emitWithAck('room:refresh_qr', {});
  }

  async revokeSession(
    reason?: string
  ): Promise<{ ok: boolean; sessionAuthToken?: string; reason?: string }> {
    const res = await this.emitWithAck<{
      ok: boolean;
      sessionAuthToken?: string;
      reason?: string;
    }>('session:revoke', { reason });
    if (res?.ok && res.sessionAuthToken && typeof window !== 'undefined') {
      window.sessionStorage.setItem(SESSION_AUTH_STORAGE_KEY, res.sessionAuthToken);
    }
    return res;
  }

  reportSecurityEvent(
    type: 'encryption_failure' | 'integrity_failure' | 'identity_mismatch',
    message: string
  ): void {
    if (!this.socket?.connected) return;
    this.socket.emit('security:report_event', { type, message });
  }

  leaveRoom(): Promise<{ ok: boolean }> {
    return this.emitWithAck('room:leave', {});
  }

  sendWebRTCSignal(payload: {
    targetDeviceId: string;
    roomId: string;
    signalType:
      | 'offer'
      | 'answer'
      | 'ice-candidate'
      | 'ice-restart'
      | 'bye'
      | 'e2ee-hello'
      | 'e2ee-confirm';
    payload: unknown;
  }): Promise<{ ok: boolean; message?: string }> {
    return this.emitWithAck('webrtc:signal', payload);
  }

  async requestTurnCredentials(roomId?: string): Promise<IceConfiguration | null> {
    if (this.socket?.connected) {
      const ack = await this.emitWithAck<{
        ok: boolean;
        iceConfig?: IceConfiguration;
      }>('turn:refresh_credentials', roomId ? { roomId } : {});
      if (ack?.ok && ack.iceConfig) {
        return ack.iceConfig;
      }
    }

    const token = window.sessionStorage.getItem(SESSION_AUTH_STORAGE_KEY);
    if (!token || !this.baseHttpUrl) return null;

    try {
      const res = await fetch(`${this.baseHttpUrl}/api/turn-credentials`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(roomId ? { roomId } : {}),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        ok?: boolean;
        iceServers?: IceConfiguration['iceServers'];
        turnConfigured?: boolean;
        turnAuthMode?: IceConfiguration['turnAuthMode'];
        protocols?: IceConfiguration['protocols'];
        realm?: string;
        expiresAt?: number | null;
        ttlSeconds?: number | null;
        turnNote?: string;
      };
      if (!data.ok || !Array.isArray(data.iceServers)) return null;
      return {
        iceServers: data.iceServers,
        turnConfigured: Boolean(data.turnConfigured),
        turnAuthMode: data.turnAuthMode,
        protocols: data.protocols,
        realm: data.realm,
        expiresAt: data.expiresAt ?? null,
        ttlSeconds: data.ttlSeconds ?? null,
        turnNote: data.turnNote || 'TURN credentials refreshed.',
      };
    } catch {
      return null;
    }
  }

  reportTurnUsage(payload: {
    roomId?: string;
    relayBytesDelta?: number;
    relayProtocol?: 'udp' | 'tcp' | 'tls' | null;
    failedAllocation?: boolean;
    failureReason?: string;
    active?: boolean;
  }): void {
    if (!this.socket?.connected) return;
    this.socket.emit('turn:report_usage', payload);
  }

  disconnect(): void {
    if (this.heartbeatId !== null) {
      window.clearInterval(this.heartbeatId);
      this.heartbeatId = null;
    }
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
    }
  }

  private emitWithAck<T>(event: string, payload: unknown): Promise<T> {
    return new Promise((resolve) => {
      if (!this.socket || !this.socket.connected) {
        resolve({
          ok: false,
          message: 'Signaling server is not connected. Reconnecting...',
        } as T);
        return;
      }
      this.socket.emit(event, payload, (ack: T) => {
        resolve(ack);
      });
    });
  }
}

export const signalingClient = new SignalingClient();
