import React from 'react';

interface IconProps {
  size?: number;
  className?: string;
}

interface IconSvgProps extends IconProps {
  size: number;
  children: React.ReactNode;
}

const IconSvg: React.FC<IconSvgProps> = ({ size, className, children }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.85}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
    focusable="false"
  >
    {children}
  </svg>
);

export const IconSidebar: React.FC<IconProps> = ({ size = 18, className }) => (
  <IconSvg size={size} className={className}>
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <path d="M9 4v16" />
  </IconSvg>
);

export const IconPlus: React.FC<IconProps> = ({ size = 16, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M12 5v14M5 12h14" />
  </IconSvg>
);

export const IconSearch: React.FC<IconProps> = ({ size = 15, className }) => (
  <IconSvg size={size} className={className}>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </IconSvg>
);

export const IconTrash: React.FC<IconProps> = ({ size = 14, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />
  </IconSvg>
);

export const IconCopy: React.FC<IconProps> = ({ size = 14, className }) => (
  <IconSvg size={size} className={className}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </IconSvg>
);

export const IconCheck: React.FC<IconProps> = ({ size = 14, className }) => (
  <IconSvg size={size} className={className}>
    <path d="m5 12 5 5L20 7" />
  </IconSvg>
);

export const IconSun: React.FC<IconProps> = ({ size = 15, className }) => (
  <IconSvg size={size} className={className}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
  </IconSvg>
);

export const IconMoon: React.FC<IconProps> = ({ size = 15, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
  </IconSvg>
);

export const IconMonitor: React.FC<IconProps> = ({ size = 15, className }) => (
  <IconSvg size={size} className={className}>
    <rect x="2" y="3" width="20" height="14" rx="2" />
    <path d="M8 21h8M12 17v4" />
  </IconSvg>
);

export const IconWifi: React.FC<IconProps> = ({ size = 15, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M5 12.55a11 11 0 0 1 14.08 0M8.53 16.11a6 6 0 0 1 6.95 0M12 20h.01" />
  </IconSvg>
);

export const IconWifiOff: React.FC<IconProps> = ({ size = 15, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M2 2l20 20M8.53 16.11a6 6 0 0 1 6.95 0M12 20h.01M5 12.55a11 11 0 0 1 5.17-2.39M16.72 11.06c.84.42 1.63.92 2.36 1.49" />
  </IconSvg>
);

export const IconSettings: React.FC<IconProps> = ({ size = 16, className }) => (
  <IconSvg size={size} className={className}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
  </IconSvg>
);

export const IconShield: React.FC<IconProps> = ({ size = 16, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M12 2 4 5v6c0 5.5 3.4 9.7 8 11 4.6-1.3 8-5.5 8-11V5l-8-3Z" />
  </IconSvg>
);

export const IconDatabase: React.FC<IconProps> = ({ size = 16, className }) => (
  <IconSvg size={size} className={className}>
    <ellipse cx="12" cy="5" rx="8" ry="3" />
    <path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3" />
  </IconSvg>
);

export const IconUpload: React.FC<IconProps> = ({ size = 16, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12" />
  </IconSvg>
);

export const IconDownload: React.FC<IconProps> = ({ size = 16, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
  </IconSvg>
);

export const IconPalette: React.FC<IconProps> = ({ size = 16, className }) => (
  <IconSvg size={size} className={className}>
    <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
    <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
    <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
    <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
    <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.5-.75 1.5-1.5 0-.39-.15-.74-.39-1.01-.23-.26-.38-.61-.38-.99a1.5 1.5 0 0 1 1.5-1.5H16c3.31 0 6-2.69 6-6 0-4.96-4.49-9-10-9Z" />
  </IconSvg>
);

export const IconLayers: React.FC<IconProps> = ({ size = 16, className }) => (
  <IconSvg size={size} className={className}>
    <path d="m12 2 9 5-9 5-9-5 9-5Z" />
    <path d="m3 12 9 5 9-5M3 17l9 5 9-5" />
  </IconSvg>
);

export const IconRefresh: React.FC<IconProps> = ({ size = 15, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
    <path d="M3 3v5h5M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
    <path d="M16 16h5v5" />
  </IconSvg>
);

export const IconArrowUp: React.FC<IconProps> = ({ size = 16, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M12 19V5M5 12l7-7 7 7" />
  </IconSvg>
);

export const IconArrowLeft: React.FC<IconProps> = ({ size = 16, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M19 12H5M12 19l-7-7 7-7" />
  </IconSvg>
);

export const IconBook: React.FC<IconProps> = ({ size = 15, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
    <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z" />
  </IconSvg>
);

export const IconFileText: React.FC<IconProps> = ({ size = 16, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
    <path d="M14 2v6h6M8 13h8M8 17h5" />
  </IconSvg>
);

export const IconClose: React.FC<IconProps> = ({ size = 16, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M18 6 6 18M6 6l12 12" />
  </IconSvg>
);

export const IconSparkle: React.FC<IconProps> = ({ size = 15, className }) => (
  <IconSvg size={size} className={className}>
    <path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z" />
  </IconSvg>
);

export const IconChat: React.FC<IconProps> = ({ size = 15, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
  </IconSvg>
);

export const IconStop: React.FC<IconProps> = ({ size = 14, className }) => (
  <IconSvg size={size} className={className}>
    <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />
  </IconSvg>
);

export const IconThumbUp: React.FC<IconProps> = ({ size = 13, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M7 10v12M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
  </IconSvg>
);

export const IconThumbDown: React.FC<IconProps> = ({ size = 13, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M17 14V2M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z" />
  </IconSvg>
);

export const IconBarChart: React.FC<IconProps> = ({ size = 16, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M18 20V10M12 20V4M6 20v-6" />
  </IconSvg>
);

export const IconQuote: React.FC<IconProps> = ({ size = 13, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z" />
    <path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z" />
  </IconSvg>
);

export const IconZap: React.FC<IconProps> = ({ size = 14, className }) => (
  <IconSvg size={size} className={className}>
    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
  </IconSvg>
);

export const IconLogOut: React.FC<IconProps> = ({ size = 15, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <polyline points="16 17 21 12 16 7" />
    <line x1="21" y1="12" x2="9" y2="12" />
  </IconSvg>
);

export const IconLock: React.FC<IconProps> = ({ size = 14, className }) => (
  <IconSvg size={size} className={className}>
    <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
  </IconSvg>
);

export const IconAlertTriangle: React.FC<IconProps> = ({ size = 16, className }) => (
  <IconSvg size={size} className={className}>
    <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
    <line x1="12" y1="9" x2="12" y2="13" />
    <line x1="12" y1="17" x2="12.01" y2="17" />
  </IconSvg>
);

export const IconCheckCircle: React.FC<IconProps> = ({ size = 16, className }) => (
  <IconSvg size={size} className={className}>
    <circle cx="12" cy="12" r="10" />
    <path d="m9 12 2 2 4-4" />
  </IconSvg>
);

export const IconUsers: React.FC<IconProps> = ({ size = 16, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </IconSvg>
);

export const IconEye: React.FC<IconProps> = ({ size = 16, className }) => (
  <IconSvg size={size} className={className}>
    <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
    <circle cx="12" cy="12" r="3" />
  </IconSvg>
);
