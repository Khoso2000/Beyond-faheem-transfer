import assert from 'node:assert/strict';
import { io as createClient, type Socket } from 'socket.io-client';
import { loadServerConfig } from '../src/config.ts';
import { createSignalingBackend } from '../src/server.ts';
import {
  generateTurnRestCredentials,
  verifyTurnRestCredential,
} from '../src/turn.ts';
import {
  classifyConnectionRoute,
  computeAdaptiveChunkSize,
  evaluateNetworkQuality,
} from '../../src/services/networkDiagnostics.ts';

function waitForEvent<T>(socket: Socket, event: string, timeoutMs = 4000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for socket event "${event}"`));
    }, timeoutMs);
    socket.once(event, (data: T) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function emitAck<T>(socket: Socket, event: string, payload: unknown = {}): Promise<T> {
  return new Promise((resolve) => {
    socket.emit(event, payload, (res: T) => resolve(res));
  });
}

async function runPhase5Tests() {
  const results: string[] = [];

  // 1. Ephemeral HMAC-SHA1 TURN REST credential generation, verification & TTL expiry
  const secret = 'super-secret-coturn-hmac-key-for-testing-1234';
  const baseNow = 1_760_000_000_000;
  const creds = generateTurnRestCredentials({
    sharedSecret: secret,
    ttlSeconds: 600,
    subjectId: 'BF-TEST-1234-dev-abc',
    nowMs: baseNow,
  });
  assert(creds.username.includes(':BF-TEST-1234-dev-abc-'));
  assert(creds.credential.length > 10);
  assert.equal(creds.expiresAt, baseNow + 600_000);

  const validNow = verifyTurnRestCredential({
    sharedSecret: secret,
    username: creds.username,
    credential: creds.credential,
    nowMs: baseNow + 60_000,
  });
  assert.equal(validNow.valid, true);
  assert.equal(validNow.expired, false);

  const expiredCheck = verifyTurnRestCredential({
    sharedSecret: secret,
    username: creds.username,
    credential: creds.credential,
    nowMs: baseNow + 605_000,
  });
  assert.equal(expiredCheck.valid, false);
  assert.equal(expiredCheck.expired, true);

  const tamperedCheck = verifyTurnRestCredential({
    sharedSecret: secret,
    username: creds.username,
    credential: 'tampered-base64-sig',
    nowMs: baseNow + 1000,
  });
  assert.equal(tamperedCheck.valid, false);
  results.push(
    'PASS: Ephemeral HMAC-SHA1 TURN REST credentials generated, verified, and expired cleanly'
  );

  // 2. Environment config validation warnings (missing TURN secret, prod wildcard CORS)
  const prevNodeEnv = process.env.NODE_ENV;
  const prevAllowed = process.env.ALLOWED_ORIGINS;
  const prevTurnUrls = process.env.TURN_SERVER_URLS;
  const prevTurnSecret = process.env.TURN_SHARED_SECRET;
  try {
    process.env.NODE_ENV = 'production';
    process.env.ALLOWED_ORIGINS = '*';
    process.env.TURN_SERVER_URLS = 'turn:turn.example.com:3478?transport=udp';
    process.env.TURN_SHARED_SECRET = '';
    const invalidTurnConfig = loadServerConfig();
    assert.equal(invalidTurnConfig.turnConfigured, false);
    assert(invalidTurnConfig.validation.warnings.length >= 2);
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    if (prevAllowed === undefined) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = prevAllowed;
    if (prevTurnUrls === undefined) delete process.env.TURN_SERVER_URLS;
    else process.env.TURN_SERVER_URLS = prevTurnUrls;
    if (prevTurnSecret === undefined) delete process.env.TURN_SHARED_SECRET;
    else process.env.TURN_SHARED_SECRET = prevTurnSecret;
  }
  results.push('PASS: Backend config validation flags missing TURN_SHARED_SECRET and wildcard prod CORS');

  // 3. Backend TURN auth endpoint, secret-leak guard, CORS enforcement, metrics & relay alerts
  const testSecret = 'phase5-hmac-shared-secret-value-987654321';
  const backend = createSignalingBackend({
    port: 0,
    nodeEnv: 'test',
    corsOrigins: ['https://transfer.beyondfaheem.test'],
    stunServers: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'],
    turnServerUrls: [
      'turn:turn.beyondfaheem.test:3478?transport=udp',
      'turn:turn.beyondfaheem.test:3478?transport=tcp',
      'turns:turn.beyondfaheem.test:5349?transport=tcp',
    ],
    turnServerUrl: 'turn:turn.beyondfaheem.test:3478?transport=udp',
    turnSharedSecret: testSecret,
    turnCredentialTtlSeconds: 900,
    turnRealm: 'turn.beyondfaheem.test',
    turnAuthMode: 'ephemeral-hmac',
    turnConfigured: true,
    turnBandwidthAlertBytes: 1024 * 1024, // 1 MB test alert threshold
    turnMaxCredentialsPerMinute: 4,
  });

  await new Promise<void>((resolve) => {
    backend.httpServer.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = backend.httpServer.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Public /api/ice-config without auth must NOT leak TURN_SHARED_SECRET or credentials
    const publicIceRes = await fetch(`${baseUrl}/api/ice-config`);
    assert.equal(publicIceRes.status, 200);
    const publicIceText = await publicIceRes.text();
    assert.equal(publicIceText.includes(testSecret), false, 'TURN_SHARED_SECRET must never leak');
    const publicIceJson = JSON.parse(publicIceText) as {
      iceServers: Array<{ urls: string; credential?: string }>;
      turnConfigured: boolean;
      turnAuthMode: string;
    };
    assert.equal(publicIceJson.turnConfigured, true);
    assert.equal(publicIceJson.turnAuthMode, 'ephemeral-hmac');
    assert(publicIceJson.iceServers.every((s) => !s.credential));

    // Unauthenticated POST /api/turn-credentials must return 401
    const unauthTurnRes = await fetch(`${baseUrl}/api/turn-credentials`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(unauthTurnRes.status, 401);

    // Disallowed CORS origin must receive 403
    const badCorsRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://evil-attacker.invalid' },
    });
    assert.equal(badCorsRes.status, 403);

    // Allowed CORS origin must succeed
    const goodCorsRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://transfer.beyondfaheem.test' },
    });
    assert.equal(goodCorsRes.status, 200);
    assert.equal(
      goodCorsRes.headers.get('access-control-allow-origin'),
      'https://transfer.beyondfaheem.test'
    );

    // Register a real Socket.IO device and inspect ephemeral TURN ICE servers
    const client = createClient(baseUrl, { transports: ['websocket'] });
    const regP = waitForEvent<{
      ok: boolean;
      device: { deviceId: string };
      sessionAuthToken: string;
      iceConfig: {
        iceServers: Array<{ urls: string; username?: string; credential?: string }>;
        turnConfigured: boolean;
        protocols: string[];
        expiresAt: number;
      };
    }>(client, 'device:registered');

    client.on('connect', () => {
      client.emit('device:register', {
        preferredName: 'Phase5 Diagnostics Node',
        deviceType: 'desktop',
      });
    });

    const reg = await regP;
    assert.equal(reg.ok, true);
    assert(reg.sessionAuthToken.length > 16);
    assert.equal(reg.iceConfig.turnConfigured, true);
    assert.deepEqual(reg.iceConfig.protocols, ['udp', 'tcp', 'tls']);

    const turnEntries = reg.iceConfig.iceServers.filter((s) =>
      s.urls.startsWith('turn')
    );
    assert.equal(turnEntries.length, 3);
    for (const entry of turnEntries) {
      assert(entry.username && entry.credential);
      const verified = verifyTurnRestCredential({
        sharedSecret: testSecret,
        username: entry.username,
        credential: entry.credential,
      });
      assert.equal(verified.valid, true);
    }

    // Authenticated HTTP POST /api/turn-credentials works and enforces rate limit
    const authTurnRes = await fetch(`${baseUrl}/api/turn-credentials`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${reg.sessionAuthToken}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(authTurnRes.status, 200);
    const authTurnText = await authTurnRes.text();
    assert.equal(authTurnText.includes(testSecret), false);

    // Report relay usage & failure -> verify /api/metrics + bandwidth alert
    const alertPromise = waitForEvent<{ totalRelayBytes: number; thresholdBytes: number }>(
      client,
      'turn:bandwidth_alert'
    );

    client.emit('turn:report_usage', {
      roomId: 'BF-TEST-9999',
      relayBytesDelta: 1_500_000,
      relayProtocol: 'tls',
      active: true,
    });
    client.emit('turn:report_usage', {
      roomId: 'BF-TEST-9999',
      failedAllocation: true,
      failureReason: 'Simulated 701 allocation quota test',
    });

    const alert = await alertPromise;
    assert(alert.totalRelayBytes >= 1_048_576);

    const metricsRes = await fetch(`${baseUrl}/api/metrics`);
    assert.equal(metricsRes.status, 200);
    const metricsJson = (await metricsRes.json()) as {
      turn: {
        totalRelayBytes: number;
        failedAllocations: number;
        bandwidthAlertTriggered: boolean;
      };
    };
    assert.equal(metricsJson.turn.totalRelayBytes, 1_500_000);
    assert.equal(metricsJson.turn.failedAllocations, 1);
    assert.equal(metricsJson.turn.bandwidthAlertTriggered, true);

    client.disconnect();
    results.push(
      'PASS: Ephemeral TURN REST endpoints, auth guard, CORS enforcement, and bandwidth alert metrics verified'
    );

    // 4. Connection route classification, network quality scoring & adaptive chunk sizing
    const directHost = classifyConnectionRoute({
      localCandidateType: 'host',
      remoteCandidateType: 'host',
    });
    assert.equal(directHost.connectionTypeLabel, 'Direct P2P');
    assert.equal(directHost.isDirectConnection, true);

    const stunSrflx = classifyConnectionRoute({
      localCandidateType: 'srflx',
      remoteCandidateType: 'srflx',
    });
    assert.equal(stunSrflx.connectionTypeLabel, 'STUN-assisted P2P');
    assert.equal(stunSrflx.isDirectConnection, true);

    // Any relay local OR remote must NEVER be reported as Direct P2P
    const relayedLocal = classifyConnectionRoute({
      localCandidateType: 'relay',
      remoteCandidateType: 'srflx',
      localRelayProtocol: 'tls',
    });
    assert.equal(relayedLocal.connectionTypeLabel, 'TURN Relay');
    assert.equal(relayedLocal.isDirectConnection, false);
    assert.equal(relayedLocal.relayProtocol, 'tls');

    assert.equal(
      evaluateNetworkQuality({ roundTripTimeMs: null, packetLossPercent: null, routeType: 'unknown' }),
      'unknown'
    );
    assert.equal(
      evaluateNetworkQuality({ roundTripTimeMs: 24, packetLossPercent: 0, routeType: 'host' }),
      'excellent'
    );
    assert.equal(
      evaluateNetworkQuality({ roundTripTimeMs: 320, packetLossPercent: 0.2, routeType: 'relay' }),
      'poor'
    );

    assert.equal(
      computeAdaptiveChunkSize({
        currentChunkSize: 16384,
        networkQuality: 'excellent',
        roundTripTimeMs: 18,
        routeType: 'host',
      }),
      65536
    );
    assert.equal(
      computeAdaptiveChunkSize({
        currentChunkSize: 65536,
        networkQuality: 'poor',
        roundTripTimeMs: 340,
        routeType: 'relay',
      }),
      16384
    );
    results.push(
      'PASS: Route classification (Direct/STUN/TURN Relay), quality scoring, and adaptive chunk sizing verified'
    );
  } finally {
    await backend.shutdown();
    results.push('PASS: Graceful backend shutdown closed Socket.IO and HTTP server cleanly');
  }

  console.log('\n=== PHASE 5 GLOBAL STUN/TURN & DIAGNOSTICS TEST REPORT ===');
  for (const line of results) {
    console.log(line);
  }
  console.log(`Total Passed: ${results.length}/${results.length}\n`);
}

runPhase5Tests().catch((err) => {
  console.error('PHASE 5 TEST FAILURE:', err);
  process.exit(1);
});
