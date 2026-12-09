/**
 * Beyond Faheem Transfer — Phase 6 Cryptographic E2EE Engine
 * Uses the standard Web Crypto API (`globalThis.crypto.subtle` + `crypto.getRandomValues`):
 * - ECDSA P-256 (SHA-256) for persistent device identity signatures
 * - Ephemeral ECDH P-256 per peer connection for forward secrecy
 * - HKDF-SHA-256 bound to sorted room/device/key/nonce/epoch transcript
 * - AES-256-GCM with 128-bit authentication tags and strictly non-repeating 96-bit nonces
 */

export interface LocalIdentityKeyRecord {
  id: 'local';
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicSpkiB64: string;
  fingerprint: string;
  createdAt: number;
}

export interface EphemeralEcdhPair {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicSpkiB64: string;
  nonceHex: string;
}

export interface SignedKeyExchangeHello {
  version: 'BF-E2EE-V1';
  roomId: string;
  sessionEpoch: string;
  identityPublicSpkiB64: string;
  ecdhPublicSpkiB64: string;
  ecdhNonceHex: string;
  signatureB64: string;
  timestamp: number;
}

export interface DerivedE2EESession {
  version: 'BF-E2EE-V1';
  roomId: string;
  localDeviceId: string;
  remoteDeviceId: string;
  localIdentityFingerprint: string;
  remoteIdentityFingerprint: string;
  sessionEpoch: string;
  sessionKeyId: string;
  safetyNumber: string;
  confirmChallengeHex: string;
  chunkAesKey: CryptoKey | null;
  controlAesKey: CryptoKey | null;
  controlSendSalt4: Uint8Array;
  nextOutgoingControlSeq: number;
  highestIncomingControlSeq: number;
  createdAt: number;
  destroyed: boolean;
}

export interface EncryptedControlEnvelope {
  kind: 'e2ee-ctrl';
  seq: number;
  ivB64: string;
  ctB64: string;
  senderDeviceId: string;
  sessionKeyId: string;
}

function getSubtle(): SubtleCrypto {
  if (!globalThis.crypto || !globalThis.crypto.subtle) {
    throw new Error('Web Crypto API is unavailable in this environment.');
  }
  return globalThis.crypto.subtle;
}

export function generateRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export function generateSecureEpochId(): string {
  return bytesToHex(generateRandomBytes(16));
}

export function zeroizeBytes(buf: Uint8Array | ArrayBuffer | null | undefined): void {
  if (!buf) return;
  if (buf instanceof ArrayBuffer) {
    new Uint8Array(buf).fill(0);
    return;
  }
  buf.fill(0);
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error('Invalid hex input.');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function formatFingerprintShort(fingerprintHex: string): string {
  const clean = fingerprintHex.replace(/[^0-9a-fA-F]/g, '').toUpperCase().slice(0, 24);
  const groups: string[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    groups.push(clean.slice(i, i + 4));
  }
  return groups.join(':');
}

export async function computeSha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await getSubtle().digest('SHA-256', copy.buffer);
  return new Uint8Array(digest);
}

export async function computeIdentityFingerprint(spkiBytes: Uint8Array): Promise<string> {
  const digest = await computeSha256Bytes(spkiBytes);
  return bytesToHex(digest);
}

/**
 * Generates a persistent ECDSA P-256 Device Identity Key Pair.
 * Private key is non-extractable so application scripts cannot read raw private key material.
 */
export async function generateIdentityKeyPair(): Promise<LocalIdentityKeyRecord> {
  const subtle = getSubtle();
  const keyPair = await subtle.generateKey(
    {
      name: 'ECDSA',
      namedCurve: 'P-256',
    },
    false,
    ['sign', 'verify']
  );

  const spkiBuffer = await subtle.exportKey('spki', keyPair.publicKey);
  const spkiBytes = new Uint8Array(spkiBuffer);
  const fingerprint = await computeIdentityFingerprint(spkiBytes);

  return {
    id: 'local',
    privateKey: keyPair.privateKey,
    publicKey: keyPair.publicKey,
    publicSpkiB64: bytesToBase64(spkiBytes),
    fingerprint,
    createdAt: Date.now(),
  };
}

/**
 * Generates an ephemeral ECDH P-256 key pair + 16-byte CSPRNG handshake nonce.
 * Private key is non-extractable.
 */
export async function generateEphemeralEcdhKeyPair(): Promise<EphemeralEcdhPair> {
  const subtle = getSubtle();
  const keyPair = await subtle.generateKey(
    {
      name: 'ECDH',
      namedCurve: 'P-256',
    },
    false,
    ['deriveBits']
  );

  const spkiBuffer = await subtle.exportKey('spki', keyPair.publicKey);
  const spkiBytes = new Uint8Array(spkiBuffer);

  return {
    privateKey: keyPair.privateKey,
    publicKey: keyPair.publicKey,
    publicSpkiB64: bytesToBase64(spkiBytes),
    nonceHex: bytesToHex(generateRandomBytes(16)),
  };
}

function buildKeyExchangeStatement(params: {
  roomId: string;
  senderDeviceId: string;
  receiverDeviceId: string;
  ecdhPublicSpkiB64: string;
  ecdhNonceHex: string;
  sessionEpoch: string;
}): Uint8Array {
  const canonical = [
    'BF-E2EE-HELLO-V1',
    params.roomId,
    params.senderDeviceId,
    params.receiverDeviceId,
    params.ecdhPublicSpkiB64,
    params.ecdhNonceHex,
    params.sessionEpoch,
  ].join('|');
  return new TextEncoder().encode(canonical);
}

export async function signKeyExchangeHello(params: {
  identity: LocalIdentityKeyRecord;
  ecdhPair: EphemeralEcdhPair;
  roomId: string;
  localDeviceId: string;
  remoteDeviceId: string;
  sessionEpoch: string;
}): Promise<SignedKeyExchangeHello> {
  const statement = buildKeyExchangeStatement({
    roomId: params.roomId,
    senderDeviceId: params.localDeviceId,
    receiverDeviceId: params.remoteDeviceId,
    ecdhPublicSpkiB64: params.ecdhPair.publicSpkiB64,
    ecdhNonceHex: params.ecdhPair.nonceHex,
    sessionEpoch: params.sessionEpoch,
  });

  const statementCopy = new Uint8Array(statement.byteLength);
  statementCopy.set(statement);

  const signatureBuf = await getSubtle().sign(
    {
      name: 'ECDSA',
      hash: 'SHA-256',
    },
    params.identity.privateKey,
    statementCopy.buffer
  );

  return {
    version: 'BF-E2EE-V1',
    roomId: params.roomId,
    sessionEpoch: params.sessionEpoch,
    identityPublicSpkiB64: params.identity.publicSpkiB64,
    ecdhPublicSpkiB64: params.ecdhPair.publicSpkiB64,
    ecdhNonceHex: params.ecdhPair.nonceHex,
    signatureB64: bytesToBase64(new Uint8Array(signatureBuf)),
    timestamp: Date.now(),
  };
}

export async function verifyKeyExchangeHello(params: {
  hello: unknown;
  expectedRoomId: string;
  senderDeviceId: string;
  receiverDeviceId: string;
}): Promise<{
  valid: boolean;
  reason?: string;
  parsed?: SignedKeyExchangeHello;
  remoteIdentityFingerprint?: string;
}> {
  if (!params.hello || typeof params.hello !== 'object') {
    return { valid: false, reason: 'Malformed key exchange payload.' };
  }
  const obj = params.hello as Record<string, unknown>;
  if (obj.version !== 'BF-E2EE-V1') {
    return { valid: false, reason: 'Unsupported E2EE protocol version.' };
  }
  if (
    typeof obj.roomId !== 'string' ||
    obj.roomId !== params.expectedRoomId ||
    typeof obj.sessionEpoch !== 'string' ||
    obj.sessionEpoch.length < 8 ||
    typeof obj.identityPublicSpkiB64 !== 'string' ||
    typeof obj.ecdhPublicSpkiB64 !== 'string' ||
    typeof obj.ecdhNonceHex !== 'string' ||
    !/^[0-9a-fA-F]{32,64}$/.test(obj.ecdhNonceHex) ||
    typeof obj.signatureB64 !== 'string'
  ) {
    return { valid: false, reason: 'Incomplete or tampered key exchange fields.' };
  }

  try {
    const subtle = getSubtle();
    const idBytes = base64ToBytes(obj.identityPublicSpkiB64);
    const idBuf = new ArrayBuffer(idBytes.byteLength);
    new Uint8Array(idBuf).set(idBytes);

    const identityKey = await subtle.importKey(
      'spki',
      idBuf,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );

    const sigBytes = base64ToBytes(obj.signatureB64);
    const sigBuf = new ArrayBuffer(sigBytes.byteLength);
    new Uint8Array(sigBuf).set(sigBytes);

    const statement = buildKeyExchangeStatement({
      roomId: obj.roomId,
      senderDeviceId: params.senderDeviceId,
      receiverDeviceId: params.receiverDeviceId,
      ecdhPublicSpkiB64: obj.ecdhPublicSpkiB64,
      ecdhNonceHex: obj.ecdhNonceHex,
      sessionEpoch: obj.sessionEpoch,
    });
    const statementBuf = new ArrayBuffer(statement.byteLength);
    new Uint8Array(statementBuf).set(statement);

    const verified = await subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      identityKey,
      sigBuf,
      statementBuf
    );

    if (!verified) {
      return {
        valid: false,
        reason: 'Peer identity signature verification failed. Potential MITM or key corruption.',
      };
    }

    const remoteIdentityFingerprint = await computeIdentityFingerprint(idBytes);

    return {
      valid: true,
      parsed: {
        version: 'BF-E2EE-V1',
        roomId: obj.roomId,
        sessionEpoch: obj.sessionEpoch,
        identityPublicSpkiB64: obj.identityPublicSpkiB64,
        ecdhPublicSpkiB64: obj.ecdhPublicSpkiB64,
        ecdhNonceHex: obj.ecdhNonceHex,
        signatureB64: obj.signatureB64,
        timestamp: typeof obj.timestamp === 'number' ? obj.timestamp : Date.now(),
      },
      remoteIdentityFingerprint,
    };
  } catch (err) {
    return {
      valid: false,
      reason:
        err instanceof Error
          ? `Key exchange verification failed: ${err.message}`
          : 'Invalid peer cryptographic keys.',
    };
  }
}

export async function computeSafetyNumber(params: {
  localIdentityFingerprint: string;
  remoteIdentityFingerprint: string;
  localEcdhPublicSpkiB64: string;
  remoteEcdhPublicSpkiB64: string;
}): Promise<string> {
  const sortedFps = [params.localIdentityFingerprint, params.remoteIdentityFingerprint].sort();
  const sortedEcdh = [params.localEcdhPublicSpkiB64, params.remoteEcdhPublicSpkiB64].sort();
  const canonical = `BF-SAFETY-V1|${sortedFps.join('|')}|${sortedEcdh.join('|')}`;
  const digest = await computeSha256Bytes(new TextEncoder().encode(canonical));

  // Derive 6 five-digit numeric groups from 24 digest bytes (60+ bits human comparison)
  const groups: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const offset = i * 4;
    const val =
      ((digest[offset] << 24) |
        (digest[offset + 1] << 16) |
        (digest[offset + 2] << 8) |
        digest[offset + 3]) >>>
      0;
    groups.push(String(val % 100000).padStart(5, '0'));
  }
  return groups.join(' ');
}

export async function deriveE2EESession(params: {
  roomId: string;
  localDeviceId: string;
  remoteDeviceId: string;
  localIdentityFingerprint: string;
  remoteIdentityFingerprint: string;
  localEcdhPair: EphemeralEcdhPair;
  remoteEcdhPublicSpkiB64: string;
  remoteNonceHex: string;
  sessionEpoch: string;
}): Promise<DerivedE2EESession> {
  const subtle = getSubtle();

  const remoteBytes = base64ToBytes(params.remoteEcdhPublicSpkiB64);
  const remoteBuf = new ArrayBuffer(remoteBytes.byteLength);
  new Uint8Array(remoteBuf).set(remoteBytes);

  const remoteEcdhPublicKey = await subtle.importKey(
    'spki',
    remoteBuf,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const sharedBits = await subtle.deriveBits(
    { name: 'ECDH', public: remoteEcdhPublicKey },
    params.localEcdhPair.privateKey,
    256
  );

  const sharedView = new Uint8Array(sharedBits);
  try {
    const sortedDevices = [params.localDeviceId, params.remoteDeviceId].sort();
    const sortedFps = [
      params.localIdentityFingerprint,
      params.remoteIdentityFingerprint,
    ].sort();
    const sortedPubs = [
      params.localEcdhPair.publicSpkiB64,
      params.remoteEcdhPublicSpkiB64,
    ].sort();
    const sortedNonces = [params.localEcdhPair.nonceHex, params.remoteNonceHex].sort();

    const transcriptText = [
      'BF-E2EE-V1',
      params.roomId,
      sortedDevices.join(','),
      sortedFps.join(','),
      sortedPubs.join(','),
      sortedNonces.join(','),
      params.sessionEpoch,
    ].join('|');

    const transcriptSalt = await computeSha256Bytes(
      new TextEncoder().encode(transcriptText)
    );
    const saltBuf = new ArrayBuffer(transcriptSalt.byteLength);
    new Uint8Array(saltBuf).set(transcriptSalt);

    const hkdfKey = await subtle.importKey('raw', sharedBits, 'HKDF', false, [
      'deriveKey',
      'deriveBits',
    ]);

    const encodeInfo = (label: string) => {
      const bytes = new TextEncoder().encode(label);
      const buf = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(buf).set(bytes);
      return buf;
    };

    const chunkAesKey = await subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: saltBuf,
        info: encodeInfo('BF-E2EE-V1-CHUNK-AES256-GCM'),
      },
      hkdfKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );

    const controlAesKey = await subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: saltBuf,
        info: encodeInfo('BF-E2EE-V1-CONTROL-AES256-GCM'),
      },
      hkdfKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );

    const tagBits = await subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: saltBuf,
        info: encodeInfo('BF-E2EE-V1-KEY-TAG'),
      },
      hkdfKey,
      256
    );
    const confirmBits = await subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: saltBuf,
        info: encodeInfo('BF-E2EE-V1-KEY-CONFIRM'),
      },
      hkdfKey,
      256
    );

    const sessionKeyId = bytesToHex(new Uint8Array(tagBits)).slice(0, 16);
    const confirmChallengeHex = bytesToHex(new Uint8Array(confirmBits)).slice(0, 32);

    zeroizeBytes(tagBits);
    zeroizeBytes(confirmBits);
    zeroizeBytes(transcriptSalt);

    const safetyNumber = await computeSafetyNumber({
      localIdentityFingerprint: params.localIdentityFingerprint,
      remoteIdentityFingerprint: params.remoteIdentityFingerprint,
      localEcdhPublicSpkiB64: params.localEcdhPair.publicSpkiB64,
      remoteEcdhPublicSpkiB64: params.remoteEcdhPublicSpkiB64,
    });

    return {
      version: 'BF-E2EE-V1',
      roomId: params.roomId,
      localDeviceId: params.localDeviceId,
      remoteDeviceId: params.remoteDeviceId,
      localIdentityFingerprint: params.localIdentityFingerprint,
      remoteIdentityFingerprint: params.remoteIdentityFingerprint,
      sessionEpoch: params.sessionEpoch,
      sessionKeyId,
      safetyNumber,
      confirmChallengeHex,
      chunkAesKey,
      controlAesKey,
      controlSendSalt4: generateRandomBytes(4),
      nextOutgoingControlSeq: 1,
      highestIncomingControlSeq: 0,
      createdAt: Date.now(),
      destroyed: false,
    };
  } finally {
    zeroizeBytes(sharedView);
  }
}

export function destroyE2EESession(session: DerivedE2EESession | null | undefined): void {
  if (!session) return;
  session.destroyed = true;
  session.chunkAesKey = null;
  session.controlAesKey = null;
  session.confirmChallengeHex = '';
  zeroizeBytes(session.controlSendSalt4);
}

/**
 * Generates a unique 12-byte AES-GCM IV per chunk:
 * [4-byte CSPRNG transfer salt | 4-byte transferSeq | 4-byte chunkIndex]
 * Guaranteeing zero nonce reuse under the same session chunk key.
 */
export function buildChunkNonce(
  transferSalt4: Uint8Array,
  transferSeq: number,
  chunkIndex: number
): Uint8Array {
  if (transferSalt4.byteLength !== 4) {
    throw new Error('Transfer nonce salt must be exactly 4 bytes.');
  }
  const iv = new Uint8Array(12);
  iv.set(transferSalt4, 0);
  const view = new DataView(iv.buffer);
  view.setUint32(4, transferSeq >>> 0, true);
  view.setUint32(8, chunkIndex >>> 0, true);
  return iv;
}

function buildChunkAad(params: {
  sessionKeyId: string;
  transferSeq: number;
  chunkIndex: number;
  senderDeviceId: string;
  receiverDeviceId: string;
}): ArrayBuffer {
  const text = `BF-CHUNK-V1|${params.sessionKeyId}|${params.transferSeq}|${params.chunkIndex}|${params.senderDeviceId}|${params.receiverDeviceId}`;
  const bytes = new TextEncoder().encode(text);
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return buf;
}

export async function encryptAesGcmChunk(params: {
  session: DerivedE2EESession;
  transferSalt4: Uint8Array;
  transferSeq: number;
  chunkIndex: number;
  plaintext: Uint8Array;
  senderDeviceId: string;
  receiverDeviceId: string;
}): Promise<{ iv: Uint8Array; ciphertext: Uint8Array }> {
  if (params.session.destroyed || !params.session.chunkAesKey) {
    throw new Error('Cannot encrypt chunk: E2EE session key is inactive or expired.');
  }

  const iv = buildChunkNonce(
    params.transferSalt4,
    params.transferSeq,
    params.chunkIndex
  );
  const ivBuf = new ArrayBuffer(12);
  new Uint8Array(ivBuf).set(iv);

  const ptBuf = new ArrayBuffer(params.plaintext.byteLength);
  new Uint8Array(ptBuf).set(params.plaintext);

  const aadBuf = buildChunkAad({
    sessionKeyId: params.session.sessionKeyId,
    transferSeq: params.transferSeq,
    chunkIndex: params.chunkIndex,
    senderDeviceId: params.senderDeviceId,
    receiverDeviceId: params.receiverDeviceId,
  });

  const cipherBuf = await getSubtle().encrypt(
    {
      name: 'AES-GCM',
      iv: ivBuf,
      additionalData: aadBuf,
      tagLength: 128,
    },
    params.session.chunkAesKey,
    ptBuf
  );

  return {
    iv,
    ciphertext: new Uint8Array(cipherBuf),
  };
}

export async function decryptAesGcmChunk(params: {
  session: DerivedE2EESession;
  transferSeq: number;
  chunkIndex: number;
  iv: Uint8Array;
  ciphertext: Uint8Array;
  senderDeviceId: string;
  receiverDeviceId: string;
}): Promise<Uint8Array> {
  if (params.session.destroyed || !params.session.chunkAesKey) {
    throw new Error('Cannot decrypt chunk: E2EE session key is inactive or expired.');
  }
  if (params.iv.byteLength !== 12) {
    throw new Error('Invalid AES-GCM nonce length.');
  }

  // Bind nonce embedded sequence/chunk coordinates to frame header coordinates
  const ivView = new DataView(params.iv.buffer, params.iv.byteOffset, params.iv.byteLength);
  const nonceTransferSeq = ivView.getUint32(4, true);
  const nonceChunkIndex = ivView.getUint32(8, true);
  if (
    nonceTransferSeq !== (params.transferSeq >>> 0) ||
    nonceChunkIndex !== (params.chunkIndex >>> 0)
  ) {
    throw new Error('Encrypted chunk nonce metadata mismatch. Rejecting tampered frame.');
  }

  const ivBuf = new ArrayBuffer(12);
  new Uint8Array(ivBuf).set(params.iv);

  const ctBuf = new ArrayBuffer(params.ciphertext.byteLength);
  new Uint8Array(ctBuf).set(params.ciphertext);

  const aadBuf = buildChunkAad({
    sessionKeyId: params.session.sessionKeyId,
    transferSeq: params.transferSeq,
    chunkIndex: params.chunkIndex,
    senderDeviceId: params.senderDeviceId,
    receiverDeviceId: params.receiverDeviceId,
  });

  try {
    const plainBuf = await getSubtle().decrypt(
      {
        name: 'AES-GCM',
        iv: ivBuf,
        additionalData: aadBuf,
        tagLength: 128,
      },
      params.session.chunkAesKey,
      ctBuf
    );
    return new Uint8Array(plainBuf);
  } catch {
    throw new Error(
      'AES-256-GCM authentication failed for received chunk. Transfer aborted to protect integrity.'
    );
  }
}

function buildControlNonce(salt4: Uint8Array, seq: number): Uint8Array {
  const iv = new Uint8Array(12);
  iv.set(salt4, 0);
  const view = new DataView(iv.buffer);
  const high = Math.floor(seq / 0x1_0000_0000);
  const low = seq >>> 0;
  view.setUint32(4, high >>> 0, false);
  view.setUint32(8, low, false);
  return iv;
}

function buildControlAad(params: {
  sessionKeyId: string;
  seq: number;
  senderDeviceId: string;
  receiverDeviceId: string;
}): ArrayBuffer {
  const text = `BF-CTRL-V1|${params.sessionKeyId}|${params.seq}|${params.senderDeviceId}|${params.receiverDeviceId}`;
  const bytes = new TextEncoder().encode(text);
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return buf;
}

export async function encryptControlMessage(
  session: DerivedE2EESession,
  message: unknown
): Promise<EncryptedControlEnvelope> {
  if (session.destroyed || !session.controlAesKey) {
    throw new Error('Cannot encrypt control message: E2EE session inactive.');
  }

  const seq = session.nextOutgoingControlSeq;
  session.nextOutgoingControlSeq += 1;

  const iv = buildControlNonce(session.controlSendSalt4, seq);
  const ivBuf = new ArrayBuffer(12);
  new Uint8Array(ivBuf).set(iv);

  const plainBytes = new TextEncoder().encode(JSON.stringify(message));
  const ptBuf = new ArrayBuffer(plainBytes.byteLength);
  new Uint8Array(ptBuf).set(plainBytes);

  const aadBuf = buildControlAad({
    sessionKeyId: session.sessionKeyId,
    seq,
    senderDeviceId: session.localDeviceId,
    receiverDeviceId: session.remoteDeviceId,
  });

  const cipherBuf = await getSubtle().encrypt(
    {
      name: 'AES-GCM',
      iv: ivBuf,
      additionalData: aadBuf,
      tagLength: 128,
    },
    session.controlAesKey,
    ptBuf
  );

  return {
    kind: 'e2ee-ctrl',
    seq,
    ivB64: bytesToBase64(iv),
    ctB64: bytesToBase64(new Uint8Array(cipherBuf)),
    senderDeviceId: session.localDeviceId,
    sessionKeyId: session.sessionKeyId,
  };
}

export async function decryptControlMessage(
  session: DerivedE2EESession,
  envelope: unknown
): Promise<{ ok: boolean; payload?: Record<string, unknown>; error?: string }> {
  if (session.destroyed || !session.controlAesKey) {
    return { ok: false, error: 'E2EE session inactive or expired.' };
  }
  if (!envelope || typeof envelope !== 'object') {
    return { ok: false, error: 'Malformed control envelope.' };
  }
  const env = envelope as Record<string, unknown>;
  if (
    env.kind !== 'e2ee-ctrl' ||
    typeof env.seq !== 'number' ||
    !Number.isInteger(env.seq) ||
    env.seq < 1 ||
    typeof env.ivB64 !== 'string' ||
    typeof env.ctB64 !== 'string' ||
    typeof env.senderDeviceId !== 'string' ||
    typeof env.sessionKeyId !== 'string'
  ) {
    return { ok: false, error: 'Invalid encrypted control envelope.' };
  }

  if (env.sessionKeyId !== session.sessionKeyId) {
    return { ok: false, error: 'Control message belongs to a different session key.' };
  }
  if (env.senderDeviceId !== session.remoteDeviceId) {
    return { ok: false, error: 'Control message sender identity mismatch.' };
  }
  if (env.seq <= session.highestIncomingControlSeq) {
    return { ok: false, error: 'Replayed or out-of-order encrypted control message rejected.' };
  }

  try {
    const iv = base64ToBytes(env.ivB64);
    if (iv.byteLength !== 12) {
      return { ok: false, error: 'Invalid control nonce length.' };
    }
    const ivBuf = new ArrayBuffer(12);
    new Uint8Array(ivBuf).set(iv);

    const ct = base64ToBytes(env.ctB64);
    const ctBuf = new ArrayBuffer(ct.byteLength);
    new Uint8Array(ctBuf).set(ct);

    const aadBuf = buildControlAad({
      sessionKeyId: session.sessionKeyId,
      seq: env.seq,
      senderDeviceId: session.remoteDeviceId,
      receiverDeviceId: session.localDeviceId,
    });

    const plainBuf = await getSubtle().decrypt(
      {
        name: 'AES-GCM',
        iv: ivBuf,
        additionalData: aadBuf,
        tagLength: 128,
      },
      session.controlAesKey,
      ctBuf
    );

    // Advance highest seen sequence only AFTER AES-GCM authentication succeeds
    session.highestIncomingControlSeq = env.seq;
    const text = new TextDecoder().decode(plainBuf);
    const decoded = JSON.parse(text) as unknown;
    if (!decoded || typeof decoded !== 'object') {
      return { ok: false, error: 'Decrypted control message is not a JSON object.' };
    }
    return { ok: true, payload: decoded as Record<string, unknown> };
  } catch {
    return {
      ok: false,
      error: 'AES-256-GCM authentication failed for control message.',
    };
  }
}
