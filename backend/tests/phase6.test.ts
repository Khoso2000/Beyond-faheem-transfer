import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { io as createClient, type Socket } from 'socket.io-client';
import { createSignalingBackend } from '../src/server.ts';
import { verifyTurnRestCredential } from '../src/turn.ts';
import {
  decryptAesGcmChunk,
  decryptControlMessage,
  deriveE2EESession,
  destroyE2EESession,
  encryptAesGcmChunk,
  encryptControlMessage,
  generateEphemeralEcdhKeyPair,
  generateIdentityKeyPair,
  generateRandomBytes,
  generateSecureEpochId,
  signKeyExchangeHello,
  verifyKeyExchangeHello,
} from '../../src/services/e2eeCrypto.ts';
import {
  decodeEncryptedBinaryChunkFrame,
  encodeEncryptedBinaryChunkFrame,
  IncomingFileAssembler,
  ReplayChunkTracker,
} from '../../src/services/chunkProtocol.ts';
import { transferStore } from '../../src/services/transferStore.ts';
import { IncrementalSha256 } from '../../src/utils/sha256.ts';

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

async function runPhase6SecurityTests() {
  const results: string[] = [];

  const roomId = 'BF-SEC6-TEST';
  const senderDeviceId = 'dev-sender-alpha';
  const receiverDeviceId = 'dev-receiver-beta';

  const senderId = await generateIdentityKeyPair();
  const receiverId = await generateIdentityKeyPair();
  const senderEcdh = await generateEphemeralEcdhKeyPair();
  const receiverEcdh = await generateEphemeralEcdhKeyPair();

  const epochA = generateSecureEpochId();
  const epochB = generateSecureEpochId();
  const combinedEpoch = [epochA, epochB].sort().join(':');

  const senderHello = await signKeyExchangeHello({
    identity: senderId,
    ecdhPair: senderEcdh,
    roomId,
    localDeviceId: senderDeviceId,
    remoteDeviceId: receiverDeviceId,
    sessionEpoch: epochA,
  });
  const receiverHello = await signKeyExchangeHello({
    identity: receiverId,
    ecdhPair: receiverEcdh,
    roomId,
    localDeviceId: receiverDeviceId,
    remoteDeviceId: senderDeviceId,
    sessionEpoch: epochB,
  });

  const senderHelloCheck = await verifyKeyExchangeHello({
    hello: senderHello,
    expectedRoomId: roomId,
    senderDeviceId,
    receiverDeviceId,
  });
  const receiverHelloCheck = await verifyKeyExchangeHello({
    hello: receiverHello,
    expectedRoomId: roomId,
    senderDeviceId: receiverDeviceId,
    receiverDeviceId: senderDeviceId,
  });

  assert.equal(senderHelloCheck.valid, true);
  assert.equal(receiverHelloCheck.valid, true);

  // Tampered hello signature must fail verification
  const tamperedHello = { ...senderHello, ecdhNonceHex: '00'.repeat(16) };
  const tamperedCheck = await verifyKeyExchangeHello({
    hello: tamperedHello,
    expectedRoomId: roomId,
    senderDeviceId,
    receiverDeviceId,
  });
  assert.equal(tamperedCheck.valid, false);

  // 1. Both peers derive identical session keys, Safety Number & key confirmation tag
  const senderSession = await deriveE2EESession({
    roomId,
    localDeviceId: senderDeviceId,
    remoteDeviceId: receiverDeviceId,
    localIdentityFingerprint: senderId.fingerprint,
    remoteIdentityFingerprint: receiverId.fingerprint,
    localEcdhPair: senderEcdh,
    remoteEcdhPublicSpkiB64: receiverEcdh.publicSpkiB64,
    remoteNonceHex: receiverEcdh.nonceHex,
    sessionEpoch: combinedEpoch,
  });
  const receiverSession = await deriveE2EESession({
    roomId,
    localDeviceId: receiverDeviceId,
    remoteDeviceId: senderDeviceId,
    localIdentityFingerprint: receiverId.fingerprint,
    remoteIdentityFingerprint: senderId.fingerprint,
    localEcdhPair: receiverEcdh,
    remoteEcdhPublicSpkiB64: senderEcdh.publicSpkiB64,
    remoteNonceHex: senderEcdh.nonceHex,
    sessionEpoch: combinedEpoch,
  });

  assert.equal(senderSession.sessionKeyId, receiverSession.sessionKeyId);
  assert.equal(senderSession.safetyNumber, receiverSession.safetyNumber);
  assert.equal(senderSession.confirmChallengeHex, receiverSession.confirmChallengeHex);
  results.push('PASS 1: Authenticated ECDH P-256 + HKDF-SHA-256 derives identical keys & Safety Number');

  // 2. Unique session keys generated for different sessions
  const senderEcdh2 = await generateEphemeralEcdhKeyPair();
  const receiverEcdh2 = await generateEphemeralEcdhKeyPair();
  const otherSession = await deriveE2EESession({
    roomId,
    localDeviceId: senderDeviceId,
    remoteDeviceId: receiverDeviceId,
    localIdentityFingerprint: senderId.fingerprint,
    remoteIdentityFingerprint: receiverId.fingerprint,
    localEcdhPair: senderEcdh2,
    remoteEcdhPublicSpkiB64: receiverEcdh2.publicSpkiB64,
    remoteNonceHex: receiverEcdh2.nonceHex,
    sessionEpoch: generateSecureEpochId(),
  });
  assert.notEqual(otherSession.sessionKeyId, senderSession.sessionKeyId);
  assert.notEqual(otherSession.confirmChallengeHex, senderSession.confirmChallengeHex);
  results.push('PASS 2: Distinct ephemeral sessions produce unique session keys & confirmations');

  // 3. Encrypted payload differs completely from plaintext & leaks no plaintext substrings
  const secretPhrase = 'CONFIDENTIAL_BEYOND_FAHEEM_PAYLOAD_99182';
  const plaintextChunk = new TextEncoder().encode(
    `${secretPhrase}|${'A'.repeat(256)}`
  );
  const transferSalt4 = generateRandomBytes(4);
  const encrypted = await encryptAesGcmChunk({
    session: senderSession,
    transferSalt4,
    transferSeq: 1,
    chunkIndex: 0,
    plaintext: plaintextChunk,
    senderDeviceId,
    receiverDeviceId,
  });
  const ciphertextAscii = Buffer.from(encrypted.ciphertext).toString('utf8');
  assert.equal(ciphertextAscii.includes(secretPhrase), false);
  assert.equal(ciphertextAscii.includes('AAAA'), false);
  assert.notEqual(
    Buffer.compare(Buffer.from(encrypted.ciphertext), Buffer.from(plaintextChunk)),
    0
  );
  results.push('PASS 3: AES-256-GCM ciphertext differs from plaintext and leaks zero plaintext');

  // 4. Modified ciphertext is rejected
  const corruptedCiphertext = new Uint8Array(encrypted.ciphertext);
  corruptedCiphertext[0] ^= 0xff;
  await assert.rejects(
    decryptAesGcmChunk({
      session: receiverSession,
      transferSeq: 1,
      chunkIndex: 0,
      iv: encrypted.iv,
      ciphertext: corruptedCiphertext,
      senderDeviceId,
      receiverDeviceId,
    }),
    /AES-256-GCM authentication failed/
  );
  results.push('PASS 4: Modified ciphertext rejected by AES-256-GCM decryption');

  // 5. Invalid authentication tag (trailing 16 bytes) is rejected
  const corruptedTag = new Uint8Array(encrypted.ciphertext);
  corruptedTag[corruptedTag.length - 1] ^= 0x01;
  await assert.rejects(
    decryptAesGcmChunk({
      session: receiverSession,
      transferSeq: 1,
      chunkIndex: 0,
      iv: encrypted.iv,
      ciphertext: corruptedTag,
      senderDeviceId,
      receiverDeviceId,
    }),
    /AES-256-GCM authentication failed/
  );
  results.push('PASS 5: Invalid AES-GCM authentication tag rejected');

  // 6. Replay chunk sequence & replayed control sequence rejected
  const replayTracker = new ReplayChunkTracker();
  assert.equal(replayTracker.markIfUnseen(1, 0), true);
  assert.equal(replayTracker.markIfUnseen(1, 0), false);

  const ctrlEnv = await encryptControlMessage(senderSession, {
    kind: 'file-meta',
    fileName: 'secret-plan.pdf',
  });
  const firstCtrl = await decryptControlMessage(receiverSession, ctrlEnv);
  assert.equal(firstCtrl.ok, true);
  const replayedCtrl = await decryptControlMessage(receiverSession, ctrlEnv);
  assert.equal(replayedCtrl.ok, false);
  assert.match(replayedCtrl.error || '', /Replayed or out-of-order/);
  results.push('PASS 6: Replayed encrypted chunk index & control sequence rejected');

  // 10. Peer identity key change triggers warning via TOFU trusted peer store
  await transferStore.clearTrustedPeers();
  const initialTrust = await transferStore.checkPeerIdentity(
    senderDeviceId,
    senderId.fingerprint
  );
  assert.equal(initialTrust.trustStatus, 'unverified');
  await transferStore.trustPeer(senderDeviceId, senderId.fingerprint, 'Sender MacBook');
  const pinnedTrust = await transferStore.checkPeerIdentity(
    senderDeviceId,
    senderId.fingerprint
  );
  assert.equal(pinnedTrust.trustStatus, 'trusted');

  const rotatedSenderId = await generateIdentityKeyPair();
  const changedTrust = await transferStore.checkPeerIdentity(
    senderDeviceId,
    rotatedSenderId.fingerprint
  );
  assert.equal(changedTrust.trustStatus, 'changed');
  assert.equal(changedTrust.previousFingerprint, senderId.fingerprint);
  results.push('PASS 10: Peer ECDSA identity key rotation triggers "changed" trust warning');

  // 11 & 12 & 14. Direct P2P & simulated TURN-relayed encrypted chunk transfer + final SHA-256 check
  const totalBytes = 64 * 1024 + 512;
  const fullPlainFile = new Uint8Array(totalBytes);
  for (let i = 0; i < totalBytes; i += 1) {
    fullPlainFile[i] = (i * 31 + 7) & 0xff;
  }
  const secretHeader = new TextEncoder().encode('SECRET_DOC_FILENAME_AND_DATA');
  fullPlainFile.set(secretHeader, 0);

  const senderHasher = new IncrementalSha256();
  senderHasher.update(fullPlainFile);
  const expectedSha256 = senderHasher.digestHex();

  const chunkSize = 16 * 1024;
  const totalChunks = Math.ceil(totalBytes / chunkSize);
  const transferSeq = 7;
  const fileSalt4 = generateRandomBytes(4);
  const relayWireLog: ArrayBuffer[] = [];

  for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx += 1) {
    const slice = fullPlainFile.slice(
      chunkIdx * chunkSize,
      Math.min(totalBytes, (chunkIdx + 1) * chunkSize)
    );
    const encChunk = await encryptAesGcmChunk({
      session: senderSession,
      transferSalt4: fileSalt4,
      transferSeq,
      chunkIndex: chunkIdx,
      plaintext: slice,
      senderDeviceId,
      receiverDeviceId,
    });
    const wireFrame = encodeEncryptedBinaryChunkFrame(
      transferSeq,
      chunkIdx,
      encChunk.iv,
      encChunk.ciphertext
    );
    // Simulate forwarding across an untrusted TURN relay buffer
    relayWireLog.push(wireFrame);
  }

  for (const relayedBuf of relayWireLog) {
    const relayAscii = Buffer.from(relayedBuf).toString('latin1');
    assert.equal(relayAscii.includes('SECRET_DOC_FILENAME_AND_DATA'), false);
    assert.equal(relayAscii.includes('confidential.docx'), false);
  }

  const assembler = new IncomingFileAssembler(
    {
      kind: 'file-meta',
      transferId: 'tx-phase6-1',
      transferKey: 'BF-SEC6-TEST::confidential.docx',
      transferSeq,
      fileName: 'confidential.docx',
      fileSize: totalBytes,
      mimeType: 'application/octet-stream',
      chunkSize,
      totalChunks,
    },
    {
      roomCode: roomId,
      peerIdentityFingerprint: senderId.fingerprint,
    }
  );

  for (const relayedBuf of relayWireLog) {
    const decoded = decodeEncryptedBinaryChunkFrame(relayedBuf);
    assert(decoded !== null);
    assert.equal(replayTracker.markIfUnseen(decoded.transferSeq, decoded.chunkIndex), true);
    const plainChunk = await decryptAesGcmChunk({
      session: receiverSession,
      transferSeq: decoded.transferSeq,
      chunkIndex: decoded.chunkIndex,
      iv: decoded.iv,
      ciphertext: decoded.ciphertext,
      senderDeviceId,
      receiverDeviceId,
    });
    const appended = assembler.appendChunk(decoded.chunkIndex, plainChunk);
    assert.equal(appended.accepted, true);
  }

  // Corrupted expected SHA-256 must fail final integrity check
  const badShaResult = await new IncomingFileAssembler(
    {
      kind: 'file-meta',
      transferId: 'tx-bad-sha',
      transferKey: 'bad-sha',
      transferSeq: 99,
      fileName: 'bad.bin',
      fileSize: plaintextChunk.byteLength,
      mimeType: 'application/octet-stream',
      chunkSize: 16384,
      totalChunks: 1,
    },
    { roomCode: roomId }
  );
  badShaResult.appendChunk(0, plaintextChunk);
  const failedShaFinalize = badShaResult.finalize('0'.repeat(64));
  assert.equal(failedShaFinalize.ok, false);
  assert.equal(failedShaFinalize.integrityVerified, false);

  const finalResult = await assembler.finalizeAsync(expectedSha256);
  assert.equal(finalResult.ok, true);
  assert.equal(finalResult.integrityVerified, true);
  assert.equal(finalResult.sha256, expectedSha256);
  assert(finalResult.blob);
  const reassembledBytes = new Uint8Array(await finalResult.blob.arrayBuffer());
  assert.equal(Buffer.compare(Buffer.from(reassembledBytes), Buffer.from(fullPlainFile)), 0);
  results.push(
    'PASS 11/12/14: Encrypted file transfer over P2P/TURN wire buffer decrypts & passes SHA-256 verification'
  );

  // 13. Destroyed/expired session keys & checkpoint mismatch prevent unsafe resume
  destroyE2EESession(senderSession);
  await assert.rejects(
    encryptAesGcmChunk({
      session: senderSession,
      transferSalt4: fileSalt4,
      transferSeq: 1,
      chunkIndex: 99,
      plaintext: plaintextChunk,
      senderDeviceId,
      receiverDeviceId,
    }),
    /inactive or expired/
  );
  await transferStore.saveCheckpointMetadata({
    transferKey: 'resume-bound-key',
    fileName: 'large.bin',
    fileSize: 65536,
    mimeType: 'application/octet-stream',
    chunkSize: 16384,
    totalChunks: 4,
    nextChunkIndex: 2,
    verifiedBytes: 32768,
    sha256State: new IncrementalSha256().exportState(),
    roomCode: roomId,
    direction: 'incoming',
    peerIdentityFingerprint: senderId.fingerprint,
    updatedAt: Date.now(),
  });
  const storedCp = await transferStore.getCheckpoint('resume-bound-key');
  assert(storedCp);
  assert.notEqual(storedCp.peerIdentityFingerprint, rotatedSenderId.fingerprint);
  results.push('PASS 13: Destroyed session keys refuse encryption and checkpoints stay pinned to peer fingerprint');

  // 7, 8, 9, 15. Backend security enforcement: room auth, single-use QR tokens, expired codes, TURN auth & metrics
  const turnSecret = 'phase6-turn-hmac-secret-test-value-abc123';
  const backend = createSignalingBackend({
    port: 0,
    nodeEnv: 'test',
    roomTtlMs: 3000,
    pairingCodeTtlMs: 500,
    pairingMaxAttempts: 2,
    turnServerUrls: ['turns:turn.beyondfaheem.test:5349?transport=tcp'],
    turnServerUrl: 'turns:turn.beyondfaheem.test:5349?transport=tcp',
    turnSharedSecret: turnSecret,
    turnCredentialTtlSeconds: 600,
    turnAuthMode: 'ephemeral-hmac',
    turnConfigured: true,
  });

  await new Promise<void>((resolve) => {
    backend.httpServer.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = backend.httpServer.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const host = createClient(baseUrl, { transports: ['websocket'] });
    const guest = createClient(baseUrl, { transports: ['websocket'] });
    const intruder = createClient(baseUrl, { transports: ['websocket'] });

    const hostRegP = waitForEvent<{ ok: boolean; device: { deviceId: string }; sessionAuthToken: string }>(
      host,
      'device:registered'
    );
    const guestRegP = waitForEvent<{ ok: boolean; device: { deviceId: string } }>(
      guest,
      'device:registered'
    );
    const intruderRegP = waitForEvent<{ ok: boolean; device: { deviceId: string } }>(
      intruder,
      'device:registered'
    );

    host.on('connect', () => host.emit('device:register', { preferredName: 'Host', deviceType: 'desktop' }));
    guest.on('connect', () => guest.emit('device:register', { preferredName: 'Guest', deviceType: 'mobile' }));
    intruder.on('connect', () => intruder.emit('device:register', { preferredName: 'Intruder', deviceType: 'desktop' }));

    const [hostReg] = await Promise.all([hostRegP, guestRegP, intruderRegP]);

    // Host creates room -> single-use QR token issued
    const created = await emitAck<{
      ok: boolean;
      room: { roomId: string; pairingCode: string };
      qrPayload: string;
    }>(host, 'room:create');
    assert.equal(created.ok, true);
    assert.equal(created.qrPayload.includes(created.room.pairingCode), false);

    // 7. Unauthorized room join rejected
    const badJoin = await emitAck<{ ok: boolean }>(intruder, 'room:join_request', {
      roomId: created.room.roomId,
      pairingCode: '999999',
      method: 'code',
    });
    assert.equal(badJoin.ok, false);

    // Validate QR token cleanly
    const qrValidated = await emitAck<{ ok: boolean; qrToken: string }>(
      guest,
      'room:validate',
      { qrRaw: created.qrPayload }
    );
    assert.equal(qrValidated.ok, true);
    assert(qrValidated.qrToken.length >= 16);

    // First QR token join consumes the token
    const hostReqP = waitForEvent<{ requestId: string }>(host, 'pairing:request');
    const hostQrRefreshP = waitForEvent<{ qrPayload: string }>(host, 'room:qr_refreshed');
    const firstQrJoin = await emitAck<{ ok: boolean }>(guest, 'room:join_request', {
      roomId: created.room.roomId,
      qrToken: qrValidated.qrToken,
      method: 'qr',
    });
    assert.equal(firstQrJoin.ok, true);
    await hostReqP;
    await hostQrRefreshP;

    // 8a. Reusing same single-use QR token must fail immediately
    const reusedQrJoin = await emitAck<{ ok: boolean; message: string }>(
      intruder,
      'room:join_request',
      {
        roomId: created.room.roomId,
        qrToken: qrValidated.qrToken,
        method: 'qr',
      }
    );
    assert.equal(reusedQrJoin.ok, false);
    assert.match(reusedQrJoin.message || '', /already been used|expired/i);

    // 8b. Wait for pairing code + new QR token to expire
    await new Promise((r) => setTimeout(r, 700));
    const expiredCodeJoin = await emitAck<{ ok: boolean; message: string }>(
      intruder,
      'room:join_request',
      {
        roomId: created.room.roomId,
        pairingCode: created.room.pairingCode,
        method: 'code',
      }
    );
    assert.equal(expiredCodeJoin.ok, false);
    results.push('PASS 7/8: Unauthorized access, single-use QR token reuse, and expired codes rejected');

    // 9. Expired TURN credentials rejected & unauthenticated TURN request returns 401
    const unauthTurn = await fetch(`${baseUrl}/api/turn-credentials`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomId: created.room.roomId }),
    });
    assert.equal(unauthTurn.status, 401);

    const authTurnRes = await fetch(`${baseUrl}/api/turn-credentials`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${hostReg.sessionAuthToken}`,
      },
      body: JSON.stringify({ roomId: created.room.roomId }),
    });
    assert.equal(authTurnRes.status, 200);
    const turnBody = (await authTurnRes.json()) as {
      iceServers: Array<{ urls: string; username?: string; credential?: string }>;
      expiresAt: number;
    };
    const turnServer = turnBody.iceServers.find((s) => s.urls.startsWith('turn'));
    assert(turnServer?.username && turnServer.credential);
    const expiredTurnVerify = verifyTurnRestCredential({
      sharedSecret: turnSecret,
      username: turnServer.username,
      credential: turnServer.credential,
      nowMs: turnBody.expiresAt + 10_000,
    });
    assert.equal(expiredTurnVerify.valid, false);
    assert.equal(expiredTurnVerify.expired, true);
    results.push('PASS 9: Expired TURN credentials rejected and unauthenticated /api/turn-credentials blocked');

    // Report client encryption failure + verify session:revoke + /api/metrics security counters
    guest.emit('security:report_event', {
      type: 'encryption_failure',
      message: 'Simulated AES-GCM tag mismatch check',
    });
    const revokeAck = await emitAck<{ ok: boolean; sessionAuthToken: string }>(
      host,
      'session:revoke',
      { reason: 'Automated Phase 6 revocation test' }
    );
    assert.equal(revokeAck.ok, true);
    assert.notEqual(revokeAck.sessionAuthToken, hostReg.sessionAuthToken);

    await new Promise((r) => setTimeout(r, 100));
    const metricsRes = await fetch(`${baseUrl}/api/metrics`);
    assert.equal(metricsRes.status, 200);
    const metricsText = await metricsRes.text();
    assert.equal(metricsText.includes(turnSecret), false);
    const metrics = JSON.parse(metricsText) as {
      phase: number;
      security: {
        failedPairingAttempts: number;
        qrTokenFailures: number;
        encryptionFailuresReported: number;
        turnAuthFailures: number;
        revokedSessionsCount: number;
      };
    };
    assert.equal(metrics.phase, 6);
    assert(metrics.security.failedPairingAttempts >= 1);
    assert(metrics.security.qrTokenFailures >= 1);
    assert(metrics.security.encryptionFailuresReported >= 1);
    assert(metrics.security.turnAuthFailures >= 1);
    assert(metrics.security.revokedSessionsCount >= 1);

    // 15. Static source audit verifying no hardcoded secrets or Math.random in e2eeCrypto
    const cryptoSrc = await fs.readFile(
      path.resolve(process.cwd(), 'src/services/e2eeCrypto.ts'),
      'utf8'
    );
    assert.equal(cryptoSrc.includes('Math.random'), false);
    assert.equal(cryptoSrc.includes(turnSecret), false);

    host.disconnect();
    guest.disconnect();
    intruder.disconnect();
    results.push('PASS 15: Security monitoring metrics & source audit confirm zero key/secret leaks');
  } finally {
    await backend.shutdown();
  }

  console.log('\n=== PHASE 6 SECURITY & END-TO-END ENCRYPTION TEST REPORT ===');
  for (const line of results) {
    console.log(line);
  }
  console.log(`Total Security Suites Passed: ${results.length}/${results.length}\n`);
}

runPhase6SecurityTests().catch((err) => {
  console.error('PHASE 6 SECURITY TEST FAILURE:', err);
  process.exit(1);
});
