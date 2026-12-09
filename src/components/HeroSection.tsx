import React, { useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  ArrowRight,
  Download,
  FileArchive,
  FileText,
  Film,
  Globe,
  HardDrive,
  Image as ImageIcon,
  KeyRound,
  Laptop,
  ShieldCheck,
  Smartphone,
  Upload,
} from 'lucide-react';
import { QueuedFile, WorkspaceTab } from '../types/transfer';
import { extractFromDataTransfer, scanFileListWithPaths } from '../utils/folderScanner';

interface HeroSectionProps {
  onSelectFiles: (files: QueuedFile[], emptyFolders?: string[]) => void;
  onNavigateWorkspace: (tab: WorkspaceTab) => void;
}

export const HeroSection: React.FC<HeroSectionProps> = ({
  onSelectFiles,
  onNavigateWorkspace,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const shouldReduceMotion = useReducedMotion();

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const result = await extractFromDataTransfer(e.dataTransfer);
    if (result.files.length > 0 || result.emptyFolders.length > 0) {
      onSelectFiles(result.files, result.emptyFolders);
      onNavigateWorkspace('send');
    }
  };

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const mapped = scanFileListWithPaths(e.target.files);
      onSelectFiles(mapped, []);
      onNavigateWorkspace('send');
      e.target.value = '';
    }
  };

  return (
    <section
      id="top"
      className="relative overflow-hidden border-b border-violet-200/75 dark:border-white/10 bg-[#F7F5FC] dark:bg-[#090714]"
    >
      {/* Cosmic twilight dusk-violet & warm amber atmospheric backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bf-atmospheric-backdrop"
      />

      {/* Architectural Orbital Ring Accent matching cosmic twilight motif */}
      <svg
        aria-hidden="true"
        viewBox="0 0 900 520"
        fill="none"
        className="pointer-events-none absolute -top-16 right-[-8%] w-[640px] h-[440px] opacity-40 dark:opacity-55"
      >
        <defs>
          <linearGradient id="bf-hero-arch" x1="120" y1="60" x2="760" y2="440" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#A78BFA" stopOpacity="0.65" />
            <stop offset="52%" stopColor="#DDD6FE" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#E5A95E" stopOpacity="0.6" />
          </linearGradient>
        </defs>
        <circle
          cx="480"
          cy="260"
          r="210"
          stroke="url(#bf-hero-arch)"
          strokeWidth="1.5"
        />
        <circle
          cx="480"
          cy="260"
          r="158"
          stroke="url(#bf-hero-arch)"
          strokeWidth="1"
          strokeDasharray="6 8"
        />
        <circle cx="678" cy="188" r="5" fill="#E5A95E" fillOpacity="0.7" />
        <circle cx="292" cy="350" r="4" fill="#C49BFF" fillOpacity="0.8" />
      </svg>

      <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 pt-12 pb-12 sm:pt-16 sm:pb-16 lg:pt-20 lg:pb-20">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
          {/* Left Column: Brand Value Proposition & Primary Actions */}
          <div className="lg:col-span-7 flex flex-col justify-center">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-violet-700 dark:text-[#C49BFF] mb-4">
              Beyond Faheem Transfer · Direct Peer-to-Peer Architecture
            </p>

            <h1
              className="font-display font-bold tracking-tight text-slate-950 dark:text-white leading-[1.06] max-w-2xl"
              style={{
                fontSize: 'clamp(2.35rem, 4.6vw, 3.85rem)',
                textWrap: 'balance',
              }}
            >
              Share Files.{' '}
              <span className="bf-headline-accent">Without Limits.</span>
            </h1>

            <p className="mt-5 text-base sm:text-lg text-slate-600 dark:text-slate-300 max-w-xl leading-relaxed">
              Transfer files directly between devices, anywhere in the world.
            </p>

            <p className="mt-2 text-sm font-medium text-slate-500 dark:text-slate-400">
              Send Anything. Anywhere. Instantly.
            </p>

            {/* Primary CTA Actions */}
            <div className="mt-8 flex flex-wrap items-center gap-3.5">
              <button
                type="button"
                onClick={() => onNavigateWorkspace('send')}
                className="inline-flex items-center justify-center gap-2.5 rounded-full bg-[#140F29] hover:bg-[#231B45] text-white dark:bg-white dark:text-[#0D0A1A] dark:hover:bg-[#F3EAFF] px-6 py-3.5 text-sm sm:text-base font-semibold shadow-sm transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
              >
                <Upload className="h-4 w-4" />
                Send Files
                <ArrowRight className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() => onNavigateWorkspace('receive')}
                className="inline-flex items-center justify-center gap-2.5 rounded-full border border-violet-300/80 dark:border-white/20 bg-white/80 dark:bg-white/[0.06] backdrop-blur-md hover:bg-violet-50 dark:hover:bg-white/10 px-6 py-3.5 text-sm sm:text-base font-semibold text-slate-900 dark:text-white transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
              >
                <Download className="h-4 w-4 text-violet-600 dark:text-[#D6B4FC]" />
                Receive Files
              </button>
            </div>

            {/* Clean Supported Formats Line (Zero Pill Clutter) */}
            <div className="mt-8 pt-6 border-t border-violet-200/80 dark:border-white/10 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs sm:text-sm text-slate-600 dark:text-slate-400">
              <span className="font-medium text-slate-900 dark:text-slate-200">
                Supported formats:
              </span>
              <span className="inline-flex items-center gap-1.5">
                <ImageIcon className="h-3.5 w-3.5 text-violet-600 dark:text-[#C49BFF]" />
                Images
              </span>
              <span aria-hidden="true" className="text-slate-400 dark:text-white/25">
                ·
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Film className="h-3.5 w-3.5 text-violet-600 dark:text-[#C49BFF]" />
                Videos
              </span>
              <span aria-hidden="true" className="text-slate-400 dark:text-white/25">
                ·
              </span>
              <span className="inline-flex items-center gap-1.5">
                <FileText className="h-3.5 w-3.5 text-violet-600 dark:text-[#C49BFF]" />
                Documents
              </span>
              <span aria-hidden="true" className="text-slate-400 dark:text-white/25">
                ·
              </span>
              <span className="inline-flex items-center gap-1.5">
                <FileArchive className="h-3.5 w-3.5 text-amber-600 dark:text-[#F2B872]" />
                ZIP &amp; all file types
              </span>
            </div>
          </div>

          {/* Right Column: Frosted Glass Connection Illustration + Immediate Drop Zone */}
          <div className="lg:col-span-5 flex flex-col gap-5">
            {/* Animated Peer-to-Peer Connection Illustration */}
            <div className="bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/12 p-6">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400 mb-5">
                <span>Direct Peer Topology</span>
                <span className="font-mono text-violet-700 dark:text-[#D6B4FC]">
                  WebRTC DataChannel
                </span>
              </div>

              <div className="relative flex items-center justify-between gap-3 py-4 px-2">
                {/* Sender Node */}
                <div className="relative z-10 flex flex-col items-center gap-2">
                  <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-violet-400/35 bg-violet-500/12 text-violet-700 dark:text-[#D6B4FC]">
                    <Laptop className="h-6 w-6" />
                  </div>
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Origin Device
                  </span>
                </div>

                {/* Animated Data Bridge */}
                <div className="relative flex-1 h-12 flex items-center justify-center">
                  <svg
                    viewBox="0 0 200 40"
                    className="w-full h-10 overflow-visible"
                    aria-hidden="true"
                  >
                    <path
                      d="M 4 20 Q 100 2 196 20"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeDasharray="4 4"
                      className="text-violet-300 dark:text-white/20"
                    />
                    <path
                      d="M 4 20 Q 100 38 196 20"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      className="text-violet-500/45 dark:text-[#C49BFF]/45"
                    />
                  </svg>

                  {!shouldReduceMotion && (
                    <>
                      <motion.div
                        className="absolute h-2.5 w-2.5 rounded-full bg-violet-500 dark:bg-[#D6B4FC] shadow-[0_0_12px_rgba(196,155,255,0.75)]"
                        animate={{
                          x: [-52, 0, 52],
                          y: [0, -10, 0],
                          opacity: [0, 1, 0],
                        }}
                        transition={{
                          duration: 2.4,
                          repeat: Infinity,
                          ease: 'easeInOut',
                        }}
                      />
                      <motion.div
                        className="absolute h-2 w-2 rounded-full bg-amber-500 dark:bg-[#F2B872] shadow-[0_0_10px_rgba(242,184,114,0.65)]"
                        animate={{
                          x: [52, 0, -52],
                          y: [0, 10, 0],
                          opacity: [0, 0.9, 0],
                        }}
                        transition={{
                          duration: 2.8,
                          repeat: Infinity,
                          ease: 'easeInOut',
                          delay: 0.9,
                        }}
                      />
                    </>
                  )}
                </div>

                {/* Receiver Node */}
                <div className="relative z-10 flex flex-col items-center gap-2">
                  <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-amber-400/35 bg-amber-500/12 text-amber-700 dark:text-[#F2B872]">
                    <Smartphone className="h-6 w-6" />
                  </div>
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Target Peer
                  </span>
                </div>
              </div>

              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Designed for direct browser-to-browser transfer without intermediate cloud storage.
              </p>
            </div>

            {/* Quick Drag-and-Drop Upload Area */}
            <div
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={`bf-glass-card rounded-2xl border-2 border-dashed p-6 transition-colors ${
                isDragging
                  ? 'border-violet-500 bg-violet-500/12 dark:border-[#C49BFF] dark:bg-violet-500/15'
                  : 'border-violet-300/80 dark:border-white/18 hover:border-violet-500 dark:hover:border-[#C49BFF]/70'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                onChange={handleFileInput}
                className="hidden"
                aria-label="Select files to stage for transfer"
              />
              <div className="flex flex-col items-center text-center">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-violet-500/12 dark:bg-white/[0.08] text-violet-700 dark:text-[#D6B4FC] mb-3 border border-violet-300/40 dark:border-white/10">
                  <Upload className="h-5 w-5" />
                </div>
                <p className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                  {isDragging ? 'Release files to stage them' : 'Drag & drop files here'}
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Images, Videos, Documents, ZIP archives, or any file format
                </p>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-4 inline-flex items-center justify-center gap-2 rounded-full bg-[#140F29] dark:bg-white hover:bg-[#231B45] dark:hover:bg-[#F3EAFF] px-5 py-2 text-xs font-semibold text-white dark:text-[#0D0A1A] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
                >
                  Select Files
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Translucent 4-Column Capability Strip matching reference glass bar */}
        <div className="mt-10 bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/12 p-5 sm:p-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 lg:gap-0 lg:divide-x divide-violet-200/70 dark:divide-white/10">
            <div className="flex items-center gap-3.5 lg:pr-6">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-violet-400/30 bg-violet-500/12 text-violet-700 dark:text-[#D6B4FC]">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div>
                <p className="font-display text-base font-bold text-slate-950 dark:text-white">
                  AES-256-GCM
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Authenticated chunk encryption
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3.5 lg:px-6">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-violet-400/30 bg-violet-500/12 text-violet-700 dark:text-[#D6B4FC]">
                <KeyRound className="h-5 w-5" />
              </div>
              <div>
                <p className="font-display text-base font-bold text-slate-950 dark:text-white">
                  ECDH P-256
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Ephemeral Safety Numbers
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3.5 lg:px-6">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-400/30 bg-amber-500/12 text-amber-700 dark:text-[#F2B872]">
                <Globe className="h-5 w-5" />
              </div>
              <div>
                <p className="font-display text-base font-bold text-slate-950 dark:text-white">
                  STUN + TURN
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Cross-network NAT relay
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3.5 lg:pl-6">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-violet-400/30 bg-violet-500/12 text-violet-700 dark:text-[#D6B4FC]">
                <HardDrive className="h-5 w-5" />
              </div>
              <div>
                <p className="font-display text-base font-bold text-slate-950 dark:text-white">
                  Zero Storage
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Direct peer memory streams
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
