/**
 * Incremental FIPS 180-4 SHA-256 hasher for O(1) memory streaming integrity
 * verification across arbitrarily large files.
 */
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

export interface Sha256SerializedState {
  state: number[];
  buffer: number[];
  bufferLen: number;
  totalBytes: number;
  finalized: boolean;
}

export class IncrementalSha256 {
  private readonly state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  private readonly buffer = new Uint8Array(64);
  private readonly w = new Uint32Array(64);
  private bufferLen = 0;
  private totalBytes = 0;
  private finalized = false;

  exportState(): Sha256SerializedState {
    return {
      state: Array.from(this.state),
      buffer: Array.from(this.buffer.subarray(0, this.bufferLen)),
      bufferLen: this.bufferLen,
      totalBytes: this.totalBytes,
      finalized: this.finalized,
    };
  }

  static restoreState(saved: Sha256SerializedState): IncrementalSha256 {
    const instance = new IncrementalSha256();
    if (Array.isArray(saved.state) && saved.state.length === 8) {
      for (let i = 0; i < 8; i += 1) {
        instance.state[i] = saved.state[i] >>> 0;
      }
    }
    const len = Math.max(0, Math.min(63, saved.bufferLen | 0));
    if (Array.isArray(saved.buffer)) {
      for (let i = 0; i < len && i < saved.buffer.length; i += 1) {
        instance.buffer[i] = saved.buffer[i] & 0xff;
      }
    }
    instance.bufferLen = len;
    instance.totalBytes = Math.max(0, Number(saved.totalBytes) || 0);
    instance.finalized = Boolean(saved.finalized);
    return instance;
  }

  update(chunk: Uint8Array): this {
    if (this.finalized) {
      throw new Error('Cannot update finalized SHA-256 instance');
    }

    let offset = 0;
    const len = chunk.length;
    this.totalBytes += len;

    if (this.bufferLen > 0) {
      const needed = 64 - this.bufferLen;
      if (len < needed) {
        this.buffer.set(chunk, this.bufferLen);
        this.bufferLen += len;
        return this;
      }
      this.buffer.set(chunk.subarray(0, needed), this.bufferLen);
      this.compress(this.buffer, 0);
      this.bufferLen = 0;
      offset = needed;
    }

    while (offset + 64 <= len) {
      this.compress(chunk, offset);
      offset += 64;
    }

    if (offset < len) {
      this.buffer.set(chunk.subarray(offset), 0);
      this.bufferLen = len - offset;
    }

    return this;
  }

  digestHex(): string {
    if (!this.finalized) {
      this.finalized = true;
      const bitLen = this.totalBytes * 8;
      const padBuf = new Uint8Array(this.bufferLen < 56 ? 64 : 128);
      padBuf.set(this.buffer.subarray(0, this.bufferLen), 0);
      padBuf[this.bufferLen] = 0x80;

      const view = new DataView(padBuf.buffer);
      const hi = Math.floor(bitLen / 0x100000000);
      const lo = bitLen >>> 0;
      view.setUint32(padBuf.length - 8, hi, false);
      view.setUint32(padBuf.length - 4, lo, false);

      this.compress(padBuf, 0);
      if (padBuf.length === 128) {
        this.compress(padBuf, 64);
      }
    }

    let hex = '';
    for (let i = 0; i < 8; i += 1) {
      hex += (this.state[i] >>> 0).toString(16).padStart(8, '0');
    }
    return hex;
  }

  private compress(block: Uint8Array, offset: number): void {
    const w = this.w;
    for (let i = 0; i < 16; i += 1) {
      const j = offset + i * 4;
      w[i] =
        ((block[j] << 24) |
          (block[j + 1] << 16) |
          (block[j + 2] << 8) |
          block[j + 3]) >>>
        0;
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = this.state[0];
    let b = this.state[1];
    let c = this.state[2];
    let d = this.state[3];
    let e = this.state[4];
    let f = this.state[5];
    let g = this.state[6];
    let h = this.state[7];

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this.state[0] = (this.state[0] + a) >>> 0;
    this.state[1] = (this.state[1] + b) >>> 0;
    this.state[2] = (this.state[2] + c) >>> 0;
    this.state[3] = (this.state[3] + d) >>> 0;
    this.state[4] = (this.state[4] + e) >>> 0;
    this.state[5] = (this.state[5] + f) >>> 0;
    this.state[6] = (this.state[6] + g) >>> 0;
    this.state[7] = (this.state[7] + h) >>> 0;
  }
}
