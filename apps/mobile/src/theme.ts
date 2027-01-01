import { createContext, useContext } from 'react';

export type ThemeMode = 'light' | 'dark' | 'auto';

export interface AppTheme {
  /** Main brand colour: emerald green for buttons, header and active items. */
  accent: string;
  accent2: string;
  /** Secondary green for highlights and chips (kept name for older screens). */
  yellow: string;
  yellow2: string;
  onYellow: string;
  /** Deep green used for headers and strong marks. */
  pepper: string;
  pepper2: string;
  ink: string;
  ink2: string;
  ink3: string;
  mint: string;
  /** Strong green used for alerts and destructive text. */
  danger: string;
  bg: string;
  glass: string;
  glassStrong: string;
  border: string;
  shadow: string;
  /** Background for profile rows, inputs, tabs and other small surfaces. */
  surface: string;
  surfaceOn: string;
  inputBg: string;
  inputBorder: string;
  tabOnBg: string;
  onAccent: string;
  statusBar: 'light' | 'dark';
  radius: number;
  radiusSm: number;
  pill: number;
}

const base = {
  accent: '#059669', accent2: '#10b981',
  yellow: '#047857', yellow2: '#34d399', onYellow: '#ffffff',
  pepper: '#065f46', pepper2: '#059669',
  radius: 18, radiusSm: 12, pill: 999,
};

/** Clean white and emerald green — the light look. */
export const lightTheme: AppTheme = {
  ...base,
  ink: '#0b2b22',
  ink2: '#3f5b50',
  ink3: '#6b8378',
  mint: '#059669',
  danger: '#0b3d2e',
  bg: '#f4faf7',
  glass: '#ffffff',
  glassStrong: '#ffffff',
  border: '#e0efe8',
  shadow: '#064e3b',
  surface: '#f0faf5',
  surfaceOn: '#e3f7ee',
  inputBg: '#ffffff',
  inputBorder: '#d5e8e0',
  tabOnBg: '#059669',
  onAccent: '#ffffff',
  statusBar: 'dark',
};

/** Deep forest green night — the dark look. Still green and white only. */
export const darkTheme: AppTheme = {
  ...base,
  accent: '#10b981',
  accent2: '#34d399',
  yellow: '#34d399',
  yellow2: '#6ee7b7',
  onYellow: '#04241b',
  pepper: '#0a3a2c',
  pepper2: '#10b981',
  ink: '#eefaf5',
  ink2: '#c5e3d8',
  ink3: '#8fb3a6',
  mint: '#34d399',
  danger: '#6ee7b7',
  bg: '#07130f',
  glass: '#0c1f18',
  glassStrong: '#0e241c',
  border: 'rgba(255,255,255,0.10)',
  shadow: '#000000',
  surface: 'rgba(255,255,255,0.06)',
  surfaceOn: 'rgba(52,211,153,0.16)',
  inputBg: 'rgba(255,255,255,0.07)',
  inputBorder: 'rgba(255,255,255,0.12)',
  tabOnBg: '#10b981',
  onAccent: '#04241b',
  statusBar: 'light',
};

/** Static light theme kept for any module that does not use the hook yet. */
export const theme = lightTheme;

export interface ThemeContextValue {
  theme: AppTheme;
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
}

export const ThemeContext = createContext<ThemeContextValue>({
  theme: lightTheme,
  mode: 'light',
  setMode: () => {},
});

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
