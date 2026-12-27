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

export function ChevronIcon({ flip }: { flip?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" style={flip ? { transform: "scaleX(-1)" } : undefined}>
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

export function BackIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path d="M15 4l-8 8 8 8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  );
}

export function ContentsIcon() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
      <g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <path d="M9 6h11M9 12h11M9 18h11" />
      </g>
      <g fill="currentColor">
        <circle cx="4.5" cy="6" r="1.4" />
        <circle cx="4.5" cy="12" r="1.4" />
        <circle cx="4.5" cy="18" r="1.4" />
      </g>
    </svg>
  );
}

export function TextSizeIcon() {
  return (
    <svg viewBox="0 0 24 24" width="26" height="24" aria-hidden="true">
      <text x="1" y="19" font-size="17" font-weight="600" font-family="system-ui, -apple-system, sans-serif" fill="currentColor">
        A
      </text>
      <text x="13" y="19" font-size="12" font-weight="600" font-family="system-ui, -apple-system, sans-serif" fill="currentColor">
        a
      </text>
    </svg>
  );
}

export function MoreIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <g fill="currentColor">
        <circle cx="5" cy="12" r="1.8" />
        <circle cx="12" cy="12" r="1.8" />
        <circle cx="19" cy="12" r="1.8" />
      </g>
    </svg>
  );
}

export function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v6M14 11v6" />
      </g>
    </svg>
  );
}

export function BookmarkIcon({ filled }: { filled?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path d="M6 3.5h12v17l-6-4.2-6 4.2z" fill={filled ? "currentColor" : "none"} stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" />
    </svg>
  );
}

export function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <circle cx="10.5" cy="10.5" r="6.5" />
        <path d="M15.5 15.5 20.5 20.5" />
      </g>
    </svg>
  );
}

export function HighlighterIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">
        <path d="M14.5 4.5l5 5-8 8H6.5v-5z" />
        <path d="M4 21h9" />
      </g>
    </svg>
  );
}
