/** The interface's line icons, drawn on a 24 by 24 grid. */
const PATHS = {
  home: 'M3 11 12 4l9 7M5 10v10h14V10M10 20v-6h4v6',
  inbox: 'M4 13 6.5 5h11L20 13v6H4zM4 13h5l1 3h4l1-3h5',
  id: 'M3 5h18v14H3zM8 11a2 2 0 1 0 0-.01M5.5 16c.6-1.6 4.4-1.6 5 0M14 10h4M14 14h3',
  key: 'M14.5 9.5a4.5 4.5 0 1 0-4.2 4.5L12 15.500h2V18h2.500v2H20v-3l-6-5.500',
  wallet: 'M3 7h16v12H3zM3 7l12-3v3M15 13h4',
  people: 'M9 11a3 3 0 1 0 0-.01M3.500 19c.5-4 10.500-4 11 0M16 6a3 3 0 0 1 0 6M17 14.500c2 .4 3.300 2 3.500 4.500',
  org: 'M4 20V5h9v15M13 10h7v10M2 20h20M7 9h3M7 13h3M16 14h1M16 17h1',
  doc: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6',
  scale: 'M12 4v16M7 20h10M5 7h14M5 7l-3 7h6zM19 7l-3 7h6z',
  check: 'M5 12.500 10 17.500 19.500 7',
  checkc: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M8 12.300l2.700 2.700L16 9.500',
  shield: 'M12 3 5 6v5c0 5 3 8 7 10 4-2 7-5 7-10V6z',
  server: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  sun: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  ban: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M6 6l12 12',
  pulse: 'M3 12h4l3-7 4 14 3-7h4',
  log: 'M5 4h14v16H5zM9 8h6M9 12h6M9 16h3',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  help: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M9.500 9.500c.3-3 5-2.700 5 .2 0 1.800-2.500 2-2.500 3.800M12 17h.01',
  bell: 'M6 17V11a6 6 0 0 1 12 0v6l1.500 1h-15zM10 20.500h4',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14M16.500 16.500 21 21',
  menu: 'M4 7h16M4 12h16M4 17h16',
  x: 'M6 6l12 12M18 6 6 18',
  chev: 'M9 5l7 7-7 7',
  down: 'M5 9l7 7 7-7',
  back: 'M15 5l-7 7 7 7',
  up: 'M12 19V5M6 11l6-6 6 6',
  in: 'M12 5v14M6 13l6 6 6-6',
  plus: 'M12 5v14M5 12h14',
  out: 'M5 19 19 5M9 5h10v10',
  lock: 'M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3',
  eye: 'M2.500 12C6 5.500 18 5.500 21.500 12 18 18.500 6 18.500 2.500 12M12 9.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5',
  alert: 'M12 4 2.500 20h19zM12 10v4.500M12 17.500h.01',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 11v5M12 8h.01',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3.500 2',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  finger: 'M7 18c1-2 1-4 1-6a4 4 0 0 1 8 0c0 3 0 5-1 8M12 12c0 4-.5 6-2 9M4.500 15c.5-1.500.5-2 .5-3a7 7 0 0 1 14 0c0 2 0 3-.3 5',
  flag: 'M5 21V4h13l-3 4.500 3 4.500H5',
  swap: 'M4 8h15l-4-4M20 16H5l4 4',
  edit: 'M4 20l1-4L16 5l3 3L8 19z',
  file: 'M12 16V5M7 10l5-5 5 5M4 16v4h16v-4',
  more: 'M6 12h.01M12 12h.01M18 12h.01',
  compass: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M15.500 8.500l-2 5-5 2 2-5z',
  logout: 'M10 4H5v16h5M14 8l4 4-4 4M18 12H9',
  mail: 'M3 6h18v12H3zM3 7l9 6 9-6',
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  calendar: 'M4 6h16v14H4zM8 3v5M16 3v5M4 11h16',
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5M13.500 4l-3 16',
  refresh: 'M20 12a8 8 0 1 1-2.500-5.800M20 3v4h-4',
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg className="ic" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

/**
 * The Warrant Desk mark: the sealed record, a door just ajar in shade, and
 * the light between them. One narrow, accountable opening.
 */
export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false" style={{ flex: 'none' }}>
      <path fill="#0F766E" d="M8 0h11v32H8a8 8 0 0 1-8-8V8a8 8 0 0 1 8-8Z" />
      <path fill="#5EEAD4" d="M19 0h3.5v32H19z" />
      <path fill="#115E59" d="M22.5 0H24a8 8 0 0 1 8 8v16a8 8 0 0 1-8 8h-1.5z" />
    </svg>
  );
}
