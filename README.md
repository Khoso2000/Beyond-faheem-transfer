# Beyond Faheem Transfer — Phase 6 (End-to-End Encryption, Peer Verification & Security)

> **Tagline:** *Send Anything. Anywhere. Instantly.*

Beyond Faheem Transfer is an end-to-end encrypted peer-to-peer file and folder transfer web application built with **React, TypeScript, Tailwind CSS, Node.js, Express, Socket.IO, Web Crypto API (ECDH P-256, ECDSA P-256, HKDF-SHA-256, AES-256-GCM), WebRTC DataChannels, IndexedDB, streaming `fflate` ZIP packaging, and coturn HMAC-SHA1 TURN relay support**.

---

## Implemented Architecture (Phases 1–6)

- **Phase 1 — UI & File Staging**: Responsive dark/light theme interface, drag-and-drop multi-file picker, local image previews, and transfer dashboard.
- **Phase 2 — Real-Time Discovery & Signaling (`backend/src/`)**: Socket.IO device registration, online device presence, server-generated Room IDs (`BF-XXXX-XXXX`), QR pairing + live camera QR scanning (`jsqr`), 6-digit pairing codes with rate limits and expiration, and host Accept/Reject authorization.
- **Phase 3 — Real WebRTC DataChannel File Transfer (`src/services/webrtcEngine.ts`, `src/services/chunkProtocol.ts`)**: Binary `RTCDataChannel` (`arraybuffer`, zero base64), backpressure throttling (`256 KB` / `1 MB`), O(1)-memory incremental SHA-256 verification, and explicit receiver download consent.
- **Phase 4 — Large Files, Folders, Checkpoints & History (`src/utils/folderScanner.ts`, `src/services/transferStore.ts`, `src/utils/zipDownloader.ts`)**: Nested folder hierarchy preservation, path-traversal sanitization, queue management, speed pacing, pause/resume, IndexedDB chunk/SHA-256 recovery checkpoints, streaming `.zip` creation, and metadata-only history.
- **Phase 5 — Global Connectivity, STUN & TURN Relay (`backend/src/turn.ts`, `src/services/networkDiagnostics.ts`)**: Multiple configurable STUN servers, ephemeral HMAC-SHA1 TURN REST credentials (`TURN_SHARED_SECRET`, UDP/TCP/TLS), automatic route fallback + ICE restart, real `RTCPeerConnection.getStats()` diagnostics, Relay-Only diagnostic toggle, adaptive chunk sizing, and `/api/metrics` TURN monitoring.
- **Phase 6 — End-to-End Encryption, Peer Verification & Security (`src/services/e2eeCrypto.ts`, `backend/src/securityMonitor.ts`)**:
  - **AES-256-GCM File & Control Encryption**: Every file chunk (`[transferSeq | chunkIndex | iv12 | ctLen | ciphertext+tag]`) and DataChannel control message (`e2ee-ctrl`) is encrypted and authenticated client-side with unique 96-bit nonces (`[transferSalt4 | transferSeq | chunkIndex]`) and strict AAD binding. Signaling and TURN relays only handle opaque ciphertext and never see plaintext file data or filenames inside encrypted DataChannel metadata.
  - **Authenticated Ephemeral Key Exchange**: Each peer session generates non-extractable ephemeral `ECDH P-256` keys signed by persistent non-extractable `ECDSA P-256` device identity keys (`e2ee-hello`). Session keys (`chunkAesKey`, `controlAesKey`, `sessionKeyId`, `confirmChallengeHex`) are derived via `HKDF-SHA-256` over a sorted transcript (`roomId`, device IDs, identity fingerprints, ECDH public keys, nonces, epoch).
  - **Safety Numbers, TOFU Trust & Key-Change Alerts**: Peers compare a 30-digit (`6 x 5`) Safety Number or SHA-256 identity fingerprints. Verified peers are pinned in IndexedDB (`trusted_peers`); if a known `deviceId` presents a different identity key (`identity_changed`), an urgent security warning blocks unverified transfers.
  - **Single-Use QR Pairing Tokens (`backend/src/pairing.ts`)**: QR URIs (`beyondfaheem://pair?room=...&token=...`) carry short-lived, single-use server tokens—never private encryption keys, pairing codes, or TURN secrets—and auto-rotate on consumption.
  - **Replay Defense, DTLS Checks & Privacy Controls**: Monotonic `seq` control anti-replay, `ReplayChunkTracker` per chunk index, `RTCPeerConnection.getStats()` DTLS transport verification, peer-fingerprint-pinned checkpoint resume, inactivity auto-lock (`5 / 15 / 30` min), manual `session:revoke` + key wipe, local history toggle, and backend `SecurityMonitor` counters exposed in `/api/metrics`.

---

## Local Development & Automated Testing

1. **Install dependencies & configure environment**
   ```bash
   npm install
   cp .env.example .env
   ```

2. **Start unified dev server (Frontend + Signaling on port 3000)**
   ```bash
   npm run dev
   ```

3. **Run all automated test suites**
   ```bash
   npx tsx backend/tests/signaling.test.ts
   npx tsx backend/tests/webrtc_transfer.test.ts
   npx tsx backend/tests/phase4.test.ts
   npx tsx backend/tests/phase5.test.ts
   npx tsx backend/tests/phase6.test.ts
   ```

---

## Production Deployment

### 1. Frontend on Vercel (`vercel.json`)
- Deploy the Vite SPA to Vercel (`npm run build` → `dist/`).
- Set Vercel environment variable `VITE_SIGNALING_URL=https://signal.yourdomain.com`.
- **Important**: Do **not** deploy coturn or long-lived Socket.IO rooms inside Vercel Serverless Functions.

### 2. Signaling Backend (`backend/src/server.ts`)
Deploy on a stateful Node.js 22+ host behind HTTPS/WSS:
- `NODE_ENV=production`
- `PORT=3000`
- `ALLOWED_ORIGINS=https://your-vercel-app.vercel.app`
- `STUN_SERVER_URLS=stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302`
- `TURN_SERVER_URLS=turn:turn.yourdomain.com:3478?transport=udp,turn:turn.yourdomain.com:3478?transport=tcp,turns:turn.yourdomain.com:5349?transport=tcp`
- `TURN_SHARED_SECRET=<generated-32-byte-secret>`
- `TURN_CREDENTIAL_TTL=3600`
- `TURN_REALM=turn.yourdomain.com`
- `TURN_BANDWIDTH_ALERT_MB=5120`
- Start command: `npm run start:backend`

### 3. coturn TURN Relay VPS (`deploy/coturn/`)
See [`deploy/coturn/DEPLOYMENT.md`](deploy/coturn/DEPLOYMENT.md) for Ubuntu VPS setup (`deploy-ubuntu.sh`), `turnserver.conf`, Let's Encrypt TLS certificates (`5349/tcp`), UFW firewall ports (`3478/udp+tcp`, `5349/tcp`, `49152-65535/udp`), and relay egress cost controls.

### 4. GitHub Secrets Management
Store `TURN_SHARED_SECRET`, `VITE_SIGNALING_URL`, `ALLOWED_ORIGINS`, and SSH deploy keys in **GitHub Repository Settings → Secrets and variables → Actions**. Never commit `.env` files or real TURN secrets to git.

---

## Testing & Environment Verification Matrix

### Verified Automated Tests (Executed in Node 22 + Web Crypto)
- `backend/tests/signaling.test.ts` — Room creation, single-use QR / 6-digit pairing, lockout, multi-room isolation, reconnect token restoration.
- `backend/tests/webrtc_transfer.test.ts` — Binary chunk protocol, 1 MB / 10 MB / 100 MB chunking, SHA-256 verification, unauthorized signaling guard.
- `backend/tests/phase4.test.ts` — Folder relative path sanitization, checkpoint pause/resume, streaming `fflate` ZIP export, metadata history.
- `backend/tests/phase5.test.ts` — Ephemeral HMAC-SHA1 TURN REST generation/expiry/tamper rejection, `/api/turn-credentials` auth & secret-leak prevention, CORS rejection, relay bandwidth alert & `/api/metrics`, route classification, adaptive chunk logic, graceful shutdown.
- `backend/tests/phase6.test.ts` — Authenticated ECDH P-256 + HKDF-SHA-256 key derivation & Safety Numbers, cross-session key isolation, AES-256-GCM ciphertext & tag tamper rejection, replay sequence/chunk rejection, TOFU identity key-change detection, encrypted wire transfer + SHA-256 integrity, destroyed-session & mismatched-fingerprint resume prevention, single-use QR reuse blocking, expired code/TURN credential rejection, `session:revoke`, `/api/metrics` security counters, and zero key/secret leak static audit.

### Real-World Network & Multi-Device Scenarios (Pending Physical/VPS Environment)
Automated local CI runs without a separate cellular ISP or public VPS coturn node; live cross-network validation (same Wi-Fi, carrier-to-Wi-Fi, TURN relay fallback, Android ↔ Windows transfers) remains pending deployment to your staging VPS + physical devices.

---

## Security & Metadata Limitations

- **Signaling & TURN Metadata**: While signaling and TURN relays never see file contents, encrypted filenames, ECDH/ECDSA private keys, or AES-256-GCM keys, they do observe session IDs, display device names, room timestamps, ICE network candidates (including IP/port metadata needed by WebRTC), and relay bandwidth metrics.
- **Compromised Endpoint / XSS**: Browser-based end-to-end encryption protects data in transit between browsers; if a participating device or browser session is compromised by malware or malicious extensions/XSS, plaintext accessed inside that compromised tab cannot be hidden from the compromised runtime.
- **Browser Memory Bounds**: Browser `Blob` and IndexedDB storage limits remain governed by device RAM and disk quota.
