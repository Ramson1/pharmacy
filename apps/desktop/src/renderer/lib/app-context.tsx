import { createContext, useContext } from 'react';
import type { Role, Settings } from '@vitarx/core';
import type { LicenseStatus } from '@vitarx/core/license';
import type { SessionUser } from '../../shared/types';

export type PageKey =
  | 'dashboard' | 'pos' | 'pharmacist' | 'prescriptions' | 'patients' | 'catalog'
  | 'inventory' | 'expenses' | 'reports' | 'shifts' | 'chat' | 'staff' | 'settings' | 'license' | 'developer'
  | 'sales';

export interface AppContextValue {
  session: SessionUser;
  settings: Settings;
  license: LicenseStatus;
  page: PageKey;
  navigate: (page: PageKey) => void;
  refreshSettings: () => Promise<void>;
  refreshLicense: () => Promise<void>;
  logout: () => void;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside the app shell.');
  return ctx;
}

export const ROLE_AVATAR: Record<Role, string> = {
  dev: 'linear-gradient(135deg,#065f46,#0d9488)',
  admin: 'linear-gradient(135deg,#047857,#10b981)',
  manager: 'linear-gradient(135deg,#059669,#34d399)',
  cashier: 'linear-gradient(135deg,#0f9d76,#34d399)',
  storekeeper: 'linear-gradient(135deg,#17a38a,#34d399)',
  pharmacist: 'linear-gradient(135deg,#0d9488,#5eead4)',
};
