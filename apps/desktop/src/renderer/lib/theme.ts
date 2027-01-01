import type { ThemeMode } from '@vitarx/core';

let mq: MediaQueryList | null = null;
let mqHandler: (() => void) | null = null;

/**
 * Apply the chosen theme to the whole window.
 * light = light colors, dark = dark colors, auto = follow the operating system setting.
 */
export function applyTheme(mode: ThemeMode | undefined): void {
  if (typeof window === 'undefined') return;
  const chosen: ThemeMode = mode === 'dark' || mode === 'auto' ? mode : 'light';
  if (!mq) mq = window.matchMedia('(prefers-color-scheme: dark)');
  if (mqHandler) {
    mq.removeEventListener('change', mqHandler);
    mqHandler = null;
  }
  const set = () => {
    const resolved = chosen === 'auto' ? (mq!.matches ? 'dark' : 'light') : chosen;
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
  };
  if (chosen === 'auto') {
    mqHandler = set;
    mq.addEventListener('change', set);
  }
  set();
}
