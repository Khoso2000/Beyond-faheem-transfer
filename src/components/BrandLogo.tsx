import React from 'react';

interface BrandLogoProps {
  size?: 'sm' | 'md';
  showText?: boolean;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({ size = 'md', showText = true }) => {
  const iconSize = size === 'sm' ? 'w-8 h-8' : 'w-9 h-9';

  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0 select-none">
      <svg
        viewBox="0 0 40 40"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={`${iconSize} shrink-0`}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="bf-bg-grad" x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#8B5CF6" />
            <stop offset="58%" stopColor="#A78BFA" />
            <stop offset="100%" stopColor="#E5A95E" />
          </linearGradient>
          <linearGradient id="bf-stroke-grad" x1="8" y1="8" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="100%" stopColor="#E9D5FF" />
          </linearGradient>
        </defs>

        <rect
          x="1"
          y="1"
          width="38"
          height="38"
          rx="11"
          className="fill-[#18122E] dark:fill-[#140F29] stroke-violet-300/40 dark:stroke-white/15"
          strokeWidth="1.25"
        />
        <rect
          x="3"
          y="3"
          width="34"
          height="34"
          rx="9"
          fill="url(#bf-bg-grad)"
          fillOpacity="0.22"
        />
        {/* Architectural BF Monogram */}
        <path
          d="M11 11H18.5C21.2 11 23 12.6 23 14.9C23 16.5 22 17.8 20.6 18.4C22.4 19 23.5 20.5 23.5 22.4C23.5 25 21.5 26.8 18.7 26.8H11V11Z"
          stroke="url(#bf-stroke-grad)"
          strokeWidth="2.1"
          strokeLinejoin="round"
        />
        <path
          d="M11 18.6H19.4"
          stroke="url(#bf-stroke-grad)"
          strokeWidth="2"
          strokeLinecap="round"
        />
        {/* Integrated F vector & warm amber transfer node */}
        <path
          d="M25.5 11H31.5M25.5 11V27M25.5 18.6H30.2"
          stroke="#D8B4FE"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="31.5" cy="11" r="1.6" fill="#F2B872" />
      </svg>

      {showText && (
        <span className="font-display text-base sm:text-lg font-bold tracking-tight text-slate-950 dark:text-white">
          Beyond Faheem <span className="bf-headline-accent">Transfer</span>
        </span>
      )}
    </span>
  );
};
