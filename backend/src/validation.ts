export type DeviceCategory = 'desktop' | 'tablet' | 'mobile';

const ROOM_ID_REGEX = /^BF-[A-Z2-9]{4}-[A-Z2-9]{4}$/;
const PAIRING_CODE_REGEX = /^\d{6}$/;
const QR_TOKEN_REGEX = /^[a-fA-F0-9]{24,96}$/;
const UUID_OR_TOKEN_REGEX = /^[a-zA-Z0-9_-]{8,96}$/;

export function sanitizeText(input: unknown, maxLength = 48): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/[\u0000-\u001F\u007F<>`"'\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

export function sanitizeDeviceName(input: unknown): string {
  const cleaned = sanitizeText(input, 40);
  return cleaned.length >= 2 ? cleaned : '';
}

export function sanitizeDeviceType(input: unknown): DeviceCategory {
  if (input === 'mobile' || input === 'tablet' || input === 'desktop') {
    return input;
  }
  return 'desktop';
}

export function normalizeRoomId(input: unknown): string {
  if (typeof input !== 'string') return '';
  return input.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
}

export function isValidRoomId(input: unknown): input is string {
  return typeof input === 'string' && ROOM_ID_REGEX.test(input);
}

export function normalizePairingCode(input: unknown): string {
  if (typeof input !== 'string') return '';
  return input.trim().replace(/\D/g, '');
}

export function isValidPairingCode(input: unknown): input is string {
  return typeof input === 'string' && PAIRING_CODE_REGEX.test(input);
}

export function isValidQrToken(input: unknown): input is string {
  return typeof input === 'string' && QR_TOKEN_REGEX.test(input);
}

export function isValidToken(input: unknown): input is string {
  return typeof input === 'string' && UUID_OR_TOKEN_REGEX.test(input);
}

export function parseQrPairingPayload(raw: unknown): {
  roomId: string;
  qrToken?: string;
  pairingCode?: string;
} | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;

  // Format 1 (Phase 6 preferred): beyondfaheem://pair?room=BF-XXXX-XXXX&token=<ephemeral-hex-token>
  // Also supports legacy ?room=...&code=... if scanned from older format
  try {
    if (trimmed.includes('://') || trimmed.startsWith('?')) {
      const url = new URL(trimmed.startsWith('?') ? `https://local.invalid${trimmed}` : trimmed);
      const room = normalizeRoomId(url.searchParams.get('room') || '');
      const token = (url.searchParams.get('token') || '').trim();
      const code = normalizePairingCode(url.searchParams.get('code') || '');
      if (isValidRoomId(room) && isValidQrToken(token)) {
        return { roomId: room, qrToken: token };
      }
      if (isValidRoomId(room) && isValidPairingCode(code)) {
        return { roomId: room, pairingCode: code };
      }
    }
  } catch {
    // Fall through to JSON or delimiter parsing
  }

  // Format 2: JSON payload { "roomId": "...", "qrToken": "..." }
  try {
    if (trimmed.startsWith('{')) {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const room = normalizeRoomId(parsed.roomId ?? parsed.room);
      const token =
        typeof (parsed.qrToken ?? parsed.token) === 'string'
          ? String(parsed.qrToken ?? parsed.token).trim()
          : '';
      const code = normalizePairingCode(parsed.pairingCode ?? parsed.code);
      if (isValidRoomId(room) && isValidQrToken(token)) {
        return { roomId: room, qrToken: token };
      }
      if (isValidRoomId(room) && isValidPairingCode(code)) {
        return { roomId: room, pairingCode: code };
      }
    }
  } catch {
    // Ignore malformed JSON
  }

  // Format 3: "BF-XXXX-XXXX:123456" or "BF-XXXX-XXXX:<qrToken>"
  const parts = trimmed.split(/[:|\s]+/);
  if (parts.length >= 2) {
    const room = normalizeRoomId(parts[0]);
    const secondRaw = parts[1].trim();
    if (isValidRoomId(room) && isValidQrToken(secondRaw)) {
      return { roomId: room, qrToken: secondRaw };
    }
    const code = normalizePairingCode(secondRaw);
    if (isValidRoomId(room) && isValidPairingCode(code)) {
      return { roomId: room, pairingCode: code };
    }
  }

  return null;
}

export interface WebRTCSignalEnvelope {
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
}

export function isValidWebRTCSignal(data: unknown): data is WebRTCSignalEnvelope {
  if (!data || typeof data !== 'object') return false;
  const candidate = data as Record<string, unknown>;
  if (!isValidToken(candidate.targetDeviceId)) return false;
  if (!isValidRoomId(candidate.roomId)) return false;
  if (
    candidate.signalType !== 'offer' &&
    candidate.signalType !== 'answer' &&
    candidate.signalType !== 'ice-candidate' &&
    candidate.signalType !== 'ice-restart' &&
    candidate.signalType !== 'bye' &&
    candidate.signalType !== 'e2ee-hello' &&
    candidate.signalType !== 'e2ee-confirm'
  ) {
    return false;
  }
  if (!candidate.payload || typeof candidate.payload !== 'object') return false;
  const serializedSize = JSON.stringify(candidate.payload).length;
  return serializedSize > 0 && serializedSize <= 64_000;
}
