/**
 * Line icons drawn on a 24px grid. Each is one exported path, so an app's build keeps only the
 * ones it names, and nothing is fetched at run time.
 */

/** Decoration only: whatever it sits in must also say the same in words. */
export function Icon({ path }: { path: string }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={path} />
    </svg>
  );
}

export const home = 'M3 11l9-8 9 8M5 9.5V21h5v-6h4v6h5V9.5';
export const lead = 'M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.4 6.700 19.4l1.200-6L3.400 9.300l6-.7z';
export const people = 'M16 20v-1.500a4 4 0 00-4-4H7a4 4 0 00-4 4V20M9.500 11a3.500 3.500 0 100-7 3.500 3.500 0 000 7zM17 4.300a3.500 3.500 0 010 6.500M21 20v-1.500a4 4 0 00-3-3.900';
export const equipment = 'M4 4h16v12H4zM8 20h8M12 16v4M8 8h8M8 12h5';
export const jobs = 'M8 7V5a2 2 0 012-2h4a2 2 0 012 2v2M4 7h16v13H4zM4 12h16';
export const inbox = 'M4 13l2.500-8h11l2.500 8v6H4zM4 13h5l1.500 2.500h3L15 13h5';
export const message = 'M4 5h16v11H9l-5 4z';
export const spark = 'M12 3l1.800 5.200L19 10l-5.200 1.800L12 17l-1.800-5.200L5 10l5.200-1.800zM19 16v4M17 18h4';
export const route = 'M6 19a2 2 0 100-4 2 2 0 000 4zM18 9a2 2 0 100-4 2 2 0 000 4zM8 17h8a3 3 0 000-6H8a3 3 0 010-6h8';
export const calendar = 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4';
export const map = 'M9 4L3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14';
export const team = 'M12 12a4 4 0 100-8 4 4 0 000 8zM5 20a7 7 0 0114 0';
export const review = 'M9 4h6v3H9zM9 5H6v15h12V5h-3M9 14l2 2 4-4';
export const clock = 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 2';
export const quote = 'M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h4';
export const contract = 'M20 12a8 8 0 11-2.300-5.600M20 3v4h-4M9 12l2 2 4-4';
export const invoice = 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6';
export const stock = 'M3 8l9-5 9 5v8l-9 5-9-5zM3 8l9 5 9-5M12 13v8';
export const report = 'M4 20V4M4 20h16M8 16v-4M12 16V8M16 16v-6';
export const workflow = 'M4 4h6v6H4zM14 14h6v6h-6zM10 7h4a3 3 0 013 3v4';
export const badge = 'M4 5h16v14H4zM9 12a2 2 0 100-4 2 2 0 000 4zM6 16a3 3 0 016 0M14 10h4M14 14h3';
export const settings = 'M4 7h10M18 7h2M4 17h2M10 17h10M16 9a2 2 0 100-4 2 2 0 000 4zM8 19a2 2 0 100-4 2 2 0 000 4z';
export const audit = 'M12 3l8 3v5c0 5-3.500 8.500-8 10-4.500-1.500-8-5-8-10V6z M9 12l2 2 4-4';
export const menu = 'M4 6h16M4 12h16M4 18h16';
export const close = 'M6 6l12 12M18 6L6 18';
export const signOut = 'M9 4H4v16h5M15 8l4 4-4 4M19 12H9';
export const sun = 'M12 8a4 4 0 100 8 4 4 0 000-8zM12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600L7 7M17 17l1.400 1.400M18.400 5.600L17 7M7 17l-1.400 1.400';
export const moon = 'M19 14.500A8 8 0 019.500 5a8 8 0 109.500 9.500z';
export const scan = 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M4 12h16';
export const sync = 'M20 11a8 8 0 00-14.500-3.500M4 4v4h4M4 13a8 8 0 0014.500 3.500M20 20v-4h-4';
export const history = 'M4 12a8 8 0 102.300-5.600M4 4v4h4M12 8v4l3 2';
export const plus = 'M12 5v14M5 12h14';
export const alert = 'M12 4l9 16H3zM12 10v4M12 17v.01';
export const check = 'M20 6L9 17l-5-5';
