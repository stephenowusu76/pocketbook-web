// Inline SVG icons, drawn on a 24×24 grid in the current text colour.

interface IconProps {
  filled?: boolean;
}

export function LibraryIcon({ filled }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
      <g fill={filled ? "currentColor" : "none"} stroke="currentColor" stroke-width="1.7" stroke-linejoin="round">
        <rect x="3.5" y="4" width="4.5" height="16" rx="1" />
        <rect x="9.5" y="4" width="4.5" height="16" rx="1" />
        <path d="M15.6 5.2l3.9-1 3 15.5-3.9 1z" />
      </g>
    </svg>
  );
}

export function SettingsIcon({ filled }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
      <g stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
        <path d="M4 7h16M4 12h16M4 17h16" />
      </g>
      <g fill={filled ? "currentColor" : "var(--bar)"} stroke="currentColor" stroke-width="1.7">
        <circle cx="9" cy="7" r="2.2" />
        <circle cx="15.5" cy="12" r="2.2" />
        <circle cx="7.5" cy="17" r="2.2" />
      </g>
    </svg>
  );
}

export function ChevronIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  );
}

export function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
      <path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
    </svg>
  );
}

export function SortIcon() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
      <g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M7 4v15M3.5 15.5 7 19l3.5-3.5" />
        <path d="M17 20V5M13.5 8.5 17 5l3.5 3.5" />
      </g>
    </svg>
  );
}
