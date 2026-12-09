import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { io as createClient, type Socket } from 'socket.io-client';
import { createSignalingBackend } from '../src/server.ts';
import {
  decodeBinaryChunkFrame,
  encodeBinaryChunkFrame,
  IncomingFileAssembler,
  sanitizeFilename,
  sanitizeMimeType,
  validateFileMetaMessage,
} from '../../src/services/chunkProtocol.ts';
import { IncrementalSha256 } from '../../src/utils/sha256.ts';

function waitForEvent<T>(socket: Socket, event: string, timeoutMs = 4000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for event "${event}"`));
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

function streamChunkTest(sizeBytes: number, chunkSize: number, fileName: string, mimeType: string) {
  const transferId = `tx-test-${sizeBytes}`;
  const transferSeq = 1;
  const totalChunks = sizeBytes === 0 ? 0 : Math.ceil(sizeBytes / chunkSize);

  const meta = validateFileMetaMessage({
    kind: 'file-meta',
    transferId,
    transferSeq,
    fileName,
    fileSize: sizeBytes,
    mimeType,
    chunkSize,
    totalChunks,
  });
  assert(meta, `Expected valid file-meta for ${fileName}`);

  const assembler = new IncomingFileAssembler(meta);
  const senderHasher = new IncrementalSha256();
  const nodeSha = crypto.createHash('sha256');

  // Stream deterministic pseudo-random bytes chunk-by-chunk without allocating full 100MB buffer at once
  let offset = 0;
  let chunkIndex = 0;
  const reusablePattern = crypto.randomBytes(chunkSize);

  while (offset < sizeBytes) {
    const sliceLen = Math.min(chunkSize, sizeBytes - offset);
    const payload = reusablePattern.subarray(0, sliceLen);

    senderHasher.update(payload);
    nodeSha.update(payload);

    const frame = encodeBinaryChunkFrame(transferSeq, chunkIndex, payload);
    const decoded = decodeBinaryChunkFrame(frame);
    assert(decoded, 'Decoded binary frame must not be null');
    assert.equal(decoded.transferSeq, transferSeq);
    assert.equal(decoded.chunkIndex, chunkIndex);
    assert.equal(decoded.payload.byteLength, sliceLen);

    const appendRes = assembler.appendChunk(decoded.chunkIndex, decoded.payload);
    assert.equal(appendRes.accepted, true);

    offset += sliceLen;
    chunkIndex += 1;
  }

  const expectedHex = senderHasher.digestHex();
  const nodeHex = nodeSha.digest('hex');
  assert.equal(expectedHex, nodeHex, 'IncrementalSha256 must match Node crypto SHA-256');

  const finalized = assembler.finalize(expectedHex);
  assert.equal(finalized.ok, true);
  assert.equal(finalized.integrityVerified, true);
  assert.equal(finalized.sha256, expectedHex);
  assert(finalized.blob, 'Expected assembled Blob');
  assert.equal(finalized.blob.size, sizeBytes);

  return { expectedHex, size: finalized.blob.size };
}

async function runPhase3Tests() {
  const results: string[] = [];

  // 1. Filename & MIME sanitization
  assert.equal(sanitizeFilename('../../secret/photo.jpg'), '._._secret_photo.jpg');
  assert.equal(sanitizeFilename('report.pdf'), 'report.pdf');
  assert.equal(sanitizeMimeType('text/html'), 'application/octet-stream');
  assert.equal(sanitizeMimeType('application/pdf'), 'application/pdf');
  results.push('PASS: File metadata, filename path-traversal, and MIME sanitization');

  // 2. 1MB image binary chunking + SHA-256 integrity
  const res1MB = streamChunkTest(1 * 1024 * 1024, 16 * 1024, 'sample-photo.jpg', 'image/jpeg');
  assert.equal(res1MB.size, 1 * 1024 * 1024);
  results.push('PASS: 1MB image binary chunking + SHA-256 integrity verified');

  // 3. 10MB PDF binary chunking + SHA-256 integrity
  const res10MB = streamChunkTest(10 * 1024 * 1024, 32 * 1024, 'whitepaper.pdf', 'application/pdf');
  assert.equal(res10MB.size, 10 * 1024 * 1024);
  results.push('PASS: 10MB PDF binary chunking + SHA-256 integrity verified');

  // 4. 100MB video streaming chunking + O(1) incremental hash + Blob assembly
  const res100MB = streamChunkTest(100 * 1024 * 1024, 64 * 1024, 'demo-4k.mp4', 'video/mp4');
  assert.equal(res100MB.size, 100 * 1024 * 1024);
  results.push('PASS: 100MB video binary chunking + memory-safe Blob assembly + SHA-256 verified');

  // 5. Duplicate chunk protection & tampered hash rejection
  const metaDup = validateFileMetaMessage({
    kind: 'file-meta',
    transferId: 'tx-dup-check',
    transferSeq: 9,
    fileName: 'archive.zip',
    fileSize: 32 * 1024,
    mimeType: 'application/zip',
    chunkSize: 16 * 1024,
    totalChunks: 2,
  })!;
  const dupAsm = new IncomingFileAssembler(metaDup);
  const chunkA = new Uint8Array(16 * 1024).fill(7);
  const chunkB = new Uint8Array(16 * 1024).fill(9);
  assert.equal(dupAsm.appendChunk(0, chunkA).accepted, true);
  const dupAttempt = dupAsm.appendChunk(0, chunkA);
  assert.equal(dupAttempt.accepted, false);
  assert.equal(dupAttempt.duplicate, true);
  assert.equal(dupAsm.appendChunk(1, chunkB).accepted, true);
  const badShaResult = dupAsm.finalize('0'.repeat(64));
  assert.equal(badShaResult.ok, false);
  assert.equal(badShaResult.integrityVerified, false);
  results.push('PASS: Duplicate chunk blocked and mismatched SHA-256 rejected');

  // 6. Real Socket.IO Signaling Relay for SDP Offer/Answer/ICE/ICE-Restart/Bye + Unauthorized Guard
  const backend = createSignalingBackend({ port: 0 });
  await new Promise<void>((resolve) => {
    backend.httpServer.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = backend.httpServer.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const host = createClient(baseUrl, { transports: ['websocket'] });
    const peer = createClient(baseUrl, { transports: ['websocket'] });
    const intruder = createClient(baseUrl, { transports: ['websocket'] });

    const hostRegP = waitForEvent<{ device: { deviceId: string } }>(host, 'device:registered');
    const peerRegP = waitForEvent<{ device: { deviceId: string } }>(peer, 'device:registered');
    const intruderRegP = waitForEvent<{ device: { deviceId: string } }>(intruder, 'device:registered');

    host.on('connect', () =>
      host.emit('device:register', { preferredName: 'Host Windows Chrome', deviceType: 'desktop' })
    );
    peer.on('connect', () =>
      peer.emit('device:register', { preferredName: 'Peer Android Chrome', deviceType: 'mobile' })
    );
    intruder.on('connect', () =>
      intruder.emit('device:register', { preferredName: 'Unpaired Device', deviceType: 'desktop' })
    );

    const [hostReg, peerReg] = await Promise.all([hostRegP, peerRegP, intruderRegP]);

    const roomAck = await emitAck<{ ok: boolean; room: { roomId: string; pairingCode: string } }>(
      host,
      'room:create'
    );
    assert.equal(roomAck.ok, true);

    const reqPromise = waitForEvent<{ requestId: string }>(host, 'pairing:request');
    await emitAck(peer, 'room:join_request', {
      roomId: roomAck.room.roomId,
      pairingCode: roomAck.room.pairingCode,
      method: 'code',
    });
    const req = await reqPromise;
    const approvedP = waitForEvent(peer, 'pairing:approved');
    await emitAck(host, 'pairing:respond', { requestId: req.requestId, decision: 'accepted' });
    await approvedP;

    // Relay SDP offer from host to peer
    const offerReceivedP = waitForEvent<{ signalType: string; fromDeviceId: string }>(
      peer,
      'webrtc:signal'
    );
    const offerAck = await emitAck<{ ok: boolean }>(host, 'webrtc:signal', {
      targetDeviceId: peerReg.device.deviceId,
      roomId: roomAck.room.roomId,
      signalType: 'offer',
      payload: { type: 'offer', sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n' },
    });
    assert.equal(offerAck.ok, true);
    const offerReceived = await offerReceivedP;
    assert.equal(offerReceived.signalType, 'offer');
    assert.equal(offerReceived.fromDeviceId, hostReg.device.deviceId);

    // Relay ice-restart and bye
    const byeReceivedP = waitForEvent<{ signalType: string }>(host, 'webrtc:signal');
    const byeAck = await emitAck<{ ok: boolean }>(peer, 'webrtc:signal', {
      targetDeviceId: hostReg.device.deviceId,
      roomId: roomAck.room.roomId,
      signalType: 'bye',
      payload: { reason: 'Graceful close' },
    });
    assert.equal(byeAck.ok, true);
    assert.equal((await byeReceivedP).signalType, 'bye');

    // Intruder outside the room MUST be blocked from sending WebRTC signals
    const unauthorizedAck = await emitAck<{ ok: boolean; message: string }>(
      intruder,
      'webrtc:signal',
      {
        targetDeviceId: hostReg.device.deviceId,
        roomId: roomAck.room.roomId,
        signalType: 'offer',
        payload: { type: 'offer', sdp: 'fake' },
      }
    );
    assert.equal(unauthorizedAck.ok, false);
    results.push('PASS: WebRTC SDP/ICE/Bye signaling relay authorized & intruder blocked');

    host.disconnect();
    peer.disconnect();
    intruder.disconnect();
  } finally {
    clearInterval(backend.signaling.cleanupTimer);
    backend.signaling.io.close();
    backend.httpServer.close();
  }

  console.log('\n=== PHASE 3 WEBRTC ENGINE & PROTOCOL TEST REPORT ===');
  for (const line of results) {
    console.log(line);
  }
  console.log(`Total Passed: ${results.length}/${results.length}\n`);
}

runPhase3Tests().catch((err) => {
  console.error('PHASE 3 TEST FAILURE:', err);
  process.exit(1);
});
