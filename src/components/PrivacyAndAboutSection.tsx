import React from 'react';
import {
  Eye,
  HardDrive,
  KeyRound,
  Lock,
  Network,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import type { SecurityPrivacySettings } from '../types/transfer';

interface PrivacyAndAboutSectionProps {
  securitySettings: SecurityPrivacySettings;
  localIdentityFingerprint: string | null;
  onUpdateSecuritySettings: (patch: Partial<SecurityPrivacySettings>) => void;
  onResetIdentityAndTrust: () => void;
}

export const PrivacyAndAboutSection: React.FC<PrivacyAndAboutSectionProps> = ({
  securitySettings,
  localIdentityFingerprint,
  onUpdateSecuritySettings,
  onResetIdentityAndTrust,
}) => {
  return (
    <section
      id="privacy"
      className="py-14 sm:py-20 border-t border-violet-200/75 dark:border-white/10 bg-[#F7F5FC] dark:bg-[#090714]"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 space-y-16">
        {/* Privacy Architecture */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
          <div className="lg:col-span-5">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-violet-700 dark:text-[#C49BFF] mb-2">
              04. Privacy &amp; End-to-End Encryption
            </p>
            <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-950 dark:text-white text-balance">
              Your files stay encrypted{' '}
              <span className="bf-headline-accent">between your devices.</span>
            </h2>
            <p className="mt-4 text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed">
              Every transferred file chunk is encrypted in your browser using AES-256-GCM with ephemeral ECDH P-256 session keys before touching WebRTC or any TURN relay.
            </p>
          </div>

          <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/12 p-5">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-500/12 dark:bg-white/[0.08] text-violet-700 dark:text-[#D6B4FC] border border-violet-400/20 dark:border-white/10 mb-3.5">
                <HardDrive className="h-5 w-5" />
              </div>
              <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                Local-First File Staging
              </h3>
              <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                Selected files are sliced directly from local disk handles—never uploaded to external storage buckets.
              </p>
            </div>

            <div className="bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/12 p-5">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-500/12 dark:bg-white/[0.08] text-violet-700 dark:text-[#D6B4FC] border border-violet-400/20 dark:border-white/10 mb-3.5">
                <Lock className="h-5 w-5" />
              </div>
              <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                AES-256-GCM + DTLS Encryption
              </h3>
              <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                Chunks and DataChannel metadata are encrypted end-to-end with unique per-chunk nonces. TURN relays only forward authenticated ciphertext and never see plaintext file contents.
              </p>
            </div>

            <div className="bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/12 p-5">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/12 dark:bg-amber-400/10 text-amber-700 dark:text-[#F2B872] border border-amber-400/20 mb-3.5">
                <KeyRound className="h-5 w-5" />
              </div>
              <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                Signed Identity &amp; Safety Numbers
              </h3>
              <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                ECDH key exchanges are signed by non-extractable ECDSA P-256 device keys, producing a comparable Safety Number to detect man-in-the-middle tampering.
              </p>
            </div>

            <div className="bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/12 p-5">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/12 dark:bg-emerald-400/10 text-emerald-700 dark:text-emerald-400 border border-emerald-400/20 mb-3.5">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                Authenticated Integrity &amp; Replay Defense
              </h3>
              <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                AES-GCM authentication tags, monotonic sequence anti-replay tracking, byte-size checks, and final SHA-256 verification protect every file.
              </p>
            </div>
          </div>
        </div>

        {/* Interactive Security Preferences & Honest Metadata Disclosure */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          <div className="lg:col-span-6 bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/12 p-6 space-y-5">
            <div className="flex items-start justify-between gap-3 border-b border-violet-200/80 dark:border-white/10 pb-4">
              <div className="flex items-center gap-2.5">
                <SlidersHorizontal className="h-4 w-4 text-violet-700 dark:text-[#C49BFF]" />
                <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                  Security &amp; Privacy Controls
                </h3>
              </div>
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                Web Crypto + IndexedDB
              </span>
            </div>

            <div className="space-y-4 text-xs">
              <label className="flex items-start justify-between gap-4 cursor-pointer">
                <div>
                  <span className="block text-sm font-medium text-slate-900 dark:text-white">
                    Require Safety Number verification before transfers
                  </span>
                  <span className="block mt-0.5 text-slate-500 dark:text-slate-400 leading-relaxed">
                    Pauses sending and receiving until you explicitly confirm the peer&apos;s Safety Number in Section 02.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={securitySettings.requirePeerVerification}
                  onChange={(e) =>
                    onUpdateSecuritySettings({
                      requirePeerVerification: e.target.checked,
                    })
                  }
                  className="mt-1 h-4 w-4 rounded border-violet-300 dark:border-white/25 text-violet-600 focus:ring-violet-500 shrink-0"
                />
              </label>

              <label className="flex items-start justify-between gap-4 cursor-pointer">
                <div>
                  <span className="block text-sm font-medium text-slate-900 dark:text-white">
                    Save local transfer metadata history
                  </span>
                  <span className="block mt-0.5 text-slate-500 dark:text-slate-400 leading-relaxed">
                    Stores filenames, sizes, and SHA-256 status in local IndexedDB (disable for incognito-style zero history).
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={securitySettings.saveLocalHistory}
                  onChange={(e) =>
                    onUpdateSecuritySettings({
                      saveLocalHistory: e.target.checked,
                    })
                  }
                  className="mt-1 h-4 w-4 rounded border-violet-300 dark:border-white/25 text-violet-600 focus:ring-violet-500 shrink-0"
                />
              </label>

              <div className="flex items-center justify-between gap-4 pt-1">
                <div>
                  <span className="block text-sm font-medium text-slate-900 dark:text-white">
                    Inactivity auto-lock timeout
                  </span>
                  <span className="block mt-0.5 text-slate-500 dark:text-slate-400">
                    Automatically revokes room access and wipes session keys after idle period.
                  </span>
                </div>
                <select
                  value={securitySettings.inactivityTimeoutMinutes}
                  onChange={(e) =>
                    onUpdateSecuritySettings({
                      inactivityTimeoutMinutes: Number(e.target.value) as 5 | 15 | 30,
                    })
                  }
                  aria-label="Inactivity auto-lock timeout"
                  className="rounded-lg border border-violet-200 dark:border-white/15 bg-violet-50/50 dark:bg-[#0D0A1A] px-3 py-1.5 font-mono text-xs text-slate-900 dark:text-white"
                >
                  <option value={5}>5 min</option>
                  <option value={15}>15 min</option>
                  <option value={30}>30 min</option>
                </select>
              </div>
            </div>

            <div className="pt-4 border-t border-violet-200/80 dark:border-white/10 flex flex-wrap items-center justify-between gap-3">
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate max-w-xs">
                Identity: {localIdentityFingerprint ?? 'Initializing ECDSA P-256...'}
              </div>
              <button
                type="button"
                onClick={onResetIdentityAndTrust}
                className="inline-flex items-center gap-1.5 rounded-full border border-violet-200 dark:border-white/15 bg-violet-50/60 dark:bg-white/[0.06] hover:bg-violet-100 dark:hover:bg-white/10 px-3.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Rotate Identity &amp; Clear Trusted Peers
              </button>
            </div>
          </div>

          <div className="lg:col-span-6 bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/12 p-6 space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-violet-200/80 dark:border-white/10 pb-4">
              <div className="flex items-center gap-2.5">
                <Eye className="h-4 w-4 text-violet-700 dark:text-[#C49BFF]" />
                <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                  What Signaling &amp; TURN Servers Can See
                </h3>
              </div>
              <span className="font-mono text-[11px] text-amber-600 dark:text-[#F2B872]">
                Honest Disclosure
              </span>
            </div>

            <div className="space-y-3 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              <div className="rounded-xl border border-violet-200/80 dark:border-white/10 bg-violet-50/40 dark:bg-[#0D0A1A]/85 p-3.5">
                <p className="font-semibold text-slate-900 dark:text-white mb-1">
                  Visible during signaling &amp; NAT traversal:
                </p>
                <p>
                  Ephemeral session IDs, display device names, room creation/expiration timestamps, ICE network candidates (including IP/port metadata needed by WebRTC), and TURN relay byte counts.
                </p>
              </div>

              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/8 p-3.5">
                <p className="font-semibold text-emerald-700 dark:text-emerald-400 mb-1">
                  Never visible to signaling or TURN servers:
                </p>
                <p className="text-slate-700 dark:text-slate-300">
                  File contents, filenames, folder paths, SHA-256 digests, AES-256-GCM session keys, and ECDSA/ECDH private keys. If a browser extension or endpoint device itself is compromised via XSS, no web encryption can protect plaintext rendered inside that compromised tab.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* About Beyond Faheem Transfer */}
        <div
          id="about"
          className="bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/12 p-6 sm:p-8 lg:p-10"
        >
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
            <div className="lg:col-span-7">
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-violet-700 dark:text-[#C49BFF] mb-2">
                05. About Beyond Faheem Transfer
              </p>
              <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-950 dark:text-white">
                Built by Beyond Faheem for{' '}
                <span className="bf-headline-accent">private direct sharing.</span>
              </h2>
              <p className="mt-4 text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed">
                Beyond Faheem Transfer removes the slow upload-then-download bottleneck and storage exposure of traditional file hosts. Binary chunks are encrypted end-to-end in your browser and streamed directly across peers.
              </p>
            </div>

            <div className="lg:col-span-5 space-y-3 border-t lg:border-t-0 lg:border-l border-violet-200/80 dark:border-white/10 pt-6 lg:pt-0 lg:pl-8">
              <div className="flex items-start gap-3">
                <ShieldCheck className="h-5 w-5 text-emerald-500 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    Phase 6 — End-to-End Application Security (Active)
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    AES-256-GCM chunk &amp; control encryption, ECDH P-256 + HKDF-SHA-256 session keys, signed ECDSA P-256 Safety Numbers, single-use QR tokens, and TURN + P2P transfer security.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3 pt-2">
                <Network className="h-5 w-5 text-violet-600 dark:text-[#C49BFF] shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                    Phase 7 — Multi-Region TURN Edge &amp; Production Scale (Upcoming)
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    Geo-distributed coturn clusters, multi-peer room mesh scaling, and hardware-backed passkey identity portability.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
