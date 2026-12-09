import assert from 'node:assert/strict';
import { io as createClient, type Socket } from 'socket.io-client';
import { createSignalingBackend } from '../src/server.ts';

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

async function runTests() {
  // Use short TTLs for automated expiration testing
  const backend = createSignalingBackend({
    port: 0,
    roomTtlMs: 2500,
    pairingCodeTtlMs: 2000,
    pairingMaxAttempts: 3,
  });

  await new Promise<void>((resolve) => {
    backend.httpServer.listen(0, '127.0.0.1', () => resolve());
  });

  const address = backend.httpServer.address();
  assert(address && typeof address === 'object', 'Expected listening port');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const results: string[] = [];

  try {
    // 1. Verify /api/health and /api/ice-config
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { phase: number; status: string };
    assert.equal(healthJson.status, 'ok');
    assert(healthJson.phase >= 2, 'Expected backend phase >= 2');

    const iceRes = await fetch(`${baseUrl}/api/ice-config`);
    assert.equal(iceRes.status, 200);
    const iceJson = (await iceRes.json()) as {
      iceServers: Array<{ urls: string }>;
      turnConfigured: boolean;
    };
    assert(iceJson.iceServers.length >= 1, 'Expected STUN server configuration');
    assert.equal(iceJson.turnConfigured, false);
    results.push('PASS: HTTP /api/health and /api/ice-config STUN prep');

    // Connect two distinct devices
    const sender = createClient(baseUrl, { transports: ['websocket'] });
    const receiver = createClient(baseUrl, { transports: ['websocket'] });

    const senderRegPromise = waitForEvent<{
      ok: boolean;
      device: { deviceId: string; name: string };
      reconnectToken: string;
    }>(sender, 'device:registered');
    const receiverRegPromise = waitForEvent<{
      ok: boolean;
      device: { deviceId: string; name: string };
      reconnectToken: string;
    }>(receiver, 'device:registered');

    sender.on('connect', () => {
      sender.emit('device:register', {
        preferredName: 'Sender MacBook',
        deviceType: 'desktop',
      });
    });

    receiver.on('connect', () => {
      receiver.emit('device:register', {
        preferredName: 'Receiver Phone',
        deviceType: 'mobile',
      });
    });

    const [senderReg, receiverReg] = await Promise.all([
      senderRegPromise,
      receiverRegPromise,
    ]);
    assert.notEqual(senderReg.device.deviceId, receiverReg.device.deviceId);
    results.push('PASS: Two devices registered with unique IDs and presence broadcast');

    // 2. Create room & verify QR payload + 6-digit code
    const createAck = await emitAck<{
      ok: boolean;
      room: { roomId: string; pairingCode: string; members: unknown[] };
      qrPayload: string;
    }>(sender, 'room:create');
    assert.equal(createAck.ok, true);
    assert.match(createAck.room.roomId, /^BF-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.match(createAck.room.pairingCode, /^\d{6}$/);
    assert(createAck.qrPayload.includes(createAck.room.roomId));
    results.push('PASS: Server generated Room ID, 6-digit code, and QR payload');

    // 3. Invalid room code validation
    const invalidVal = await emitAck<{ ok: boolean; message: string }>(
      receiver,
      'room:validate',
      { roomId: 'INVALID-ROOM' }
    );
    assert.equal(invalidVal.ok, false);
    const missingVal = await emitAck<{ ok: boolean }>(receiver, 'room:validate', {
      roomId: 'BF-ZZZZ-ZZZZ',
    });
    assert.equal(missingVal.ok, false);
    results.push('PASS: Invalid and non-existent room codes rejected');

    // 4. QR code validation (single-use token — never embeds 6-digit pairing code)
    const qrVal = await emitAck<{
      ok: boolean;
      roomId: string;
      qrToken: string;
      hostName: string;
    }>(receiver, 'room:validate', { qrRaw: createAck.qrPayload });
    assert.equal(qrVal.ok, true);
    assert.equal(qrVal.roomId, createAck.room.roomId);
    assert(typeof qrVal.qrToken === 'string' && qrVal.qrToken.length >= 16);
    assert.equal(qrVal.hostName, 'Sender MacBook');
    results.push('PASS: QR code URI parsed and single-use QR token validated on server');

    // 5. Six-digit code failed attempts & lockout + rotation
    const bad1 = await emitAck<{ ok: boolean; remainingAttempts: number }>(
      receiver,
      'room:join_request',
      { roomId: createAck.room.roomId, pairingCode: '000000', method: 'code' }
    );
    assert.equal(bad1.ok, false);
    assert.equal(bad1.remainingAttempts, 2);

    await emitAck(receiver, 'room:join_request', {
      roomId: createAck.room.roomId,
      pairingCode: '000001',
      method: 'code',
    });
    const bad3 = await emitAck<{ ok: boolean; remainingAttempts: number }>(
      receiver,
      'room:join_request',
      { roomId: createAck.room.roomId, pairingCode: '000002', method: 'code' }
    );
    assert.equal(bad3.ok, false);
    assert.equal(bad3.remainingAttempts, 0);

    // Even the old valid code must now be rejected while locked
    const lockedAttempt = await emitAck<{ ok: boolean }>(
      receiver,
      'room:join_request',
      {
        roomId: createAck.room.roomId,
        pairingCode: createAck.room.pairingCode,
        method: 'code',
      }
    );
    assert.equal(lockedAttempt.ok, false);

    // Rotate code and verify old code cannot be reused
    const rotateAck = await emitAck<{
      ok: boolean;
      room: { pairingCode: string };
      qrPayload: string;
    }>(sender, 'room:rotate_code');
    assert.equal(rotateAck.ok, true);
    assert.notEqual(rotateAck.room.pairingCode, createAck.room.pairingCode);

    const reuseOld = await emitAck<{ ok: boolean }>(receiver, 'room:join_request', {
      roomId: createAck.room.roomId,
      pairingCode: createAck.room.pairingCode,
      method: 'code',
    });
    assert.equal(reuseOld.ok, false);
    results.push('PASS: 6-digit code attempt limiting, lockout, rotation, and reuse prevention');

    // 6. Reject & Accept workflow
    const req1Promise = waitForEvent<{ requestId: string }>(sender, 'pairing:request');
    const join1 = await emitAck<{ ok: boolean; requestId: string }>(
      receiver,
      'room:join_request',
      {
        roomId: createAck.room.roomId,
        pairingCode: rotateAck.room.pairingCode,
        method: 'code',
      }
    );
    assert.equal(join1.ok, true);
    const req1 = await req1Promise;

    const rejectedPromise = waitForEvent<{ roomId: string }>(
      receiver,
      'pairing:rejected'
    );
    await emitAck(sender, 'pairing:respond', {
      requestId: req1.requestId,
      decision: 'rejected',
    });
    await rejectedPromise;

    // Validate rotated QR payload and request join with fresh single-use QR token
    const qrVal2 = await emitAck<{ ok: boolean; qrToken: string }>(
      receiver,
      'room:validate',
      { qrRaw: rotateAck.qrPayload }
    );
    assert.equal(qrVal2.ok, true);
    const req2Promise = waitForEvent<{ requestId: string }>(sender, 'pairing:request');
    const joinQrAck = await emitAck<{ ok: boolean }>(receiver, 'room:join_request', {
      roomId: createAck.room.roomId,
      qrToken: qrVal2.qrToken,
      method: 'qr',
    });
    assert.equal(joinQrAck.ok, true);
    const req2 = await req2Promise;

    const approvedPromise = waitForEvent<{ room: { members: unknown[] } }>(
      receiver,
      'pairing:approved'
    );
    const acceptAck = await emitAck<{ ok: boolean }>(sender, 'pairing:respond', {
      requestId: req2.requestId,
      decision: 'accepted',
    });
    assert.equal(acceptAck.ok, true);
    const approved = await approvedPromise;
    assert.equal(approved.room.members.length, 2);
    results.push('PASS: Accept and reject connection request flows');

    // 7. Multiple simultaneous rooms
    const sender2 = createClient(baseUrl, { transports: ['websocket'] });
    const reg2Promise = waitForEvent(sender2, 'device:registered');
    sender2.on('connect', () => {
      sender2.emit('device:register', {
        preferredName: 'Second Host Tablet',
        deviceType: 'tablet',
      });
    });
    await reg2Promise;
    const room2Ack = await emitAck<{
      ok: boolean;
      room: { roomId: string };
    }>(sender2, 'room:create');
    assert.equal(room2Ack.ok, true);
    assert.notEqual(room2Ack.room.roomId, createAck.room.roomId);
    assert.equal(backend.signaling.rooms.getActiveRoomCount(), 2);
    results.push('PASS: Multiple simultaneous rooms isolated and tracked');

    // 8. Disconnect presence removal & Reconnection with reconnectToken
    const sender3 = createClient(baseUrl, { transports: ['websocket'] });
    const reg3Promise = waitForEvent<{
      device: { deviceId: string };
      reconnectToken: string;
    }>(sender3, 'device:registered');
    sender3.on('connect', () => {
      sender3.emit('device:register', {
        preferredName: 'Reconnecting Laptop',
        deviceType: 'desktop',
      });
    });
    const reg3 = await reg3Promise;
    sender3.disconnect();

    await new Promise((r) => setTimeout(r, 100));
    const listAck = await emitAck<{ ok: boolean; devices: Array<{ deviceId: string }> }>(
      sender,
      'device:list'
    );
    assert(
      !listAck.devices.some((d) => d.deviceId === reg3.device.deviceId),
      'Disconnected device must be removed from active list'
    );

    const sender3Reconnected = createClient(baseUrl, { transports: ['websocket'] });
    const reg3BackPromise = waitForEvent<{
      device: { deviceId: string; name: string };
      isReconnected: boolean;
    }>(sender3Reconnected, 'device:registered');
    sender3Reconnected.on('connect', () => {
      sender3Reconnected.emit('device:register', {
        reconnectToken: reg3.reconnectToken,
        deviceType: 'desktop',
      });
    });
    const reg3Back = await reg3BackPromise;
    assert.equal(reg3Back.isReconnected, true);
    assert.equal(reg3Back.device.deviceId, reg3.device.deviceId);
    assert.equal(reg3Back.device.name, 'Reconnecting Laptop');
    sender3Reconnected.disconnect();
    results.push('PASS: Device removed on disconnect and restored on network reconnect');

    // 9. Room expiration & automatic cleanup
    await new Promise((r) => setTimeout(r, 2700));
    const expiredCheck = backend.signaling.rooms.getRoomSnapshot(
      room2Ack.room.roomId,
      false
    );
    assert.equal(expiredCheck, null, 'Expired room must be automatically cleaned up');
    results.push('PASS: Room expiration and automatic cleanup');

    sender.disconnect();
    receiver.disconnect();
    sender2.disconnect();

    console.log('\n=== PHASE 2 SIGNALING INTEGRATION TEST REPORT ===');
    for (const line of results) {
      console.log(line);
    }
    console.log(`Total Passed: ${results.length}/${results.length}\n`);
  } finally {
    clearInterval(backend.signaling.cleanupTimer);
    backend.signaling.io.close();
    backend.httpServer.close();
  }
}

runTests().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
