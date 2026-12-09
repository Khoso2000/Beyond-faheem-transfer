import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express, { type Request } from 'express';
import { loadServerConfig, type ServerConfig } from './config.ts';
import { createHttpRateLimitMiddleware, SlidingWindowRateLimiter } from './rateLimit.ts';
import { attachSignalingServer, type SignalingContext } from './socket.ts';
import { buildIceBundle } from './turn.ts';
import { isValidRoomId, normalizeRoomId } from './validation.ts';

export interface BackendInstance {
  app: express.Express;
  httpServer: http.Server;
  signaling: SignalingContext;
  config: ServerConfig;
  shutdown: () => Promise<void>;
}

function extractBearerOrDeviceToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim() || null;
  }
  const custom = req.headers['x-device-token'];
  if (typeof custom === 'string' && custom.trim()) {
    return custom.trim();
  }
  return null;
}

export function createSignalingBackend(
  overrideConfig?: Partial<ServerConfig>
): BackendInstance {
  const config: ServerConfig = {
    ...loadServerConfig(),
    ...overrideConfig,
  };

  if (config.validation.warnings.length > 0 && config.nodeEnv !== 'test') {
    for (const warn of config.validation.warnings) {
      console.warn(`[BeyondFaheem Config Warning] ${warn}`);
    }
  }
  if (config.validation.errors.length > 0 && config.nodeEnv !== 'test') {
    for (const err of config.validation.errors) {
      console.error(`[BeyondFaheem Config Error] ${err}`);
    }
  }

  const startedAtMs = Date.now();
  const app = express();
  app.set('trust proxy', 1);

  // Baseline security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  const allowedOriginsList =
    config.corsOrigins === '*' ? null : new Set(config.corsOrigins);

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || !allowedOriginsList) {
          callback(null, true);
          return;
        }
        if (allowedOriginsList.has(origin)) {
          callback(null, true);
          return;
        }
        callback(new Error('Origin not allowed by CORS policy.'));
      },
      methods: ['GET', 'POST', 'OPTIONS'],
      credentials: false,
    })
  );

  // Return clean 403 JSON if CORS rejected an origin
  app.use(
    (
      err: Error,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (err && err.message === 'Origin not allowed by CORS policy.') {
        res.status(403).json({ ok: false, error: err.message });
        return;
      }
      next(err);
    }
  );

  app.use(express.json({ limit: '32kb' }));
  app.use(
    '/api',
    createHttpRateLimitMiddleware(config.rateLimitWindowMs, config.rateLimitMaxRequests)
  );

  const turnCredLimiter = new SlidingWindowRateLimiter(60_000, config.turnMaxCredentialsPerMinute);

  const httpServer = http.createServer(app);
  const signaling = attachSignalingServer(httpServer, config);

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'beyond-faheem-transfer-signaling',
      phase: 6,
      onlineDevices: signaling.devices.listOnlineDevices().length,
      activeRooms: signaling.rooms.getActiveRoomCount(),
      turnConfigured: config.turnConfigured,
      turnAuthMode: config.turnAuthMode,
      configValid: config.validation.valid,
      uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
      timestamp: Date.now(),
    });
  });

  app.get('/api/ice-config', (req, res) => {
    const token = extractBearerOrDeviceToken(req);
    const authedDevice = token
      ? signaling.devices.getDeviceBySessionToken(token)
      : null;

    const bundle = buildIceBundle(
      config,
      authedDevice?.deviceId ?? 'public-stun-check',
      { includeTurnCredentials: Boolean(authedDevice) }
    );

    res.json({
      iceServers: bundle.iceServers,
      turnConfigured: bundle.turnConfigured,
      turnAuthMode: bundle.turnAuthMode,
      protocols: bundle.protocols,
      realm: bundle.realm,
      expiresAt: bundle.expiresAt,
      ttlSeconds: bundle.ttlSeconds,
      note: bundle.turnNote,
    });
  });

  app.post('/api/turn-credentials', (req, res) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const ipLimit = turnCredLimiter.consume(`ip:${clientIp}`);
    if (!ipLimit.allowed) {
      res.status(429).json({
        ok: false,
        error: 'Too many TURN credential requests. Please wait before refreshing.',
        retryAfterSeconds: Math.ceil(ipLimit.retryAfterMs / 1000),
      });
      return;
    }

    const token = extractBearerOrDeviceToken(req);
    const device = token
      ? signaling.devices.getDeviceBySessionToken(token)
      : null;

    if (!device) {
      signaling.securityMonitor.record(
        'turn_auth_failure',
        'Rejected TURN credentials request without valid device session token'
      );
      res.status(401).json({
        ok: false,
        error: 'Valid device session token required for ephemeral TURN credentials.',
      });
      return;
    }

    const requestedRoom = normalizeRoomId(req.body?.roomId);
    if (requestedRoom) {
      if (!isValidRoomId(requestedRoom) || device.currentRoomId !== requestedRoom) {
        signaling.securityMonitor.record(
          'turn_auth_failure',
          'Rejected TURN credentials request for unauthorized room'
        );
        res.status(403).json({
          ok: false,
          error: 'Device is not an authorized member of the requested room.',
        });
        return;
      }
    }

    if (config.turnConfigured) {
      const check = signaling.turnMonitor.recordCredentialIssued(device.deviceId);
      if (!check.allowed) {
        signaling.securityMonitor.record(
          'turn_auth_failure',
          check.reason || 'TURN credential issuance rate limit exceeded'
        );
        res.status(429).json({
          ok: false,
          error: check.reason || 'Credential issuance rate limit reached.',
        });
        return;
      }
    }

    const subject = requestedRoom
      ? `${requestedRoom}-${device.deviceId}`
      : device.deviceId;
    const bundle = buildIceBundle(config, subject, { includeTurnCredentials: true });

    res.json({
      ok: true,
      ...bundle,
    });
  });

  app.get('/api/metrics', (_req, res) => {
    res.json({
      ok: true,
      phase: 6,
      onlineDevices: signaling.devices.listOnlineDevices().length,
      activeRooms: signaling.rooms.getActiveRoomCount(),
      turnConfigured: config.turnConfigured,
      turnAuthMode: config.turnAuthMode,
      turn: signaling.turnMonitor.getSnapshot(),
      security: signaling.securityMonitor.getSnapshot(),
      configValidation: config.validation,
      timestamp: Date.now(),
    });
  });

  app.post('/api/rooms/validate', (req, res) => {
    const roomId = normalizeRoomId(req.body?.roomId);
    if (!isValidRoomId(roomId)) {
      res.status(400).json({
        ok: false,
        message: 'Invalid Room ID format (expected BF-XXXX-XXXX).',
      });
      return;
    }

    const snap = signaling.rooms.getRoomSnapshot(roomId, false);
    if (!snap) {
      res.status(404).json({
        ok: false,
        message: 'Room not found or has expired.',
      });
      return;
    }

    const host = snap.members.find((m) => m.deviceId === snap.hostDeviceId);
    res.json({
      ok: true,
      roomId: snap.roomId,
      hostName: host?.name ?? 'Unknown Host',
      memberCount: snap.members.length,
      expiresAt: snap.expiresAt,
    });
  });

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;

    clearInterval(signaling.cleanupTimer);
    turnCredLimiter.sweepExpired();

    await new Promise<void>((resolve) => {
      signaling.io.close(() => resolve());
    });

    if (httpServer.listening) {
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
    }
  };

  return { app, httpServer, signaling, config, shutdown };
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  const { httpServer, config, shutdown } = createSignalingBackend();
  httpServer.listen(config.port, '0.0.0.0', () => {
    console.log(
      `Beyond Faheem Transfer signaling server listening on port ${config.port}`
    );
  });

  const handleSignal = (sig: string) => {
    console.log(`Received ${sig}, shutting down signaling server gracefully...`);
    void shutdown().then(() => process.exit(0));
  };
  process.on('SIGTERM', () => handleSignal('SIGTERM'));
  process.on('SIGINT', () => handleSignal('SIGINT'));
}
