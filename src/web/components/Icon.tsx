export const ICON_PATHS = {
  'chevron-down': 'M6 9.5l6 6 6-6',
  'chevron-right': 'M9.5 6l6 6-6 6',
  'panel-left': 'M5 4.5h14A1.5 1.5 0 0 1 20.5 6v12a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18V6A1.5 1.5 0 0 1 5 4.5z M9.5 4.5v15',
  menu: 'M4 7h16 M4 12h16 M4 17h16',
  x: 'M6.5 6.5l11 11 M17.5 6.5l-11 11',
  plus: 'M12 5.5v13 M5.5 12h13',
  minus: 'M5.5 12h13',
  'arrow-down': 'M12 5v13.5 M6.5 13l5.5 5.5 5.5-5.5',
  message: 'M5.5 4.5h13A1.5 1.5 0 0 1 20 6v9a1.5 1.5 0 0 1-1.5 1.5H11l-4.5 4v-4h-1A1.5 1.5 0 0 1 4 15V6a1.5 1.5 0 0 1 1.5-1.5z',
  'message-plus': 'M5.5 4.5h13A1.5 1.5 0 0 1 20 6v9a1.5 1.5 0 0 1-1.5 1.5H11l-4.5 4v-4h-1A1.5 1.5 0 0 1 4 15V6a1.5 1.5 0 0 1 1.5-1.5z M12 7.5v6 M9 10.5h6',
  'git-branch': 'M5 5.5a2 2 0 1 0 4 0a2 2 0 1 0-4 0 M5 18.5a2 2 0 1 0 4 0a2 2 0 1 0-4 0 M15 8a2 2 0 1 0 4 0a2 2 0 1 0-4 0 M7 7.5v9 M17 10c0 3.5-3.5 4.5-10 4.5',
  'alert-triangle': 'M12 4.5l8.5 14.5h-17z M12 10v4 M12 16.8v.01',
  info: 'M3.5 12a8.5 8.5 0 1 0 17 0a8.5 8.5 0 1 0-17 0 M12 11v5.5 M12 7.8v.01',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  copy: 'M10 8.5h8.5A1.5 1.5 0 0 1 20 10v9a1.5 1.5 0 0 1-1.5 1.5H10A1.5 1.5 0 0 1 8.5 19v-9A1.5 1.5 0 0 1 10 8.5z M15.5 5.5V5A1.5 1.5 0 0 0 14 3.5H5.5A1.5 1.5 0 0 0 4 5v9a1.5 1.5 0 0 0 1.5 1.5H6',
  code: 'M8.5 7l-5 5 5 5 M15.5 7l5 5-5 5',
  download: 'M12 4v11 M7 10.5l5 5 5-5 M5 19.5h14',
  maximize: 'M4.5 9.5v-5h5 M19.5 9.5v-5h-5 M4.5 14.5v5h5 M19.5 14.5v5h-5',
  keyboard: 'M4.5 6.5h15A1.5 1.5 0 0 1 21 8v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 16V8a1.5 1.5 0 0 1 1.5-1.5z M7 10.5h.01 M10.5 10.5h.01 M14 10.5h.01 M17 10.5h.01 M8 14h8',
  sun: 'M8.5 12a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0 M12 3v2 M12 19v2 M3 12h2 M19 12h2 M5.6 5.6l1.5 1.5 M16.9 16.9l1.5 1.5 M5.6 18.4l1.5-1.5 M16.9 7.1l1.5-1.5',
  moon: 'M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z',
  monitor: 'M5 4.5h14A1.5 1.5 0 0 1 20.5 6v8a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 14V6A1.5 1.5 0 0 1 5 4.5z M9 19.5h6 M12 15.5v4',
  settings: 'M4 7h9 M19 7h1 M4 17h3 M13 17h7 M16 4.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5 M10 14.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5',
  clock: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18 M12 7.5V12l3 2',
  pin: 'M8.5 4.5h7 M10 4.5v5l-2.5 4.5h9L14 9.5v-5 M12 14v6',
  fold: 'M7 4l5 5 5-5 M7 20l5-5 5 5',
  unfold: 'M7 9l5-5 5 5 M7 15l5 5 5-5',
  stop: 'M7.5 7.5h9v9h-9z',
  compass: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18 M15.5 8.5l-2 5-5 2 2-5z',
} as const;

export type IconName = keyof typeof ICON_PATHS;

/** Decorative inline icon; the control that holds it carries the accessible name. */
export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}
