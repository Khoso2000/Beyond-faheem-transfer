import type { TransferHistoryEntry, TrustedPeerRecord } from '../types/transfer.ts';
import type { Sha256SerializedState } from '../utils/sha256.ts';
import {
  generateIdentityKeyPair,
  type LocalIdentityKeyRecord,
} from './e2eeCrypto.ts';

export interface TransferCheckpointRecord {
  transferKey: string;
  fileName: string;
  relativePath?: string;
  fileSize: number;
  mimeType: string;
  chunkSize: number;
  totalChunks: number;
  nextChunkIndex: number;
  verifiedBytes: number;
  sha256State: Sha256SerializedState;
  roomCode: string;
  direction: 'outgoing' | 'incoming';
  peerIdentityFingerprint?: string;
  updatedAt: number;
}

export interface PersistedChunkRecord {
  transferKey: string;
  chunkIndex: number;
  data: ArrayBuffer;
}

const DB_NAME = 'beyond-faheem-transfer-db';
const DB_VERSION = 2;
const STORE_CHECKPOINTS = 'transfer_checkpoints';
const STORE_CHUNKS = 'transfer_chunks';
const STORE_HISTORY = 'transfer_history';
const STORE_IDENTITY = 'device_identity';
const STORE_TRUSTED_PEERS = 'trusted_peers';

const MAX_HISTORY_ENTRIES = 250;
const STALE_CHECKPOINT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

class TransferStoreService {
  private dbPromise: Promise<IDBDatabase | null> | null = null;

  // Fallback in-memory stores for Node tests or browsers blocking IndexedDB
  private memoryCheckpoints = new Map<string, TransferCheckpointRecord>();
  private memoryChunks = new Map<string, Map<number, ArrayBuffer>>();
  private memoryHistory: TransferHistoryEntry[] = [];
  private memoryIdentity: LocalIdentityKeyRecord | null = null;
  private memoryTrustedPeers = new Map<string, TrustedPeerRecord>();

  get isIndexedDbAvailable(): boolean {
    return typeof indexedDB !== 'undefined';
  }

  private async getDb(): Promise<IDBDatabase | null> {
    if (!this.isIndexedDbAvailable) return null;
    if (!this.dbPromise) {
      this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
        try {
          const req = indexedDB.open(DB_NAME, DB_VERSION);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_CHECKPOINTS)) {
              db.createObjectStore(STORE_CHECKPOINTS, { keyPath: 'transferKey' });
            }
            if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
              const chunksStore = db.createObjectStore(STORE_CHUNKS, {
                keyPath: ['transferKey', 'chunkIndex'],
              });
              chunksStore.createIndex('byTransferKey', 'transferKey', {
                unique: false,
              });
            }
            if (!db.objectStoreNames.contains(STORE_HISTORY)) {
              const historyStore = db.createObjectStore(STORE_HISTORY, {
                keyPath: 'id',
              });
              historyStore.createIndex('byTimestamp', 'timestamp', {
                unique: false,
              });
            }
            if (!db.objectStoreNames.contains(STORE_IDENTITY)) {
              db.createObjectStore(STORE_IDENTITY, { keyPath: 'id' });
            }
            if (!db.objectStoreNames.contains(STORE_TRUSTED_PEERS)) {
              db.createObjectStore(STORE_TRUSTED_PEERS, { keyPath: 'deviceId' });
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    }
    return this.dbPromise;
  }

  async saveCheckpointMetadata(record: TransferCheckpointRecord): Promise<void> {
    this.memoryCheckpoints.set(record.transferKey, record);
    const db = await this.getDb();
    if (!db) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction([STORE_CHECKPOINTS], 'readwrite');
        tx.objectStore(STORE_CHECKPOINTS).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async saveChunksBatch(
    transferKey: string,
    chunks: Array<{ chunkIndex: number; data: ArrayBuffer }>,
    checkpoint: TransferCheckpointRecord
  ): Promise<void> {
    this.memoryCheckpoints.set(transferKey, checkpoint);
    let chunkMap = this.memoryChunks.get(transferKey);
    if (!chunkMap) {
      chunkMap = new Map<number, ArrayBuffer>();
      this.memoryChunks.set(transferKey, chunkMap);
    }
    for (const chunk of chunks) {
      chunkMap.set(chunk.chunkIndex, chunk.data);
    }

    const db = await this.getDb();
    if (!db) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction([STORE_CHUNKS, STORE_CHECKPOINTS], 'readwrite');
        const chunkStore = tx.objectStore(STORE_CHUNKS);
        for (const chunk of chunks) {
          chunkStore.put({
            transferKey,
            chunkIndex: chunk.chunkIndex,
            data: chunk.data,
          } satisfies PersistedChunkRecord);
        }
        tx.objectStore(STORE_CHECKPOINTS).put(checkpoint);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async getCheckpoint(
    transferKey: string
  ): Promise<TransferCheckpointRecord | null> {
    const db = await this.getDb();
    if (!db) {
      return this.memoryCheckpoints.get(transferKey) ?? null;
    }

    return new Promise<TransferCheckpointRecord | null>((resolve) => {
      try {
        const tx = db.transaction([STORE_CHECKPOINTS], 'readonly');
        const req = tx.objectStore(STORE_CHECKPOINTS).get(transferKey);
        req.onsuccess = () =>
          resolve((req.result as TransferCheckpointRecord | undefined) ?? null);
        req.onerror = () =>
          resolve(this.memoryCheckpoints.get(transferKey) ?? null);
      } catch {
        resolve(this.memoryCheckpoints.get(transferKey) ?? null);
      }
    });
  }

  async readPersistedChunks(
    transferKey: string,
    expectedCount: number
  ): Promise<ArrayBuffer[] | null> {
    const db = await this.getDb();
    if (!db) {
      const mem = this.memoryChunks.get(transferKey);
      if (!mem || mem.size < expectedCount) return null;
      const out: ArrayBuffer[] = [];
      for (let i = 0; i < expectedCount; i += 1) {
        const item = mem.get(i);
        if (!item) return null;
        out.push(item);
      }
      return out;
    }

    return new Promise<ArrayBuffer[] | null>((resolve) => {
      try {
        const tx = db.transaction([STORE_CHUNKS], 'readonly');
        const store = tx.objectStore(STORE_CHUNKS);
        const index = store.index('byTransferKey');
        const range = IDBKeyRange.only(transferKey);
        const map = new Map<number, ArrayBuffer>();
        const req = index.openCursor(range);
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            const val = cursor.value as PersistedChunkRecord;
            map.set(val.chunkIndex, val.data);
            cursor.continue();
            return;
          }
          if (map.size < expectedCount) {
            resolve(null);
            return;
          }
          const ordered: ArrayBuffer[] = [];
          for (let i = 0; i < expectedCount; i += 1) {
            const chunk = map.get(i);
            if (!chunk) {
              resolve(null);
              return;
            }
            ordered.push(chunk);
          }
          resolve(ordered);
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async deleteCheckpoint(transferKey: string): Promise<void> {
    this.memoryCheckpoints.delete(transferKey);
    this.memoryChunks.delete(transferKey);

    const db = await this.getDb();
    if (!db) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction([STORE_CHECKPOINTS, STORE_CHUNKS], 'readwrite');
        tx.objectStore(STORE_CHECKPOINTS).delete(transferKey);
        const index = tx.objectStore(STORE_CHUNKS).index('byTransferKey');
        const range = IDBKeyRange.only(transferKey);
        const req = index.openKeyCursor(range);
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            tx.objectStore(STORE_CHUNKS).delete(cursor.primaryKey);
            cursor.continue();
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async purgeStaleCheckpoints(): Promise<void> {
    const cutoff = Date.now() - STALE_CHECKPOINT_TTL_MS;
    for (const [key, rec] of this.memoryCheckpoints.entries()) {
      if (rec.updatedAt < cutoff) {
        this.memoryCheckpoints.delete(key);
        this.memoryChunks.delete(key);
      }
    }

    const db = await this.getDb();
    if (!db) return;

    const staleKeys: string[] = [];
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction([STORE_CHECKPOINTS], 'readonly');
        const req = tx.objectStore(STORE_CHECKPOINTS).openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            const rec = cursor.value as TransferCheckpointRecord;
            if (rec.updatedAt < cutoff) {
              staleKeys.push(rec.transferKey);
            }
            cursor.continue();
          } else {
            resolve();
          }
        };
        req.onerror = () => resolve();
      } catch {
        resolve();
      }
    });

    for (const key of staleKeys) {
      await this.deleteCheckpoint(key);
    }
  }

  /**
   * Stores metadata-only transfer history (never binary file bytes).
   */
  async addHistoryEntry(entry: TransferHistoryEntry): Promise<void> {
    const cleanEntry: TransferHistoryEntry = {
      id: entry.id,
      fileName: entry.fileName,
      relativePath: entry.relativePath,
      fileSize: entry.fileSize,
      direction: entry.direction,
      timestamp: entry.timestamp,
      deviceName: entry.deviceName,
      durationMs: Math.max(0, Math.round(entry.durationMs)),
      status: entry.status,
      integrityVerified: Boolean(entry.integrityVerified),
      sha256: entry.sha256,
      errorMessage: entry.errorMessage,
    };

    this.memoryHistory = [
      cleanEntry,
      ...this.memoryHistory.filter((h) => h.id !== cleanEntry.id),
    ].slice(0, MAX_HISTORY_ENTRIES);

    const db = await this.getDb();
    if (!db) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction([STORE_HISTORY], 'readwrite');
        tx.objectStore(STORE_HISTORY).put(cleanEntry);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async getHistory(): Promise<TransferHistoryEntry[]> {
    const db = await this.getDb();
    if (!db) {
      return [...this.memoryHistory].sort((a, b) => b.timestamp - a.timestamp);
    }

    return new Promise<TransferHistoryEntry[]>((resolve) => {
      try {
        const tx = db.transaction([STORE_HISTORY], 'readonly');
        const req = tx.objectStore(STORE_HISTORY).getAll();
        req.onsuccess = () => {
          const rows = (req.result as TransferHistoryEntry[]) || [];
          rows.sort((a, b) => b.timestamp - a.timestamp);
          resolve(rows.slice(0, MAX_HISTORY_ENTRIES));
        };
        req.onerror = () =>
          resolve([...this.memoryHistory].sort((a, b) => b.timestamp - a.timestamp));
      } catch {
        resolve([...this.memoryHistory].sort((a, b) => b.timestamp - a.timestamp));
      }
    });
  }

  async clearHistory(): Promise<void> {
    this.memoryHistory = [];
    const db = await this.getDb();
    if (!db) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction([STORE_HISTORY], 'readwrite');
        tx.objectStore(STORE_HISTORY).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  /**
   * Loads or generates the persistent ECDSA P-256 device identity key pair.
   * Private key stays non-extractable inside Web Crypto / IndexedDB.
   */
  async getOrCreateLocalIdentity(): Promise<LocalIdentityKeyRecord> {
    if (this.memoryIdentity) {
      return this.memoryIdentity;
    }

    const db = await this.getDb();
    if (db) {
      const stored = await new Promise<LocalIdentityKeyRecord | null>((resolve) => {
        try {
          const tx = db.transaction([STORE_IDENTITY], 'readonly');
          const req = tx.objectStore(STORE_IDENTITY).get('local');
          req.onsuccess = () =>
            resolve((req.result as LocalIdentityKeyRecord | undefined) ?? null);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });

      if (
        stored &&
        stored.privateKey &&
        stored.publicKey &&
        typeof stored.fingerprint === 'string' &&
        typeof stored.publicSpkiB64 === 'string'
      ) {
        this.memoryIdentity = stored;
        return stored;
      }
    }

    const generated = await generateIdentityKeyPair();
    this.memoryIdentity = generated;

    if (db) {
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction([STORE_IDENTITY], 'readwrite');
          tx.objectStore(STORE_IDENTITY).put(generated);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      });
    }

    return generated;
  }

  async rotateLocalIdentity(): Promise<LocalIdentityKeyRecord> {
    const generated = await generateIdentityKeyPair();
    this.memoryIdentity = generated;
    const db = await this.getDb();
    if (db) {
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction([STORE_IDENTITY], 'readwrite');
          tx.objectStore(STORE_IDENTITY).put(generated);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      });
    }
    return generated;
  }

  async getTrustedPeer(deviceId: string): Promise<TrustedPeerRecord | null> {
    const mem = this.memoryTrustedPeers.get(deviceId);
    const db = await this.getDb();
    if (!db) {
      return mem ?? null;
    }

    return new Promise<TrustedPeerRecord | null>((resolve) => {
      try {
        const tx = db.transaction([STORE_TRUSTED_PEERS], 'readonly');
        const req = tx.objectStore(STORE_TRUSTED_PEERS).get(deviceId);
        req.onsuccess = () => {
          const rec = (req.result as TrustedPeerRecord | undefined) ?? mem ?? null;
          if (rec) this.memoryTrustedPeers.set(deviceId, rec);
          resolve(rec);
        };
        req.onerror = () => resolve(mem ?? null);
      } catch {
        resolve(mem ?? null);
      }
    });
  }

  async checkPeerIdentity(
    deviceId: string,
    fingerprint: string
  ): Promise<{
    trustStatus: 'trusted' | 'unverified' | 'changed';
    previousFingerprint: string | null;
  }> {
    const existing = await this.getTrustedPeer(deviceId);
    if (!existing) {
      return { trustStatus: 'unverified', previousFingerprint: null };
    }
    if (existing.fingerprint !== fingerprint) {
      return {
        trustStatus: 'changed',
        previousFingerprint: existing.fingerprint,
      };
    }

    const updated: TrustedPeerRecord = {
      ...existing,
      lastSeenAt: Date.now(),
    };
    await this.saveTrustedPeerRecord(updated);
    return { trustStatus: 'trusted', previousFingerprint: null };
  }

  async trustPeer(
    deviceId: string,
    fingerprint: string,
    label: string
  ): Promise<TrustedPeerRecord> {
    const now = Date.now();
    const record: TrustedPeerRecord = {
      deviceId,
      fingerprint,
      label: label.slice(0, 64),
      verifiedAt: now,
      lastSeenAt: now,
    };
    await this.saveTrustedPeerRecord(record);
    return record;
  }

  async untrustPeer(deviceId: string): Promise<void> {
    this.memoryTrustedPeers.delete(deviceId);
    const db = await this.getDb();
    if (!db) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction([STORE_TRUSTED_PEERS], 'readwrite');
        tx.objectStore(STORE_TRUSTED_PEERS).delete(deviceId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async clearTrustedPeers(): Promise<void> {
    this.memoryTrustedPeers.clear();
    const db = await this.getDb();
    if (!db) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction([STORE_TRUSTED_PEERS], 'readwrite');
        tx.objectStore(STORE_TRUSTED_PEERS).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  private async saveTrustedPeerRecord(record: TrustedPeerRecord): Promise<void> {
    this.memoryTrustedPeers.set(record.deviceId, record);
    const db = await this.getDb();
    if (!db) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction([STORE_TRUSTED_PEERS], 'readwrite');
        tx.objectStore(STORE_TRUSTED_PEERS).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}

export const transferStore = new TransferStoreService();
