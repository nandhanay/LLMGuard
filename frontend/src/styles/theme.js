const THEME_STORAGE_KEY = 'llmguard-theme';

export function getStoredTheme() {
  try {
    const val = localStorage.getItem(THEME_STORAGE_KEY);
    if (val === 'light' || val === 'dark' || val === 'system') {
      return val;
    }
  } catch {
    // Ignore storage access errors
  }
  return 'system';
}

export function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') {
    root.setAttribute('data-theme', theme);
  } else {
    root.removeAttribute('data-theme');
  }
}

export function setStoredTheme(theme) {
  const normalized = theme === 'light' || theme === 'dark' ? theme : 'system';
  try {
    localStorage.setItem(THEME_STORAGE_KEY, normalized);
  } catch {
    // Ignore storage access errors
  }
  applyTheme(normalized);
  return normalized;
}

export function initTheme() {
  applyTheme(getStoredTheme());
}
