import crypto from 'node:crypto';
import type { PublicDevice } from './devices.ts';

export interface PairingCodeRecord {
  code: string;
  roomId: string;
  createdAt: number;
  expiresAt: number;
  failedAttempts: number;
  maxAttempts: number;
  locked: boolean;
}

export interface PairingRequestRecord {
  requestId: string;
  roomId: string;
  hostDeviceId: string;
  requester: PublicDevice;
  method: 'code' | 'qr' | 'direct';
  status: 'pending' | 'accepted' | 'rejected' | 'expired';
  createdAt: number;
  expiresAt: number;
}

export interface QrTokenRecord {
  token: string;
  roomId: string;
  createdAt: number;
  expiresAt: number;
  consumed: boolean;
  consumedByDeviceId?: string;
}

export class PairingManager {
  private readonly codesByRoom = new Map<string, PairingCodeRecord>();
  private readonly qrTokensByRoom = new Map<string, QrTokenRecord>();
  private readonly consumedQrTokens = new Set<string>();
  private readonly requestsById = new Map<string, PairingRequestRecord>();
  private readonly usedExpiredCodes = new Set<string>();
  private readonly codeTtlMs: number;
  private readonly qrTtlMs: number;
  private readonly maxAttempts: number;

  constructor(codeTtlMs: number, maxAttempts: number) {
    this.codeTtlMs = codeTtlMs;
    this.qrTtlMs = Math.min(codeTtlMs, 3 * 60 * 1000); // Single-use QR tokens expire within <= 3 mins
    this.maxAttempts = maxAttempts;
  }

  issueCodeForRoom(roomId: string): PairingCodeRecord {
    const previous = this.codesByRoom.get(roomId);
    if (previous) {
      this.usedExpiredCodes.add(`${roomId}:${previous.code}`);
    }

    const now = Date.now();
    let code = String(crypto.randomInt(100000, 1000000));
    while (this.usedExpiredCodes.has(`${roomId}:${code}`)) {
      code = String(crypto.randomInt(100000, 1000000));
    }

    const record: PairingCodeRecord = {
      code,
      roomId,
      createdAt: now,
      expiresAt: now + this.codeTtlMs,
      failedAttempts: 0,
      maxAttempts: this.maxAttempts,
      locked: false,
    };
    this.codesByRoom.set(roomId, record);
    return { ...record };
  }

  issueQrTokenForRoom(roomId: string): QrTokenRecord {
    const previous = this.qrTokensByRoom.get(roomId);
    if (previous) {
      this.consumedQrTokens.add(`${roomId}:${previous.token}`);
    }

    const now = Date.now();
    const record: QrTokenRecord = {
      token: crypto.randomBytes(24).toString('hex'),
      roomId,
      createdAt: now,
      expiresAt: now + this.qrTtlMs,
      consumed: false,
    };
    this.qrTokensByRoom.set(roomId, record);
    return { ...record };
  }

  getQrTokenForRoom(roomId: string): QrTokenRecord | null {
    const record = this.qrTokensByRoom.get(roomId);
    if (!record) return null;
    return { ...record };
  }

  peekQrToken(
    roomId: string,
    submittedToken: string
  ): { valid: boolean; reason?: string } {
    const record = this.qrTokensByRoom.get(roomId);
    if (!record) {
      return { valid: false, reason: 'Room has no active QR pairing session.' };
    }
    if (this.consumedQrTokens.has(`${roomId}:${submittedToken}`) || record.consumed) {
      return {
        valid: false,
        reason: 'This QR pairing token has already been used. Ask the host to generate a fresh QR code.',
      };
    }
    if (Date.now() > record.expiresAt) {
      this.consumedQrTokens.add(`${roomId}:${record.token}`);
      return {
        valid: false,
        reason: 'This QR pairing token has expired. Ask the host to refresh the QR code.',
      };
    }
    const expectedBuf = Buffer.from(record.token, 'utf8');
    const actualBuf = Buffer.from(submittedToken, 'utf8');
    const match =
      expectedBuf.length === actualBuf.length &&
      crypto.timingSafeEqual(expectedBuf, actualBuf);
    if (!match) {
      return { valid: false, reason: 'Invalid QR pairing token.' };
    }
    return { valid: true };
  }

  consumeQrToken(
    roomId: string,
    submittedToken: string,
    requesterDeviceId: string
  ): { valid: boolean; reason?: string } {
    const check = this.peekQrToken(roomId, submittedToken);
    if (!check.valid) {
      return check;
    }
    const record = this.qrTokensByRoom.get(roomId);
    if (!record) {
      return { valid: false, reason: 'Room has no active QR pairing session.' };
    }
    record.consumed = true;
    record.consumedByDeviceId = requesterDeviceId;
    this.consumedQrTokens.add(`${roomId}:${record.token}`);
    return { valid: true };
  }

  getCodeForRoom(roomId: string): PairingCodeRecord | null {
    const record = this.codesByRoom.get(roomId);
    if (!record) return null;
    if (Date.now() > record.expiresAt) {
      this.usedExpiredCodes.add(`${roomId}:${record.code}`);
      return { ...record };
    }
    return { ...record };
  }

  verifyCode(
    roomId: string,
    submittedCode: string
  ): { valid: boolean; reason?: string; remainingAttempts?: number } {
    const record = this.codesByRoom.get(roomId);
    if (!record) {
      return { valid: false, reason: 'Room has no active pairing code.' };
    }

    if (Date.now() > record.expiresAt) {
      this.usedExpiredCodes.add(`${roomId}:${record.code}`);
      return {
        valid: false,
        reason: 'This 6-digit pairing code has expired. Ask the sender to generate a new code.',
      };
    }

    if (record.locked) {
      return {
        valid: false,
        reason: 'Too many incorrect attempts. Ask the sender to rotate the pairing code.',
        remainingAttempts: 0,
      };
    }

    if (this.usedExpiredCodes.has(`${roomId}:${submittedCode}`)) {
      return {
        valid: false,
        reason: 'This pairing code is no longer valid and cannot be reused.',
      };
    }

    // Constant-time comparison
    const expectedBuf = Buffer.from(record.code, 'utf8');
    const actualBuf = Buffer.from(submittedCode, 'utf8');
    const isMatch =
      expectedBuf.length === actualBuf.length &&
      crypto.timingSafeEqual(expectedBuf, actualBuf);

    if (!isMatch) {
      record.failedAttempts += 1;
      const remaining = Math.max(0, record.maxAttempts - record.failedAttempts);
      if (remaining === 0) {
        record.locked = true;
      }
      return {
        valid: false,
        reason:
          remaining > 0
            ? `Incorrect pairing code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
            : 'Pairing code locked due to too many failed attempts. Sender must generate a new code.',
        remainingAttempts: remaining,
      };
    }

    return { valid: true };
  }

  createPairingRequest(params: {
    roomId: string;
    hostDeviceId: string;
    requester: PublicDevice;
    method: 'code' | 'qr' | 'direct';
  }): PairingRequestRecord {
    // Prevent duplicate pending requests from the same device to the same room
    for (const existing of this.requestsById.values()) {
      if (
        existing.roomId === params.roomId &&
        existing.requester.deviceId === params.requester.deviceId &&
        existing.status === 'pending' &&
        Date.now() < existing.expiresAt
      ) {
        return existing;
      }
    }

    const now = Date.now();
    const record: PairingRequestRecord = {
      requestId: `req-${crypto.randomUUID().slice(0, 12)}`,
      roomId: params.roomId,
      hostDeviceId: params.hostDeviceId,
      requester: params.requester,
      method: params.method,
      status: 'pending',
      createdAt: now,
      expiresAt: now + 2 * 60 * 1000, // 2-minute approval window
    };
    this.requestsById.set(record.requestId, record);
    return record;
  }

  resolvePairingRequest(
    requestId: string,
    hostDeviceId: string,
    decision: 'accepted' | 'rejected'
  ): { ok: boolean; request?: PairingRequestRecord; reason?: string } {
    const req = this.requestsById.get(requestId);
    if (!req) {
      return { ok: false, reason: 'Pairing request not found or already closed.' };
    }
    if (req.hostDeviceId !== hostDeviceId) {
      return { ok: false, reason: 'Only the room host can approve or reject pairing requests.' };
    }
    if (req.status !== 'pending') {
      return { ok: false, reason: 'Pairing request has already been resolved.' };
    }
    if (Date.now() > req.expiresAt) {
      req.status = 'expired';
      return { ok: false, reason: 'Pairing request expired before approval.' };
    }

    req.status = decision;
    return { ok: true, request: req };
  }

  deleteRoomCodes(roomId: string): void {
    const record = this.codesByRoom.get(roomId);
    if (record) {
      this.usedExpiredCodes.add(`${roomId}:${record.code}`);
      this.codesByRoom.delete(roomId);
    }
    const qrRecord = this.qrTokensByRoom.get(roomId);
    if (qrRecord) {
      this.consumedQrTokens.add(`${roomId}:${qrRecord.token}`);
      this.qrTokensByRoom.delete(roomId);
    }
    for (const [reqId, req] of this.requestsById.entries()) {
      if (req.roomId === roomId) {
        this.requestsById.delete(reqId);
      }
    }
    // Bound historical expired token/code memory
    if (this.usedExpiredCodes.size > 5000) {
      this.usedExpiredCodes.clear();
    }
    if (this.consumedQrTokens.size > 5000) {
      this.consumedQrTokens.clear();
    }
  }

  sweepExpiredRequests(): void {
    const now = Date.now();
    for (const [reqId, req] of this.requestsById.entries()) {
      if (now > req.expiresAt + 60_000) {
        this.requestsById.delete(reqId);
      }
    }
  }
}
