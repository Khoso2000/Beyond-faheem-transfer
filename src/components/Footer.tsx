import React from 'react';
import { ArrowRight } from 'lucide-react';
import { WorkspaceTab } from '../types/transfer';
import { BrandLogo } from './BrandLogo';

export type SupportTopic = 'contact' | 'support' | 'security' | 'roadmap';

interface FooterProps {
  onNavigateWorkspace: (tab: WorkspaceTab) => void;
  onOpenSupportModal: (topic: SupportTopic) => void;
}

export const Footer: React.FC<FooterProps> = ({
  onNavigateWorkspace,
  onOpenSupportModal,
}) => {
  const scrollTo = (selector: string) => {
    document.querySelector(selector)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <footer className="border-t border-violet-200/75 dark:border-white/10 bg-[#F2EFFA] dark:bg-[#07050F]">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 pt-12 pb-10 space-y-12">
        {/* Atmospheric Dusk Banner mirroring bottom highlight section */}
        <div className="relative overflow-hidden rounded-2xl border border-violet-200/80 dark:border-white/12 bg-white/85 dark:bg-[#141026]/85 bf-atmospheric-backdrop p-7 sm:p-10">
          <svg
            aria-hidden="true"
            viewBox="0 0 360 180"
            fill="none"
            className="pointer-events-none absolute -bottom-10 right-2 w-72 h-40 opacity-50 dark:opacity-65"
          >
            <defs>
              <linearGradient id="bf-footer-arch" x1="20" y1="150" x2="320" y2="20" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#A78BFA" stopOpacity="0.55" />
                <stop offset="55%" stopColor="#E9D5FF" stopOpacity="0.3" />
                <stop offset="100%" stopColor="#E5A95E" stopOpacity="0.65" />
              </linearGradient>
            </defs>
            <path
              d="M 40 165 A 120 120 0 0 1 280 165"
              stroke="url(#bf-footer-arch)"
              strokeWidth="2"
            />
            <path
              d="M 95 165 A 85 85 0 0 1 265 165"
              stroke="url(#bf-footer-arch)"
              strokeWidth="1.25"
              strokeDasharray="5 5"
            />
            <circle cx="160" cy="48" r="5" fill="#E5A95E" fillOpacity="0.75" />
          </svg>

          <div className="relative max-w-xl">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-violet-700 dark:text-[#C49BFF] mb-2">
              Direct Browser-to-Browser Sharing
            </p>
            <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-950 dark:text-white">
              Send Anything. Anywhere.{' '}
              <span className="bf-headline-accent">Instantly.</span>
            </h2>
            <p className="mt-2.5 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              Start a direct encrypted transfer room in seconds—no cloud uploads, no file limits from server relays, and verifiable Safety Numbers on every peer session.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => onNavigateWorkspace('send')}
                className="inline-flex items-center gap-2 rounded-full bg-[#140F29] hover:bg-[#231B45] text-white dark:bg-white dark:text-[#0D0A1A] dark:hover:bg-[#F3EAFF] px-5 py-2.5 text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
              >
                Start Transfer
                <ArrowRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => onNavigateWorkspace('receive')}
                className="inline-flex items-center gap-2 rounded-full border border-violet-300/80 dark:border-white/20 bg-white/80 dark:bg-white/[0.06] hover:bg-violet-50 dark:hover:bg-white/10 px-5 py-2.5 text-sm font-semibold text-slate-900 dark:text-white transition-colors whitespace-nowrap shrink-0"
              >
                Receive Files
              </button>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-8 pb-10 border-b border-violet-200/80 dark:border-white/10">
          {/* Brand Identity */}
          <div className="md:col-span-5 space-y-3">
            <BrandLogo />
            <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
              Send Anything. Anywhere. Instantly.
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm leading-relaxed">
              A Beyond Faheem peer-to-peer file transfer experience crafted for direct, private, and cross-device file sharing.
            </p>
          </div>

          {/* Product Navigation */}
          <div className="md:col-span-3 space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-slate-900 dark:text-white">
              Workspace
            </h3>
            <ul className="space-y-2 text-sm text-slate-600 dark:text-slate-400">
              <li>
                <button
                  type="button"
                  onClick={() => onNavigateWorkspace('send')}
                  className="hover:text-violet-700 dark:hover:text-[#D6B4FC] transition-colors"
                >
                  Send Files
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => onNavigateWorkspace('receive')}
                  className="hover:text-violet-700 dark:hover:text-[#D6B4FC] transition-colors"
                >
                  Receive Files
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => scrollTo('#connection')}
                  className="hover:text-violet-700 dark:hover:text-[#D6B4FC] transition-colors"
                >
                  Device Connection
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => scrollTo('#dashboard')}
                  className="hover:text-violet-700 dark:hover:text-[#D6B4FC] transition-colors"
                >
                  Transfer Dashboard
                </button>
              </li>
            </ul>
          </div>

          {/* Contact & Support Placeholders */}
          <div className="md:col-span-4 space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-slate-900 dark:text-white">
              Contact &amp; Support
            </h3>
            <ul className="space-y-2 text-sm text-slate-600 dark:text-slate-400">
              <li>
                <button
                  type="button"
                  onClick={() => onOpenSupportModal('contact')}
                  className="hover:text-violet-700 dark:hover:text-[#D6B4FC] transition-colors"
                >
                  Contact Beyond Faheem
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => onOpenSupportModal('support')}
                  className="hover:text-violet-700 dark:hover:text-[#D6B4FC] transition-colors"
                >
                  Transfer Help &amp; FAQ
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => onOpenSupportModal('security')}
                  className="hover:text-violet-700 dark:hover:text-[#D6B4FC] transition-colors"
                >
                  Privacy &amp; Security Brief
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => onOpenSupportModal('roadmap')}
                  className="hover:text-violet-700 dark:hover:text-[#D6B4FC] transition-colors"
                >
                  Large File &amp; Encryption Architecture
                </button>
              </li>
            </ul>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <p>© {new Date().getFullYear()} Beyond Faheem. Beyond Faheem Transfer.</p>
          <p>WebRTC Direct DataChannel · AES-256-GCM E2EE · Zero server file storage</p>
        </div>
      </div>
    </footer>
  );
};
