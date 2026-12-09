export interface ConfigValidationReport {
  valid: boolean;
  warnings: string[];
  errors: string[];
}

export interface ServerConfig {
  port: number;
  nodeEnv: string;
  signalingServerUrl: string | null;
  corsOrigins: string[] | '*';
  roomTtlMs: number;
  pairingCodeTtlMs: number;
  pairingMaxAttempts: number;
  rateLimitWindowMs: number;
  rateLimitMaxRequests: number;
  stunServers: string[];
  turnServerUrls: string[];
  turnServerUrl: string | null;
  turnSharedSecret: string | null;
  turnCredentialTtlSeconds: number;
  turnRealm: string;
  turnAuthMode: 'ephemeral-hmac' | 'static-legacy' | 'none';
  turnConfigured: boolean;
  legacyTurnUsername: string | null;
  legacyTurnCredential: string | null;
  turnBandwidthAlertBytes: number;
  turnMaxCredentialsPerMinute: number;
  validation: ConfigValidationReport;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function loadServerConfig(): ServerConfig {
  const nodeEnv = (process.env.NODE_ENV || 'development').trim();
  const warnings: string[] = [];
  const errors: string[] = [];

  const rawOrigins = (
    process.env.ALLOWED_ORIGINS ||
    process.env.CORS_ORIGIN ||
    '*'
  ).trim();
  const corsOrigins =
    rawOrigins === '*' || rawOrigins === ''
      ? '*'
      : rawOrigins
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean);

  if (nodeEnv === 'production' && corsOrigins === '*') {
    warnings.push(
      'ALLOWED_ORIGINS is wildcard (*) in production. Restrict ALLOWED_ORIGINS to your deployed frontend origin(s).'
    );
  }

  const rawStun = (
    process.env.STUN_SERVER_URLS ||
    process.env.STUN_SERVERS ||
    'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302'
  ).trim();

  const stunEntries = rawStun
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const stunServers = stunEntries.filter((s) => /^stuns?:/i.test(s));
  if (stunServers.length !== stunEntries.length) {
    warnings.push(
      'One or more STUN_SERVER_URLS entries were ignored because they do not start with stun: or stuns:.'
    );
  }
  const effectiveStun =
    stunServers.length > 0
      ? stunServers
      : ['stun:stun.l.google.com:19302'];

  const rawTurnList = (
    process.env.TURN_SERVER_URLS ||
    process.env.TURN_SERVER_URL ||
    ''
  ).trim();
  const turnEntries = rawTurnList
    ? rawTurnList
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const turnServerUrls = turnEntries.filter((s) => /^turns?:/i.test(s));
  if (turnServerUrls.length !== turnEntries.length) {
    errors.push(
      'Invalid TURN_SERVER_URLS entry detected: URLs must begin with turn: or turns:.'
    );
  }

  const turnSharedSecret = (process.env.TURN_SHARED_SECRET || '').trim() || null;
  const legacyTurnUsername = (process.env.TURN_USERNAME || '').trim() || null;
  const legacyTurnCredential = (process.env.TURN_CREDENTIAL || '').trim() || null;
  const turnRealm =
    (process.env.TURN_REALM || 'beyondfaheem.local').trim() ||
    'beyondfaheem.local';

  const turnCredentialTtlSeconds = clamp(
    parsePositiveInt(process.env.TURN_CREDENTIAL_TTL, 3600),
    60,
    86_400
  );

  let turnAuthMode: 'ephemeral-hmac' | 'static-legacy' | 'none' = 'none';
  if (turnServerUrls.length > 0 && turnSharedSecret) {
    turnAuthMode = 'ephemeral-hmac';
    if (turnSharedSecret.length < 16) {
      warnings.push(
        'TURN_SHARED_SECRET is shorter than 16 characters; use at least 32 random bytes in production.'
      );
    }
  } else if (
    turnServerUrls.length > 0 &&
    legacyTurnUsername &&
    legacyTurnCredential
  ) {
    turnAuthMode = 'static-legacy';
    warnings.push(
      'TURN is using static TURN_USERNAME/TURN_CREDENTIAL. Prefer TURN_SHARED_SECRET for time-limited HMAC REST credentials.'
    );
  } else if (turnServerUrls.length > 0 && !turnSharedSecret) {
    warnings.push(
      'TURN_SERVER_URLS is configured without TURN_SHARED_SECRET. TURN relay servers are disabled until authentication is configured.'
    );
  } else if (turnSharedSecret && turnServerUrls.length === 0) {
    warnings.push(
      'TURN_SHARED_SECRET is set but TURN_SERVER_URLS is empty; relay fallback cannot be advertised.'
    );
  }

  const turnConfigured =
    turnServerUrls.length > 0 && turnAuthMode !== 'none';

  const alertMb = parsePositiveInt(process.env.TURN_BANDWIDTH_ALERT_MB, 5120);
  const turnBandwidthAlertBytes = alertMb * 1024 * 1024;
  const turnMaxCredentialsPerMinute = parsePositiveInt(
    process.env.TURN_MAX_CREDENTIALS_PER_MINUTE,
    12
  );

  const signalingServerUrl =
    (process.env.SIGNALING_SERVER_URL || '').trim() || null;

  return {
    port: parsePositiveInt(process.env.PORT, 3000),
    nodeEnv,
    signalingServerUrl,
    corsOrigins,
    roomTtlMs: parsePositiveInt(process.env.ROOM_TTL_MS, 30 * 60 * 1000),
    pairingCodeTtlMs: parsePositiveInt(process.env.PAIRING_CODE_TTL_MS, 5 * 60 * 1000),
    pairingMaxAttempts: parsePositiveInt(process.env.PAIRING_MAX_ATTEMPTS, 5),
    rateLimitWindowMs: parsePositiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60 * 1000),
    rateLimitMaxRequests: parsePositiveInt(process.env.RATE_LIMIT_MAX_REQUESTS, 120),
    stunServers: effectiveStun,
    turnServerUrls,
    turnServerUrl: turnServerUrls[0] ?? null,
    turnSharedSecret,
    turnCredentialTtlSeconds,
    turnRealm,
    turnAuthMode,
    turnConfigured,
    legacyTurnUsername,
    legacyTurnCredential,
    turnBandwidthAlertBytes,
    turnMaxCredentialsPerMinute,
    validation: {
      valid: errors.length === 0,
      warnings,
      errors,
    },
  };
}
