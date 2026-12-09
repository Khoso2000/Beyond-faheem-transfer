import crypto from 'node:crypto';
import type { ServerConfig } from './config.ts';

export type IceProtocol = 'udp' | 'tcp' | 'tls';

export interface IceServerEntry {
  urls: string;
  username?: string;
  credential?: string;
}

export interface EphemeralIceBundle {
  iceServers: IceServerEntry[];
  turnConfigured: boolean;
  turnAuthMode: 'ephemeral-hmac' | 'static-legacy' | 'none';
  protocols: IceProtocol[];
  realm: string;
  expiresAt: number | null;
  ttlSeconds: number | null;
  turnNote: string;
}

export function detectTurnProtocol(url: string): IceProtocol {
  const lower = url.toLowerCase();
  if (lower.startsWith('turns:') || lower.includes('transport=tls')) {
    return 'tls';
  }
  if (lower.includes('transport=tcp')) {
    return 'tcp';
  }
  return 'udp';
}

/**
 * Generates coturn-compatible TURN REST API time-limited credentials:
 *   username = "<unixExpirySeconds>:<subjectId>"
 *   credential = base64(HMAC-SHA1(sharedSecret, username))
 *
 * Compatible with coturn's `use-auth-secret` and `static-auth-secret`.
 * The shared secret NEVER leaves the backend.
 */
export function generateTurnRestCredentials(params: {
  sharedSecret: string;
  ttlSeconds: number;
  subjectId: string;
  nowMs?: number;
}): {
  username: string;
  credential: string;
  expiresAt: number;
  ttlSeconds: number;
} {
  const nowMs = params.nowMs ?? Date.now();
  const safeTtl = Math.min(86_400, Math.max(60, Math.floor(params.ttlSeconds)));
  const expiryUnixSec = Math.floor(nowMs / 1000) + safeTtl;
  const cleanSubject =
    params.subjectId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'peer';
  const nonce = crypto.randomBytes(4).toString('hex');
  const username = `${expiryUnixSec}:${cleanSubject}-${nonce}`;
  const credential = crypto
    .createHmac('sha1', params.sharedSecret)
    .update(username)
    .digest('base64');

  return {
    username,
    credential,
    expiresAt: expiryUnixSec * 1000,
    ttlSeconds: safeTtl,
  };
}

export function verifyTurnRestCredential(params: {
  sharedSecret: string;
  username: string;
  credential: string;
  nowMs?: number;
}): { valid: boolean; expired: boolean } {
  const colonIdx = params.username.indexOf(':');
  if (colonIdx <= 0) {
    return { valid: false, expired: false };
  }
  const expirySec = Number.parseInt(params.username.slice(0, colonIdx), 10);
  if (!Number.isFinite(expirySec)) {
    return { valid: false, expired: false };
  }
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  if (nowSec > expirySec) {
    return { valid: false, expired: true };
  }

  const expected = crypto
    .createHmac('sha1', params.sharedSecret)
    .update(params.username)
    .digest('base64');

  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(params.credential, 'utf8');
  if (a.length !== b.length) {
    return { valid: false, expired: false };
  }
  return {
    valid: crypto.timingSafeEqual(a, b),
    expired: false,
  };
}

export function buildIceBundle(
  config: ServerConfig,
  subjectId: string,
  options?: { includeTurnCredentials?: boolean }
): EphemeralIceBundle {
  const iceServers: IceServerEntry[] = config.stunServers.map((urls) => ({
    urls,
  }));
  const includeTurn = options?.includeTurnCredentials !== false;
  const protocols = Array.from(
    new Set(config.turnServerUrls.map((u) => detectTurnProtocol(u)))
  );

  if (!config.turnConfigured || config.turnServerUrls.length === 0) {
    return {
      iceServers,
      turnConfigured: false,
      turnAuthMode: 'none',
      protocols: [],
      realm: config.turnRealm,
      expiresAt: null,
      ttlSeconds: null,
      turnNote:
        'STUN servers configured for direct NAT traversal. Configure TURN_SERVER_URLS and TURN_SHARED_SECRET for strict firewall relay fallback.',
    };
  }

  if (config.turnAuthMode === 'ephemeral-hmac' && config.turnSharedSecret) {
    if (!includeTurn) {
      return {
        iceServers,
        turnConfigured: true,
        turnAuthMode: 'ephemeral-hmac',
        protocols,
        realm: config.turnRealm,
        expiresAt: null,
        ttlSeconds: config.turnCredentialTtlSeconds,
        turnNote:
          'TURN relay active with ephemeral HMAC-SHA1 credentials (issued to authenticated sessions).',
      };
    }

    const creds = generateTurnRestCredentials({
      sharedSecret: config.turnSharedSecret,
      ttlSeconds: config.turnCredentialTtlSeconds,
      subjectId,
    });

    for (const turnUrl of config.turnServerUrls) {
      iceServers.push({
        urls: turnUrl,
        username: creds.username,
        credential: creds.credential,
      });
    }

    return {
      iceServers,
      turnConfigured: true,
      turnAuthMode: 'ephemeral-hmac',
      protocols,
      realm: config.turnRealm,
      expiresAt: creds.expiresAt,
      ttlSeconds: creds.ttlSeconds,
      turnNote: `STUN + coturn TURN relay configured (${protocols.join('/').toUpperCase()}) with ${creds.ttlSeconds}s ephemeral credentials.`,
    };
  }

  // Legacy static fallback (if explicitly provided without shared secret)
  if (
    includeTurn &&
    config.legacyTurnUsername &&
    config.legacyTurnCredential
  ) {
    for (const turnUrl of config.turnServerUrls) {
      iceServers.push({
        urls: turnUrl,
        username: config.legacyTurnUsername,
        credential: config.legacyTurnCredential,
      });
    }
    return {
      iceServers,
      turnConfigured: true,
      turnAuthMode: 'static-legacy',
      protocols,
      realm: config.turnRealm,
      expiresAt: null,
      ttlSeconds: null,
      turnNote:
        'STUN + TURN configured using static credentials (recommend switching to TURN_SHARED_SECRET for production).',
    };
  }

  return {
    iceServers,
    turnConfigured: false,
    turnAuthMode: 'none',
    protocols: [],
    realm: config.turnRealm,
    expiresAt: null,
    ttlSeconds: null,
    turnNote:
      'TURN URLs configured without credentials. Set TURN_SHARED_SECRET to enable authenticated relay.',
  };
}

interface ActiveRelaySession {
  key: string;
  deviceId: string;
  roomId: string;
  protocol: IceProtocol;
  bytesReported: number;
  lastUpdatedAt: number;
}

interface RelaySample {
  ts: number;
  bytes: number;
}

export interface TurnMonitorSnapshot {
  activeRelaySessions: number;
  totalRelayBytes: number;
  estimatedRelayRateBps: number;
  failedAllocations: number;
  credentialsIssued: number;
  suspiciousActivityEvents: number;
  bandwidthAlertThresholdBytes: number;
  bandwidthAlertTriggered: boolean;
  lastFailureReason: string | null;
  lastFailureAt: number | null;
}

export class TurnRelayMonitor {
  private readonly sessions = new Map<string, ActiveRelaySession>();
  private readonly samples: RelaySample[] = [];
  private readonly credHistoryByDevice = new Map<string, number[]>();
  private readonly alertThresholdBytes: number;
  private readonly maxCredsPerMinute: number;

  private totalRelayBytes = 0;
  private failedAllocations = 0;
  private credentialsIssued = 0;
  private suspiciousActivityEvents = 0;
  private lastFailureReason: string | null = null;
  private lastFailureAt: number | null = null;
  private alertEmittedForCurrentThreshold = false;

  constructor(params: {
    bandwidthAlertThresholdBytes: number;
    maxCredentialsPerMinute?: number;
  }) {
    this.alertThresholdBytes = params.bandwidthAlertThresholdBytes;
    this.maxCredsPerMinute = params.maxCredentialsPerMinute ?? 12;
  }

  recordCredentialIssued(deviceId: string): {
    allowed: boolean;
    suspicious: boolean;
    reason?: string;
  } {
    const now = Date.now();
    const cutoff = now - 60_000;
    const list = (this.credHistoryByDevice.get(deviceId) ?? []).filter(
      (t) => t >= cutoff
    );
    list.push(now);
    this.credHistoryByDevice.set(deviceId, list);

    if (list.length > this.maxCredsPerMinute) {
      this.suspiciousActivityEvents += 1;
      return {
        allowed: false,
        suspicious: true,
        reason:
          'Excessive TURN credential issuance rate detected for this session.',
      };
    }

    this.credentialsIssued += 1;
    return { allowed: true, suspicious: false };
  }

  recordRelayUsage(params: {
    deviceId: string;
    roomId: string;
    relayBytesDelta: number;
    protocol?: IceProtocol;
    active?: boolean;
  }): { bandwidthAlertJustTriggered: boolean; snapshot: TurnMonitorSnapshot } {
    const now = Date.now();
    const key = `${params.roomId}:${params.deviceId}`;
    const safeDelta =
      Number.isFinite(params.relayBytesDelta) && params.relayBytesDelta > 0
        ? Math.min(params.relayBytesDelta, 512 * 1024 * 1024)
        : 0;

    if (params.active === false) {
      this.sessions.delete(key);
    } else {
      const existing = this.sessions.get(key);
      if (existing) {
        existing.bytesReported += safeDelta;
        existing.lastUpdatedAt = now;
        if (params.protocol) existing.protocol = params.protocol;
      } else {
        this.sessions.set(key, {
          key,
          deviceId: params.deviceId,
          roomId: params.roomId,
          protocol: params.protocol ?? 'udp',
          bytesReported: safeDelta,
          lastUpdatedAt: now,
        });
      }
    }

    if (safeDelta > 0) {
      this.totalRelayBytes += safeDelta;
      this.samples.push({ ts: now, bytes: safeDelta });
    }

    this.pruneSamples(now);

    const triggeredNow =
      !this.alertEmittedForCurrentThreshold &&
      this.totalRelayBytes >= this.alertThresholdBytes;
    if (triggeredNow) {
      this.alertEmittedForCurrentThreshold = true;
    }

    return {
      bandwidthAlertJustTriggered: triggeredNow,
      snapshot: this.getSnapshot(),
    };
  }

  recordRelayFailure(deviceId: string, roomId: string, reason: string): void {
    this.failedAllocations += 1;
    this.lastFailureReason = reason.slice(0, 200);
    this.lastFailureAt = Date.now();
    this.sessions.delete(`${roomId}:${deviceId}`);
  }

  clearDeviceSessions(deviceId: string): void {
    for (const [key, session] of Array.from(this.sessions.entries())) {
      if (session.deviceId === deviceId) {
        this.sessions.delete(key);
      }
    }
  }

  sweepStale(maxIdleMs = 120_000): void {
    const now = Date.now();
    for (const [key, session] of Array.from(this.sessions.entries())) {
      if (now - session.lastUpdatedAt > maxIdleMs) {
        this.sessions.delete(key);
      }
    }
    const cutoff = now - 60_000;
    for (const [devId, timestamps] of Array.from(
      this.credHistoryByDevice.entries()
    )) {
      const filtered = timestamps.filter((t) => t >= cutoff);
      if (filtered.length === 0) {
        this.credHistoryByDevice.delete(devId);
      } else {
        this.credHistoryByDevice.set(devId, filtered);
      }
    }
    this.pruneSamples(now);
  }

  getSnapshot(): TurnMonitorSnapshot {
    const now = Date.now();
    this.pruneSamples(now);
    const windowBytes = this.samples.reduce((sum, s) => sum + s.bytes, 0);
    // Rate over 30-second sliding window
    const estimatedRelayRateBps = Math.round(windowBytes / 30);

    return {
      activeRelaySessions: this.sessions.size,
      totalRelayBytes: this.totalRelayBytes,
      estimatedRelayRateBps,
      failedAllocations: this.failedAllocations,
      credentialsIssued: this.credentialsIssued,
      suspiciousActivityEvents: this.suspiciousActivityEvents,
      bandwidthAlertThresholdBytes: this.alertThresholdBytes,
      bandwidthAlertTriggered:
        this.totalRelayBytes >= this.alertThresholdBytes,
      lastFailureReason: this.lastFailureReason,
      lastFailureAt: this.lastFailureAt,
    };
  }

  private pruneSamples(now: number): void {
    const cutoff = now - 30_000;
    while (this.samples.length > 0 && this.samples[0].ts < cutoff) {
      this.samples.shift();
    }
  }
}
