import crypto from 'node:crypto';
import type { DeviceCategory } from './validation.ts';
import { sanitizeDeviceName, sanitizeDeviceType } from './validation.ts';

export interface PublicDevice {
  deviceId: string;
  name: string;
  deviceType: DeviceCategory;
  status: 'online' | 'offline';
  currentRoomId: string | null;
  connectedAt: number;
  lastSeenAt: number;
}

interface InternalDeviceRecord extends PublicDevice {
  socketId: string;
  reconnectToken: string;
  sessionAuthToken: string;
}

const ADJECTIVES = [
  'Swift',
  'Cobalt',
  'Silver',
  'Nordic',
  'Bright',
  'Vertex',
  'Clear',
  'Signal',
];

export function generateReadableDeviceName(
  deviceType: DeviceCategory,
  osHint?: string,
  browserHint?: string
): string {
  const adj = ADJECTIVES[crypto.randomInt(0, ADJECTIVES.length)];
  const suffix = crypto.randomInt(10, 99);
  const cleanOs = sanitizeDeviceName(osHint);
  const cleanBrowser = sanitizeDeviceName(browserHint);

  if (cleanBrowser && cleanOs) {
    return `${cleanBrowser} on ${cleanOs} (${suffix})`;
  }
  const typeLabel =
    deviceType === 'mobile'
      ? 'Mobile'
      : deviceType === 'tablet'
        ? 'Tablet'
        : 'Desktop';
  return `${adj} ${typeLabel} ${suffix}`;
}

export class DeviceRegistry {
  private readonly byDeviceId = new Map<string, InternalDeviceRecord>();
  private readonly bySocketId = new Map<string, string>();
  private readonly byToken = new Map<string, string>();
  private readonly bySessionAuthToken = new Map<string, string>();

  registerDevice(params: {
    socketId: string;
    preferredName?: unknown;
    deviceType?: unknown;
    osHint?: string;
    browserHint?: string;
    reconnectToken?: unknown;
  }): {
    device: PublicDevice;
    reconnectToken: string;
    sessionAuthToken: string;
    isReconnected: boolean;
  } {
    const now = Date.now();
    const deviceType = sanitizeDeviceType(params.deviceType);

    // Check if client presented a valid existing reconnect token
    if (
      typeof params.reconnectToken === 'string' &&
      this.byToken.has(params.reconnectToken)
    ) {
      const existingId = this.byToken.get(params.reconnectToken)!;
      const existing = this.byDeviceId.get(existingId);
      if (existing) {
        // Rebind new socket to existing device identity
        if (existing.socketId && existing.socketId !== params.socketId) {
          this.bySocketId.delete(existing.socketId);
        }
        existing.socketId = params.socketId;
        existing.status = 'online';
        existing.lastSeenAt = now;
        existing.deviceType = deviceType;

        const cleanPreferred = sanitizeDeviceName(params.preferredName);
        if (cleanPreferred) {
          existing.name = cleanPreferred;
        }

        this.bySocketId.set(params.socketId, existing.deviceId);
        return {
          device: this.toPublic(existing),
          reconnectToken: existing.reconnectToken,
          sessionAuthToken: existing.sessionAuthToken,
          isReconnected: true,
        };
      }
    }

    const deviceId = `dev-${crypto.randomUUID().slice(0, 12)}`;
    const reconnectToken = crypto.randomBytes(24).toString('hex');
    const sessionAuthToken = crypto.randomBytes(24).toString('hex');
    const cleanPreferred = sanitizeDeviceName(params.preferredName);
    const name =
      cleanPreferred ||
      generateReadableDeviceName(deviceType, params.osHint, params.browserHint);

    const record: InternalDeviceRecord = {
      deviceId,
      name,
      deviceType,
      status: 'online',
      currentRoomId: null,
      connectedAt: now,
      lastSeenAt: now,
      socketId: params.socketId,
      reconnectToken,
      sessionAuthToken,
    };

    this.byDeviceId.set(deviceId, record);
    this.bySocketId.set(params.socketId, deviceId);
    this.byToken.set(reconnectToken, deviceId);
    this.bySessionAuthToken.set(sessionAuthToken, deviceId);

    return {
      device: this.toPublic(record),
      reconnectToken,
      sessionAuthToken,
      isReconnected: false,
    };
  }

  renameDevice(socketId: string, newName: unknown): PublicDevice | null {
    const record = this.getInternalBySocket(socketId);
    if (!record) return null;
    const clean = sanitizeDeviceName(newName);
    if (!clean) return null;
    record.name = clean;
    record.lastSeenAt = Date.now();
    return this.toPublic(record);
  }

  setDeviceRoom(deviceId: string, roomId: string | null): PublicDevice | null {
    const record = this.byDeviceId.get(deviceId);
    if (!record) return null;
    record.currentRoomId = roomId;
    record.lastSeenAt = Date.now();
    return this.toPublic(record);
  }

  getBySocketId(socketId: string): PublicDevice | null {
    const record = this.getInternalBySocket(socketId);
    return record ? this.toPublic(record) : null;
  }

  getByDeviceId(deviceId: string): PublicDevice | null {
    const record = this.byDeviceId.get(deviceId);
    return record ? this.toPublic(record) : null;
  }

  getSocketId(deviceId: string): string | null {
    const record = this.byDeviceId.get(deviceId);
    return record && record.status === 'online' ? record.socketId : null;
  }

  disconnectBySocket(socketId: string): PublicDevice | null {
    const deviceId = this.bySocketId.get(socketId);
    if (!deviceId) return null;
    this.bySocketId.delete(socketId);

    const record = this.byDeviceId.get(deviceId);
    if (!record) return null;

    record.status = 'offline';
    record.currentRoomId = null;
    record.lastSeenAt = Date.now();

    return this.toPublic(record);
  }

  touchHeartbeat(socketId: string): PublicDevice | null {
    const record = this.getInternalBySocket(socketId);
    if (!record) return null;
    record.lastSeenAt = Date.now();
    return this.toPublic(record);
  }

  getDeviceBySessionToken(token: unknown): PublicDevice | null {
    if (typeof token !== 'string' || !token) return null;
    const deviceId = this.bySessionAuthToken.get(token);
    if (!deviceId) return null;
    const record = this.byDeviceId.get(deviceId);
    return record && record.status === 'online' ? this.toPublic(record) : null;
  }

  rotateSessionAuthToken(deviceId: string): string | null {
    const record = this.byDeviceId.get(deviceId);
    if (!record) return null;
    this.bySessionAuthToken.delete(record.sessionAuthToken);
    const nextToken = crypto.randomBytes(24).toString('hex');
    record.sessionAuthToken = nextToken;
    this.bySessionAuthToken.set(nextToken, deviceId);
    return nextToken;
  }

  sweepStaleOfflineDevices(maxOfflineMs = 60_000): void {
    const now = Date.now();
    for (const [deviceId, record] of this.byDeviceId.entries()) {
      if (record.status === 'offline' && now - record.lastSeenAt > maxOfflineMs) {
        this.byDeviceId.delete(deviceId);
        this.byToken.delete(record.reconnectToken);
        this.bySessionAuthToken.delete(record.sessionAuthToken);
      }
    }
  }

  listOnlineDevices(): PublicDevice[] {
    const list: PublicDevice[] = [];
    for (const record of this.byDeviceId.values()) {
      if (record.status === 'online') {
        list.push(this.toPublic(record));
      }
    }
    return list.sort((a, b) => b.connectedAt - a.connectedAt);
  }

  private getInternalBySocket(socketId: string): InternalDeviceRecord | null {
    const deviceId = this.bySocketId.get(socketId);
    if (!deviceId) return null;
    return this.byDeviceId.get(deviceId) ?? null;
  }

  private toPublic(record: InternalDeviceRecord): PublicDevice {
    return {
      deviceId: record.deviceId,
      name: record.name,
      deviceType: record.deviceType,
      status: record.status,
      currentRoomId: record.currentRoomId,
      connectedAt: record.connectedAt,
      lastSeenAt: record.lastSeenAt,
    };
  }
}
