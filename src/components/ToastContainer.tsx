import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertCircle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { ToastNotification, ToastVariant } from '../types/transfer';

interface ToastContainerProps {
  toasts: ToastNotification[];
  onDismiss: (id: string) => void;
}

function getToastStyles(variant: ToastVariant) {
  switch (variant) {
    case 'success':
      return {
        icon: CheckCircle2,
        accent: 'text-emerald-600 dark:text-emerald-400',
      };
    case 'warning':
      return {
        icon: AlertCircle,
        accent: 'text-amber-600 dark:text-amber-400',
      };
    case 'error':
      return {
        icon: XCircle,
        accent: 'text-rose-600 dark:text-rose-400',
      };
    default:
      return {
        icon: Info,
        accent: 'text-violet-700 dark:text-[#C49BFF]',
      };
  }
}

export const ToastContainer: React.FC<ToastContainerProps> = ({
  toasts,
  onDismiss,
}) => {
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-full max-w-sm flex-col gap-2.5 px-4 sm:px-0"
    >
      <AnimatePresence initial={false}>
        {toasts.map((toast) => {
          const { icon: Icon, accent } = getToastStyles(toast.variant);
          return (
            <motion.div
              key={toast.id}
              initial={{ opacity: 0, y: 12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.98 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              className="pointer-events-auto bf-glass-card flex items-start gap-3 rounded-2xl border border-violet-200/80 dark:border-white/15 p-4 shadow-lg"
            >
              <Icon className={`h-5 w-5 shrink-0 mt-0.5 ${accent}`} />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  {toast.title}
                </p>
                {toast.description && (
                  <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    {toast.description}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => onDismiss(toast.id)}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-violet-100 dark:hover:bg-white/10 transition-colors"
                aria-label="Dismiss notification"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
};
