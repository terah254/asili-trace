// Line icons and the brand mark, drawn here so no icon font or image service is needed. The
// Content Security Policy blocks style attributes, so they're styled by class, never inline.

const PATHS = {
  overview: 'M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z',
  deliveries:
    'M3 10h18l-2.2 9.2a1 1 0 0 1-1 .8H6.2a1 1 0 0 1-1-.8z M8 10l3-6 M16 10l-3-6 M9.5 14v3 M14.5 14v3',
  farmers: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21a8 8 0 0 1 16 0',
  plots: 'M9 4 3 6.5V20l6-2.5 6 2.5 6-2.5V4l-6 2.5z M9 4v13.5 M15 6.5V20',
  lots: 'M3.5 7.5 12 3.5l8.5 4-8.5 4z M3.5 7.5v9l8.5 4 8.5-4v-9 M12 11.5v9',
  dispatches:
    'M2.5 6.5h11v9h-11z M13.5 9.5h4l3 3.5v2.5h-7 M6.5 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M16.5 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  processing: 'M20 12a8 8 0 0 1-13.7 5.6 M4 12a8 8 0 0 1 13.7-5.6 M18 3v4h-4 M6 21v-4h4',
  flags: 'M5 21V4 M5 4h12l-2.5 4.5L17 13H5',
  payments:
    'M3 7.5h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M3 7.5 15 4v3.5 M16.5 13.5h1.5',
  metrics: 'M3 21h18 M5 17v-5 M10 17V6 M15 17V9 M20 17v-3',
  check: 'M12 3 4.5 6v5.5c0 4.6 3.1 8 7.5 9.5 4.4-1.5 7.5-4.9 7.5-9.5V6z M8.5 12l2.5 2.5 4.5-5',
  chain:
    'M9 15l6-6 M10.5 6.5 12 5a4 4 0 0 1 5.7 5.7L16 12.4 M13.5 17.5 12 19a4 4 0 0 1-5.7-5.7L7.6 11.6',
  leaf: 'M5 19C5 10.5 11 5 20 4.5 19.5 13.5 14 19 5 19z M5 19l8-8',
  pin: 'M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z M12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  received: 'M3 13.5h5l1.5 2.5h5l1.5-2.5h5 M5.5 5h13l2.5 8.5V19H3v-5.5z',
  calendar: 'M4 5.5h16V20H4z M4 10h16 M8.5 3v5 M15.5 3v5',
  building: 'M3 21h18 M5 21V9l7-5 7 5v12 M10 21v-5h4v5',
  signout: 'M14 4h5v16h-5 M10 8l-4 4 4 4 M6 12h10',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M20.5 20.5 16 16',
  arrow: 'M5 12h14 M13 6l6 6-6 6',
  download: 'M12 4v11 M7 10l5 5 5-5 M4 20h16',
  qr: 'M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h2.5v2.5H14z M17.5 17.5H20V20h-2.5z M14 20h1.5 M20 14v1.5',
  hash: 'M9.5 4 8 20 M16 4l-1.5 16 M4.5 9h15 M4 15h15',
  browser: 'M3 4.5h18v15H3z M3 9h18 M6.5 6.8h.01 M9.5 6.8h.01',
  lock: 'M6 11h12v9H6z M8.5 11V8a3.5 3.5 0 0 1 7 0v3',
} as const;

export type IconName = keyof typeof PATHS;

/** A decorative line icon. Its meaning is always in the text next to it. */
export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className ? `icon ${className}` : 'icon'}
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/** The Asili Trace mark: a coffee bean on a cherry-to-gold tile. */
export function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24" focusable="false">
        <ellipse cx="12" cy="12" rx="6" ry="8.5" transform="rotate(30 12 12)" fill="#fff" />
        <path
          d="M15.2 6.3c-2.4 1.6-1.6 4.4-3.2 5.9s-4 2.1-3.3 5.6"
          fill="none"
          stroke="#c2183a"
          strokeWidth={1.6}
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}
