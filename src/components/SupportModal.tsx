import React from 'react';
import { Mail, HelpCircle, ShieldCheck, Layers, X } from 'lucide-react';
import { SupportTopic } from './Footer';

interface SupportModalProps {
  topic: SupportTopic | null;
  onClose: () => void;
}

const TOPIC_CONTENT: Record<
  SupportTopic,
  {
    title: string;
    subtitle: string;
    body: string;
    detailLabel: string;
    detailValue: string;
    icon: typeof Mail;
  }
> = {
  contact: {
    title: 'Contact Beyond Faheem',
    subtitle: 'Beyond Faheem Support Channel',
    body: 'Direct support tickets and enterprise inquiries are routed through Beyond Faheem support channels.',
    detailLabel: 'Contact Email',
    detailValue: 'support@beyondfaheem.example',
    icon: Mail,
  },
  support: {
    title: 'Transfer Help & Support',
    subtitle: 'WebRTC Direct Transfer Guide',
    body: 'Create a room to generate a live Room ID, single-use QR code, and 6-digit pairing code. Once paired and the WebRTC DataChannel opens, files stream directly in encrypted binary chunks with SHA-256 verification.',
    detailLabel: 'Supported File Formats',
    detailValue: 'Images, Videos, Documents, ZIP, RAR & All Binary Formats',
    icon: HelpCircle,
  },
  security: {
    title: 'Privacy & Security Brief',
    subtitle: 'AES-256-GCM + ECDH P-256 + DTLS',
    body: 'The signaling server never stores or relays plaintext file contents. Every chunk is encrypted in-browser using ephemeral ECDH P-256 session keys and AES-256-GCM, paired with out-of-band Safety Number verification.',
    detailLabel: 'Data Retention',
    detailValue: 'Zero server-side file storage',
    icon: ShieldCheck,
  },
  roadmap: {
    title: 'Large File & Encryption Architecture',
    subtitle: 'Resilient Chunked Streaming Engine',
    body: 'Transfers support adaptive chunk sizes, WebRTC backpressure control, nested folder hierarchies, IndexedDB resume checkpoints, and automatic TURN relay fallback across strict NATs.',
    detailLabel: 'Active Engine',
    detailValue: 'Phase 6 — End-to-End Encrypted WebRTC Engine',
    icon: Layers,
  },
};

export const SupportModal: React.FC<SupportModalProps> = ({ topic, onClose }) => {
  if (!topic) return null;

  const content = TOPIC_CONTENT[topic];
  const Icon = content.icon;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#090714]/70 backdrop-blur-md p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="support-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/15 p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-500/12 dark:bg-white/[0.08] text-violet-700 dark:text-[#D6B4FC]">
              <Icon className="h-5 w-5" />
            </div>
            <div>
              <h3
                id="support-modal-title"
                className="font-display text-base font-semibold text-slate-950 dark:text-white"
              >
                {content.title}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {content.subtitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-violet-100 dark:hover:bg-white/10 transition-colors"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-4 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
          {content.body}
        </p>

        <div className="mt-5 rounded-xl border border-violet-200/80 dark:border-white/10 bg-violet-50/50 dark:bg-[#0D0A1A] p-3.5">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {content.detailLabel}
          </p>
          <p className="mt-1 font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
            {content.detailValue}
          </p>
        </div>

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-[#140F29] hover:bg-[#231B45] text-white dark:bg-white dark:text-[#0D0A1A] dark:hover:bg-[#F3EAFF] px-5 py-2 text-xs font-semibold transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
