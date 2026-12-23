/** Dark or light, remembered on this device. The colours themselves are in tokens.css. */
import { useState } from 'react';

export type Theme = 'dark' | 'light';

const STORAGE = 'cf-theme';

export function savedTheme(): Theme {
  try {
    return localStorage.getItem(STORAGE) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset['theme'] = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#070b16' : '#f2f4fc');
  try {
    localStorage.setItem(STORAGE, theme);
  } catch {
    // Private browsing: the choice lasts until the page is closed.
  }
}

export function useTheme(): { theme: Theme; toggle: () => void } {
  const [theme, setTheme] = useState(savedTheme);
  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    setTheme(next);
  };
  return { theme, toggle };
}
