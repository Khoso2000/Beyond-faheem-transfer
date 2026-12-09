import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, Laptop, Smartphone, Tablet, UserPlus, X } from 'lucide-react';
import type { IncomingPairingRequest } from '../types/transfer';

interface PairingRequestStackProps {
  requests: IncomingPairingRequest[];
  onRespond: (requestId: string, decision: 'accepted' | 'rejected') => void;
}

export const PairingRequestStack: React.FC<PairingRequestStackProps> = ({
  requests,
  onRespond,
}) => {
  if (requests.length === 0) return null;

  return (
    <div
      aria-live="assertive"
      className="fixed top-20 right-4 z-50 flex w-full max-w-sm flex-col gap-3 px-4 sm:px-0"
    >
      <AnimatePresence initial={false}>
        {requests.map((req) => {
          const DeviceIcon =
            req.requester.deviceType === 'mobile'
              ? Smartphone
              : req.requester.deviceType === 'tablet'
                ? Tablet
                : Laptop;

          const methodLabel =
            req.method === 'qr'
              ? 'via QR Pairing'
              : req.method === 'direct'
                ? 'via Device Discovery'
                : 'via 6-Digit Pairing Code';

          return (
            <motion.div
              key={req.requestId}
              initial={{ opacity: 0, y: -12, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -8, scale: 0.97 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              className="bf-glass-card rounded-2xl border border-violet-400/45 dark:border-[#C49BFF]/40 p-4 shadow-xl"
            >
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-500/12 dark:bg-white/[0.08] text-violet-700 dark:text-[#D6B4FC]">
                  <UserPlus className="h-5 w-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium text-violet-700 dark:text-[#C49BFF]">
                    Incoming Connection Request
                  </p>
                  <div className="mt-1 flex items-center gap-1.5">
                    <DeviceIcon className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                    <p className="truncate text-sm font-semibold text-slate-950 dark:text-white">
                      {req.requester.name}
                    </p>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    Room <span className="font-mono">{req.roomId}</span> · {methodLabel}
                  </p>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => onRespond(req.requestId, 'rejected')}
                  className="inline-flex items-center justify-center gap-1.5 rounded-full border border-violet-200 dark:border-white/15 bg-violet-50/60 dark:bg-white/[0.06] hover:bg-rose-500/10 hover:border-rose-500/40 hover:text-rose-600 dark:hover:text-rose-400 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors"
                >
                  <X className="h-3.5 w-3.5" />
                  Reject
                </button>
                <button
                  type="button"
                  onClick={() => onRespond(req.requestId, 'accepted')}
                  className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#140F29] hover:bg-[#231B45] text-white dark:bg-white dark:text-[#0D0A1A] dark:hover:bg-[#F3EAFF] px-3 py-2 text-xs font-semibold transition-colors"
                >
                  <Check className="h-3.5 w-3.5" />
                  Accept
                </button>
              </div>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
};
