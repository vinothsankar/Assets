export const THEME_KEY = 'itam-theme';

export function readStoredDark(): boolean {
  try {
    return localStorage.getItem(THEME_KEY) === 'dark';
  } catch {
    return false;
  }
}

export function applyTheme(dark: boolean): void {
  document.documentElement.classList.toggle('dark', dark);
  try {
    localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
  } catch {
    /* storage unavailable */
  }
}

/** Apply the persisted theme before first render so every page (including login) honours it. */
export function initTheme(): void {
  document.documentElement.classList.toggle('dark', readStoredDark());
}
