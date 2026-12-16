import { create } from 'zustand';

export type ThemeMode = 'light' | 'dark';

const THEME_KEY = 'app-financeiro-theme';
const LEGACY_THEME_KEY = 'app-theme';
const PRIVACY_KEY = 'app-financeiro-privacy';

function applyTheme(theme: ThemeMode) {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', theme === 'dark');
  document.documentElement.setAttribute('data-theme', theme);
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.setAttribute('content', theme === 'dark' ? '#171c24' : '#f4f6fb');
  }
}

function resolveInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') {
    return 'light';
  }

  const stored =
    window.localStorage.getItem(THEME_KEY) || window.localStorage.getItem(LEGACY_THEME_KEY);
  if (stored === 'light' || stored === 'dark') {
    return stored;
  }

  if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }

  return 'light';
}

interface UIStore {
  theme: ThemeMode;
  initialized: boolean;
  initTheme: () => void;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  privacyMode: boolean;
  togglePrivacy: () => void;
}

export const useUIStore = create<UIStore>((set, get) => ({
  theme: resolveInitialTheme(),
  initialized: false,
  privacyMode: typeof window !== 'undefined' && window.sessionStorage.getItem(PRIVACY_KEY) === '1',

  initTheme: () => {
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('privacy-mode', get().privacyMode);
    }
    if (get().initialized) {
      applyTheme(get().theme);
      return;
    }

    const theme = resolveInitialTheme();
    applyTheme(theme);
    set({ theme, initialized: true });
  },

  setTheme: (theme) => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(THEME_KEY, theme);
      window.localStorage.setItem(LEGACY_THEME_KEY, theme);
    }

    applyTheme(theme);
    set({ theme, initialized: true });
  },

  toggleTheme: () => {
    const nextTheme: ThemeMode = get().theme === 'dark' ? 'light' : 'dark';
    get().setTheme(nextTheme);
  },
  togglePrivacy: () => {
    const next = !get().privacyMode;
    if (typeof window !== 'undefined') window.sessionStorage.setItem(PRIVACY_KEY, next ? '1' : '0');
    if (typeof document !== 'undefined') document.documentElement.classList.toggle('privacy-mode', next);
    set({ privacyMode: next });
  },
}));
