import React, { useState } from 'react';
import { ArrowRight, Menu, Moon, Sun, X } from 'lucide-react';
import { ThemeMode, WorkspaceTab } from '../types/transfer';
import { BrandLogo } from './BrandLogo';

interface NavbarProps {
  theme: ThemeMode;
  onToggleTheme: () => void;
  onNavigateWorkspace: (tab: WorkspaceTab) => void;
}

const NAV_LINKS = [
  { label: 'Send', href: '#workspace', tab: 'send' as WorkspaceTab },
  { label: 'Receive', href: '#workspace', tab: 'receive' as WorkspaceTab },
  { label: 'Connection', href: '#connection' },
  { label: 'Dashboard', href: '#dashboard' },
  { label: 'Privacy', href: '#privacy' },
];

export const Navbar: React.FC<NavbarProps> = ({
  theme,
  onToggleTheme,
  onNavigateWorkspace,
}) => {
  const [mobileOpen, setMobileOpen] = useState(false);

  const handleLinkClick = (
    e: React.MouseEvent<HTMLAnchorElement>,
    href: string,
    tab?: WorkspaceTab
  ) => {
    e.preventDefault();
    if (tab) {
      onNavigateWorkspace(tab);
    } else {
      const target = document.querySelector(href);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    setMobileOpen(false);
  };

  return (
    <header className="sticky top-0 z-40 w-full border-b border-violet-200/70 dark:border-white/10 bg-white/80 dark:bg-[#090714]/75 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-8 px-4 sm:px-6 lg:px-8">
        {/* Zone 1: Brand Title */}
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            window.scrollTo({ top: 0, behavior: 'smooth' });
            setMobileOpen(false);
          }}
          className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 rounded-lg"
          aria-label="Beyond Faheem Transfer home"
        >
          <BrandLogo />
        </a>

        {/* Zone 2: Navigation Links */}
        <nav
          className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-300"
          aria-label="Primary navigation"
        >
          {NAV_LINKS.map((link) => (
            <a
              key={link.label}
              href={link.href}
              onClick={(e) => handleLinkClick(e, link.href, link.tab)}
              className="whitespace-nowrap shrink-0 py-1 hover:text-slate-950 dark:hover:text-white transition-colors relative after:absolute after:inset-x-0 after:bottom-0 after:h-[1.5px] after:scale-x-0 hover:after:scale-x-100 after:bg-violet-600 dark:after:bg-[#C49BFF] after:transition-transform after:origin-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 rounded-sm"
            >
              {link.label}
            </a>
          ))}
        </nav>

        {/* Zone 3: Theme Switch & High-Contrast CTA */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onToggleTheme}
            className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-violet-200 dark:border-white/15 bg-white/90 dark:bg-white/[0.06] text-slate-700 dark:text-slate-200 hover:border-violet-300 dark:hover:border-white/30 hover:text-slate-950 dark:hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={() => {
              onNavigateWorkspace('send');
              setMobileOpen(false);
            }}
            className="hidden sm:inline-flex items-center justify-center gap-2 rounded-full bg-[#140F29] hover:bg-[#231B45] text-white dark:bg-white dark:text-[#0D0A1A] dark:hover:bg-[#F3EAFF] px-5 py-2.5 text-sm font-semibold shadow-sm transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
          >
            Send Files
            <ArrowRight className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            className="inline-flex md:hidden h-10 w-10 items-center justify-center rounded-full border border-violet-200 dark:border-white/15 bg-white/90 dark:bg-white/[0.06] text-slate-700 dark:text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileOpen}
          >
            {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="md:hidden border-t border-violet-200/80 dark:border-white/10 bg-white/95 dark:bg-[#0D0A1A]/95 backdrop-blur-xl px-4 py-4">
          <nav className="flex flex-col gap-1" aria-label="Mobile navigation">
            {NAV_LINKS.map((link) => (
              <a
                key={link.label}
                href={link.href}
                onClick={(e) => handleLinkClick(e, link.href, link.tab)}
                className="flex items-center justify-between rounded-xl px-3 py-3 text-base font-medium text-slate-700 dark:text-slate-200 hover:bg-violet-50 dark:hover:bg-white/[0.06] transition-colors"
              >
                {link.label}
              </a>
            ))}
          </nav>
          <div className="mt-4 grid grid-cols-2 gap-3 border-t border-violet-200/80 dark:border-white/10 pt-4">
            <button
              type="button"
              onClick={() => {
                onNavigateWorkspace('send');
                setMobileOpen(false);
              }}
              className="w-full rounded-full bg-[#140F29] dark:bg-white px-4 py-3 text-sm font-semibold text-white dark:text-[#0D0A1A] transition-colors"
            >
              Send Files
            </button>
            <button
              type="button"
              onClick={() => {
                onNavigateWorkspace('receive');
                setMobileOpen(false);
              }}
              className="w-full rounded-full border border-violet-200 dark:border-white/20 bg-violet-50/70 dark:bg-white/[0.06] px-4 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100 transition-colors"
            >
              Receive Files
            </button>
          </div>
        </div>
      )}
    </header>
  );
};
