# Beyond Faheem Transfer — Global STUN, TURN (coturn) & Vercel Deployment Guide

## 1. Architecture Separation (Important)

- **Frontend (Vercel Static SPA)**: Hosts the React/Vite bundle (`dist/`). Configure `VITE_SIGNALING_URL` to point to your Node.js signaling server.
- **Signaling Backend (`backend/src/server.ts`)**: Persistent Node.js + Express + Socket.IO server deployed on a stateful/long-lived Node host (Railway, Render, Fly.io, DigitalOcean App Platform, or Ubuntu VPS with Nginx/Caddy TLS reverse proxy).
- **coturn TURN Relay (`deploy/coturn/turnserver.conf`)**: MUST run on a dedicated Linux VPS with public IPv4/IPv6 and open UDP/TCP/TLS ports (`3478`, `5349`, `49152-65535`). **Never attempt to run persistent WebRTC TURN relays inside Vercel Serverless Functions.**

---

## 2. Ubuntu VPS Setup for coturn

1. Point a DNS `A` record (`turn.yourdomain.com`) to your VPS public IP.
2. Copy `deploy/coturn/turnserver.conf` and `deploy/coturn/deploy-ubuntu.sh` to the VPS.
3. Run:
   ```bash
   TURN_DOMAIN=turn.yourdomain.com CERTBOT_EMAIL=ops@yourdomain.com sudo -E bash deploy-ubuntu.sh
   ```
4. Verify coturn is running:
   ```bash
   sudo systemctl status coturn
   sudo ss -tulnp | grep turnserver
   ```

### Required Firewall / Cloud Security Group Ports
| Port | Protocol | Purpose |
|------|----------|---------|
| `3478` | UDP & TCP | STUN and standard TURN relay |
| `5349` | TCP | TURN over TLS (`turns:`) for restrictive proxies |
| `49152–65535` | UDP | Relayed peer media/data media ports |

*(Port `80` TCP only needed temporarily if Certbot standalone verification is used.)*

---

## 3. Ephemeral TURN REST Authentication

Beyond Faheem Transfer generates time-limited credentials on the signaling backend (`backend/src/turn.ts`) using `TURN_SHARED_SECRET`:
- `username = "<unixExpirySeconds>:<deviceOrRoomId>-<nonce>"`
- `credential = base64(HMAC-SHA1(TURN_SHARED_SECRET, username))`

This ensures:
- Permanent TURN secrets **never** reach browser clients.
- Credentials expire automatically after `TURN_CREDENTIAL_TTL` seconds (default `3600` s).
- The frontend refreshes credentials automatically before expiry.

---

## 4. Monitoring & Bandwidth Cost Control

- Check real-time relay metrics at `GET /api/metrics` on your signaling server (tracks `activeRelaySessions`, `totalRelayBytes`, `estimatedRelayRateBps`, `failedAllocations`, `suspiciousActivityEvents`, and `bandwidthAlertTriggered`).
- Configure `TURN_BANDWIDTH_ALERT_MB` (default `5120` MB) so operators and connected sessions receive a warning when relayed traffic crosses your threshold.
- **Hosting Cost Note**: Direct P2P and STUN-assisted transfers cost zero relay bandwidth. When peers sit behind symmetric NATs or strict corporate firewalls and fall back to TURN, every transferred byte transits your coturn VPS twice (ingress + egress). Monitor VPS outbound bandwidth caps and consider setting `total-quota` / `user-quota` or `max-bps` in `turnserver.conf`.

---

## 5. Security Checklist

- Always restrict `ALLOWED_ORIGINS` on the signaling backend in production (avoid `*`).
- Keep `denied-peer-ip` rules enabled in `turnserver.conf` so attackers cannot abuse TURN to scan internal VPS/VPC RFC1918 networks.
- Keep `no-cli` enabled in `turnserver.conf`.
- Store `TURN_SHARED_SECRET` only in your host's secret manager / `.env` / GitHub Actions Secrets — never commit secrets to git.
