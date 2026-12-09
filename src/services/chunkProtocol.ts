import { sanitizeRelativePath } from '../utils/folderScanner.ts';
import { IncrementalSha256, type Sha256SerializedState } from '../utils/sha256.ts';
import { transferStore } from './transferStore.ts';

export const BINARY_HEADER_BYTES = 12;
export const ENCRYPTED_BINARY_HEADER_BYTES = 24;
export const DEFAULT_CHUNK_SIZE_BYTES = 16 * 1024; // 16 KB conservative default
export const MIN_CHUNK_SIZE_BYTES = 8 * 1024;
export const MAX_CHUNK_SIZE_BYTES = 64 * 1024;
export const BUFFERED_AMOUNT_LOW_THRESHOLD = 256 * 1024; // 256 KB
export const BUFFERED_AMOUNT_HIGH_WATER = 1024 * 1024; // 1 MB
export const CHECKPOINT_BATCH_CHUNKS = 16; // Flush chunks to IndexedDB in 16-chunk batches

export function resolveConfiguredChunkSize(raw?: string | number): number {
  const parsed =
    typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(parsed)) return DEFAULT_CHUNK_SIZE_BYTES;
  return Math.min(MAX_CHUNK_SIZE_BYTES, Math.max(MIN_CHUNK_SIZE_BYTES, parsed));
}

export function sanitizeFilename(rawName: unknown): string {
  if (typeof rawName !== 'string') return 'unnamed-file';
  const stripped = rawName
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[/\\]+/g, '_')
    .replace(/\.\.+/g, '.')
    .trim()
    .slice(0, 220);
  return stripped || 'unnamed-file';
}

export function sanitizeMimeType(rawMime: unknown): string {
  if (typeof rawMime !== 'string') return 'application/octet-stream';
  const cleaned = rawMime.trim().toLowerCase();
  if (!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(cleaned)) {
    return 'application/octet-stream';
  }
  if (cleaned === 'text/html' || cleaned === 'application/xhtml+xml') {
    return 'application/octet-stream';
  }
  return cleaned;
}

export interface FileMetaControlMessage {
  kind: 'file-meta';
  transferId: string;
  transferKey: string;
  transferSeq: number;
  fileName: string;
  relativePath?: string;
  fileSize: number;
  mimeType: string;
  chunkSize: number;
  totalChunks: number;
}

export interface FileCompleteControlMessage {
  kind: 'file-complete';
  transferId: string;
  transferSeq: number;
  sha256: string;
  totalBytes: number;
  totalChunks: number;
}

export interface FileCancelControlMessage {
  kind: 'file-cancel';
  transferId: string;
  transferSeq: number;
  reason?: string;
}

export interface FilePauseControlMessage {
  kind: 'file-pause';
  transferId: string;
  transferSeq: number;
  pausedByNetwork?: boolean;
}

export interface FileResumeControlMessage {
  kind: 'file-resume';
  transferId: string;
  transferSeq: number;
}

export interface FolderEmptyControlMessage {
  kind: 'folder-empty';
  emptyFolders: string[];
}

export interface ResumeProbeControlMessage {
  kind: 'resume-probe';
  transferId: string;
  transferKey: string;
  transferSeq: number;
  fileName: string;
  relativePath?: string;
  fileSize: number;
  mimeType: string;
  chunkSize: number;
  totalChunks: number;
}

export interface ResumeAckControlMessage {
  kind: 'resume-ack';
  transferId: string;
  transferKey: string;
  transferSeq: number;
  accepted: boolean;
  nextChunkIndex: number;
  verifiedBytes: number;
  reason?: string;
}

export type TransferControlMessage =
  | FileMetaControlMessage
  | FileCompleteControlMessage
  | FileCancelControlMessage
  | FilePauseControlMessage
  | FileResumeControlMessage
  | FolderEmptyControlMessage
  | ResumeProbeControlMessage
  | ResumeAckControlMessage;

export function encodeBinaryChunkFrame(
  transferSeq: number,
  chunkIndex: number,
  payload: Uint8Array
): ArrayBuffer {
  const frame = new ArrayBuffer(BINARY_HEADER_BYTES + payload.byteLength);
  const view = new DataView(frame);
  view.setUint32(0, transferSeq >>> 0, true);
  view.setUint32(4, chunkIndex >>> 0, true);
  view.setUint32(8, payload.byteLength >>> 0, true);
  new Uint8Array(frame, BINARY_HEADER_BYTES).set(payload);
  return frame;
}

export function decodeBinaryChunkFrame(frame: ArrayBuffer): {
  transferSeq: number;
  chunkIndex: number;
  payload: Uint8Array;
} | null {
  if (frame.byteLength < BINARY_HEADER_BYTES) return null;
  const view = new DataView(frame);
  const transferSeq = view.getUint32(0, true);
  const chunkIndex = view.getUint32(4, true);
  const payloadLength = view.getUint32(8, true);

  if (BINARY_HEADER_BYTES + payloadLength !== frame.byteLength) {
    return null;
  }

  return {
    transferSeq,
    chunkIndex,
    payload: new Uint8Array(frame, BINARY_HEADER_BYTES, payloadLength),
  };
}

/**
 * Encodes an AES-256-GCM encrypted chunk frame:
 * [0..4): transferSeq (uint32 LE)
 * [4..8): chunkIndex (uint32 LE)
 * [8..20): 12-byte AES-GCM IV
 * [20..24): ciphertext byte length (uint32 LE)
 * [24..): AES-256-GCM ciphertext + 16-byte authentication tag
 */
export function encodeEncryptedBinaryChunkFrame(
  transferSeq: number,
  chunkIndex: number,
  iv: Uint8Array,
  ciphertext: Uint8Array
): ArrayBuffer {
  if (iv.byteLength !== 12) {
    throw new Error('Encrypted chunk frame requires a 12-byte IV.');
  }
  const frame = new ArrayBuffer(ENCRYPTED_BINARY_HEADER_BYTES + ciphertext.byteLength);
  const view = new DataView(frame);
  view.setUint32(0, transferSeq >>> 0, true);
  view.setUint32(4, chunkIndex >>> 0, true);
  new Uint8Array(frame, 8, 12).set(iv);
  view.setUint32(20, ciphertext.byteLength >>> 0, true);
  new Uint8Array(frame, ENCRYPTED_BINARY_HEADER_BYTES).set(ciphertext);
  return frame;
}

export function decodeEncryptedBinaryChunkFrame(frame: ArrayBuffer): {
  transferSeq: number;
  chunkIndex: number;
  iv: Uint8Array;
  ciphertext: Uint8Array;
} | null {
  if (frame.byteLength < ENCRYPTED_BINARY_HEADER_BYTES + 16) return null;
  const view = new DataView(frame);
  const transferSeq = view.getUint32(0, true);
  const chunkIndex = view.getUint32(4, true);
  const iv = new Uint8Array(frame, 8, 12);
  const ciphertextLength = view.getUint32(20, true);

  if (ENCRYPTED_BINARY_HEADER_BYTES + ciphertextLength !== frame.byteLength) {
    return null;
  }

  return {
    transferSeq,
    chunkIndex,
    iv,
    ciphertext: new Uint8Array(frame, ENCRYPTED_BINARY_HEADER_BYTES, ciphertextLength),
  };
}

/**
 * Prevents replay of encrypted chunk frames or nonce reuse within a transfer sequence.
 */
export class ReplayChunkTracker {
  private readonly seenBySeq = new Map<number, Set<number>>();

  markIfUnseen(transferSeq: number, chunkIndex: number): boolean {
    let seen = this.seenBySeq.get(transferSeq);
    if (!seen) {
      seen = new Set<number>();
      this.seenBySeq.set(transferSeq, seen);
    }
    if (seen.has(chunkIndex)) {
      return false;
    }
    seen.add(chunkIndex);
    return true;
  }

  seedCompletedRange(transferSeq: number, count: number): void {
    const seen = new Set<number>();
    for (let i = 0; i < count; i += 1) {
      seen.add(i);
    }
    this.seenBySeq.set(transferSeq, seen);
  }

  clearTransfer(transferSeq: number): void {
    this.seenBySeq.delete(transferSeq);
  }

  clearAll(): void {
    this.seenBySeq.clear();
  }
}

export function validateFileMetaMessage(
  raw: unknown
): FileMetaControlMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.kind !== 'file-meta') return null;

  if (
    typeof obj.transferId !== 'string' ||
    obj.transferId.length < 4 ||
    obj.transferId.length > 80
  ) {
    return null;
  }
  if (
    typeof obj.transferSeq !== 'number' ||
    !Number.isInteger(obj.transferSeq) ||
    obj.transferSeq < 1
  ) {
    return null;
  }
  if (
    typeof obj.fileSize !== 'number' ||
    !Number.isFinite(obj.fileSize) ||
    obj.fileSize < 0 ||
    obj.fileSize > 4 * 1024 * 1024 * 1024
  ) {
    return null;
  }
  if (
    typeof obj.chunkSize !== 'number' ||
    !Number.isInteger(obj.chunkSize) ||
    obj.chunkSize < MIN_CHUNK_SIZE_BYTES ||
    obj.chunkSize > MAX_CHUNK_SIZE_BYTES
  ) {
    return null;
  }

  const expectedTotalChunks =
    obj.fileSize === 0 ? 0 : Math.ceil(obj.fileSize / obj.chunkSize);
  if (
    typeof obj.totalChunks !== 'number' ||
    !Number.isInteger(obj.totalChunks) ||
    obj.totalChunks !== expectedTotalChunks
  ) {
    return null;
  }

  const fileName = sanitizeFilename(obj.fileName);
  const sanitizedRel =
    typeof obj.relativePath === 'string'
      ? sanitizeRelativePath(obj.relativePath)
      : '';
  const relativePath =
    sanitizedRel && sanitizedRel !== fileName ? sanitizedRel : undefined;
  const transferKey =
    typeof obj.transferKey === 'string' && obj.transferKey.length >= 6
      ? obj.transferKey.slice(0, 120)
      : obj.transferId;

  return {
    kind: 'file-meta',
    transferId: obj.transferId,
    transferKey,
    transferSeq: obj.transferSeq,
    fileName,
    relativePath,
    fileSize: obj.fileSize,
    mimeType: sanitizeMimeType(obj.mimeType),
    chunkSize: obj.chunkSize,
    totalChunks: obj.totalChunks,
  };
}

export function validateResumeProbeMessage(
  raw: unknown
): ResumeProbeControlMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.kind !== 'resume-probe') return null;

  const asMeta = validateFileMetaMessage({ ...obj, kind: 'file-meta' });
  if (!asMeta) return null;

  return {
    kind: 'resume-probe',
    transferId: asMeta.transferId,
    transferKey: asMeta.transferKey,
    transferSeq: asMeta.transferSeq,
    fileName: asMeta.fileName,
    relativePath: asMeta.relativePath,
    fileSize: asMeta.fileSize,
    mimeType: asMeta.mimeType,
    chunkSize: asMeta.chunkSize,
    totalChunks: asMeta.totalChunks,
  };
}

export class IncomingFileAssembler {
  readonly meta: FileMetaControlMessage;
  private memoryChunks = new Map<number, Uint8Array<ArrayBuffer>>();
  private pendingPersistBatch: Array<{ chunkIndex: number; data: ArrayBuffer }> = [];
  private persistedChunkCount = 0;
  private readonly seenIndices = new Set<number>();
  private hasher: IncrementalSha256;
  private _bytesReceived = 0;
  private _closed = false;
  private persistChain: Promise<void> = Promise.resolve();
  private roomCode: string;
  private peerIdentityFingerprint?: string;

  constructor(
    meta: FileMetaControlMessage,
    options?: {
      roomCode?: string;
      peerIdentityFingerprint?: string;
      persistedChunkCount?: number;
      verifiedBytes?: number;
      sha256State?: Sha256SerializedState;
    }
  ) {
    this.meta = meta;
    this.roomCode = options?.roomCode ?? 'Paired Room';
    this.peerIdentityFingerprint = options?.peerIdentityFingerprint;
    if (options && options.persistedChunkCount && options.persistedChunkCount > 0) {
      this.persistedChunkCount = options.persistedChunkCount;
      this._bytesReceived = options.verifiedBytes ?? 0;
      for (let i = 0; i < options.persistedChunkCount; i += 1) {
        this.seenIndices.add(i);
      }
      this.hasher = options.sha256State
        ? IncrementalSha256.restoreState(options.sha256State)
        : new IncrementalSha256();
    } else {
      this.hasher = new IncrementalSha256();
    }
  }

  get bytesReceived(): number {
    return this._bytesReceived;
  }

  get chunkCount(): number {
    return this.seenIndices.size;
  }

  get nextContiguousChunkIndex(): number {
    let idx = 0;
    while (this.seenIndices.has(idx) && idx < this.meta.totalChunks) {
      idx += 1;
    }
    return idx;
  }

  appendChunk(chunkIndex: number, payload: Uint8Array): {
    accepted: boolean;
    duplicate?: boolean;
    error?: string;
  } {
    if (this._closed) {
      return { accepted: false, error: 'Transfer already closed.' };
    }
    if (chunkIndex < 0 || chunkIndex >= this.meta.totalChunks) {
      return { accepted: false, error: 'Chunk index out of bounds.' };
    }
    if (this.seenIndices.has(chunkIndex)) {
      return { accepted: false, duplicate: true };
    }
    if (this._bytesReceived + payload.byteLength > this.meta.fileSize) {
      return { accepted: false, error: 'Received bytes exceed declared file size.' };
    }

    const bufferCopy = new ArrayBuffer(payload.byteLength);
    const copy = new Uint8Array(bufferCopy);
    copy.set(payload);

    this.seenIndices.add(chunkIndex);
    this.memoryChunks.set(chunkIndex, copy);
    this.pendingPersistBatch.push({ chunkIndex, data: bufferCopy });
    this.hasher.update(copy);
    this._bytesReceived += copy.byteLength;

    if (
      this.pendingPersistBatch.length >= CHECKPOINT_BATCH_CHUNKS &&
      transferStore.isIndexedDbAvailable
    ) {
      this.queueCheckpointFlush();
    }

    return { accepted: true };
  }

  private queueCheckpointFlush(): void {
    const batch = this.pendingPersistBatch.splice(0, this.pendingPersistBatch.length);
    if (batch.length === 0) return;

    const contiguous = this.nextContiguousChunkIndex;
    const sha256State = this.hasher.exportState();
    const bytesSnapshot = this._bytesReceived;

    this.persistChain = this.persistChain.then(async () => {
      await transferStore.saveChunksBatch(this.meta.transferKey, batch, {
        transferKey: this.meta.transferKey,
        fileName: this.meta.fileName,
        relativePath: this.meta.relativePath,
        fileSize: this.meta.fileSize,
        mimeType: this.meta.mimeType,
        chunkSize: this.meta.chunkSize,
        totalChunks: this.meta.totalChunks,
        nextChunkIndex: contiguous,
        verifiedBytes: bytesSnapshot,
        sha256State,
        roomCode: this.roomCode,
        peerIdentityFingerprint: this.peerIdentityFingerprint,
        direction: 'incoming',
        updatedAt: Date.now(),
      });

      // Evict flushed contiguous chunks from RAM to keep memory footprint low
      for (const item of batch) {
        if (item.chunkIndex < contiguous) {
          this.memoryChunks.delete(item.chunkIndex);
          if (item.chunkIndex + 1 > this.persistedChunkCount) {
            this.persistedChunkCount = item.chunkIndex + 1;
          }
        }
      }
    });
  }

  async flushCheckpoint(): Promise<{
    nextChunkIndex: number;
    verifiedBytes: number;
  }> {
    this.queueCheckpointFlush();
    await this.persistChain;
    return {
      nextChunkIndex: this.nextContiguousChunkIndex,
      verifiedBytes: this._bytesReceived,
    };
  }

  /**
   * Synchronous finalize path (used when all chunks remain in RAM, e.g. small files or tests).
   */
  finalize(expectedSha256: string): {
    ok: boolean;
    blob?: Blob;
    sha256?: string;
    integrityVerified?: boolean;
    error?: string;
  } {
    if (this._closed) {
      return { ok: false, error: 'Transfer already finalized.' };
    }
    this._closed = true;

    if (this._bytesReceived !== this.meta.fileSize) {
      this.release();
      return {
        ok: false,
        error: `Size mismatch: received ${this._bytesReceived} of ${this.meta.fileSize} bytes.`,
      };
    }

    if (this.seenIndices.size !== this.meta.totalChunks) {
      this.release();
      return {
        ok: false,
        error: `Missing chunks: received ${this.seenIndices.size} of ${this.meta.totalChunks}.`,
      };
    }

    const actualSha256 = this.hasher.digestHex();
    const integrityVerified =
      Boolean(expectedSha256) && actualSha256 === expectedSha256.toLowerCase();

    const orderedParts: Uint8Array<ArrayBuffer>[] = [];
    for (let i = 0; i < this.meta.totalChunks; i += 1) {
      const part = this.memoryChunks.get(i);
      if (!part) {
        this.release();
        return {
          ok: false,
          error: `Missing chunk ${i} in memory buffer.`,
        };
      }
      orderedParts.push(part);
    }

    const blob = new Blob(orderedParts, { type: this.meta.mimeType });
    this.memoryChunks.clear();
    this.pendingPersistBatch = [];
    this.seenIndices.clear();

    if (!integrityVerified) {
      return {
        ok: false,
        sha256: actualSha256,
        integrityVerified: false,
        error: 'SHA-256 integrity verification failed between sender and receiver.',
      };
    }

    return {
      ok: true,
      blob,
      sha256: actualSha256,
      integrityVerified: true,
    };
  }

  /**
   * Async finalize supporting files whose earlier chunks were evicted to IndexedDB.
   */
  async finalizeAsync(expectedSha256: string): Promise<{
    ok: boolean;
    blob?: Blob;
    sha256?: string;
    integrityVerified?: boolean;
    error?: string;
  }> {
    if (this._closed) {
      return { ok: false, error: 'Transfer already finalized.' };
    }

    await this.persistChain;

    if (this.persistedChunkCount === 0) {
      const syncResult = this.finalize(expectedSha256);
      void transferStore.deleteCheckpoint(this.meta.transferKey);
      return syncResult;
    }

    this._closed = true;

    if (this._bytesReceived !== this.meta.fileSize) {
      this.release();
      void transferStore.deleteCheckpoint(this.meta.transferKey);
      return {
        ok: false,
        error: `Size mismatch: received ${this._bytesReceived} of ${this.meta.fileSize} bytes.`,
      };
    }

    if (this.seenIndices.size !== this.meta.totalChunks) {
      this.release();
      void transferStore.deleteCheckpoint(this.meta.transferKey);
      return {
        ok: false,
        error: `Missing chunks: received ${this.seenIndices.size} of ${this.meta.totalChunks}.`,
      };
    }

    const actualSha256 = this.hasher.digestHex();
    const integrityVerified =
      Boolean(expectedSha256) && actualSha256 === expectedSha256.toLowerCase();

    if (!integrityVerified) {
      this.release();
      void transferStore.deleteCheckpoint(this.meta.transferKey);
      return {
        ok: false,
        sha256: actualSha256,
        integrityVerified: false,
        error: 'SHA-256 integrity verification failed between sender and receiver.',
      };
    }

    const persisted = await transferStore.readPersistedChunks(
      this.meta.transferKey,
      this.persistedChunkCount
    );
    if (!persisted) {
      this.release();
      void transferStore.deleteCheckpoint(this.meta.transferKey);
      return {
        ok: false,
        error: 'Failed to reconstruct persisted chunks from IndexedDB storage.',
      };
    }

    const parts: BlobPart[] = [...persisted];
    for (let i = this.persistedChunkCount; i < this.meta.totalChunks; i += 1) {
      const mem = this.memoryChunks.get(i);
      if (!mem) {
        this.release();
        void transferStore.deleteCheckpoint(this.meta.transferKey);
        return {
          ok: false,
          error: `Missing trailing chunk ${i} during final assembly.`,
        };
      }
      parts.push(mem);
    }

    const blob = new Blob(parts, { type: this.meta.mimeType });
    this.memoryChunks.clear();
    this.pendingPersistBatch = [];
    this.seenIndices.clear();
    void transferStore.deleteCheckpoint(this.meta.transferKey);

    return {
      ok: true,
      blob,
      sha256: actualSha256,
      integrityVerified: true,
    };
  }

  release(deletePersisted = false): void {
    this._closed = true;
    this.memoryChunks.clear();
    this.pendingPersistBatch = [];
    this.seenIndices.clear();
    if (deletePersisted) {
      void transferStore.deleteCheckpoint(this.meta.transferKey);
    }
  }
}
