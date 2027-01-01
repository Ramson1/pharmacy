export type ThemeMode = 'light' | 'dark' | 'auto';

export type Role = 'dev' | 'admin' | 'manager' | 'cashier' | 'storekeeper' | 'pharmacist';

export const ROLES: Role[] = ['dev', 'admin', 'manager', 'cashier', 'storekeeper', 'pharmacist'];

export const ROLE_LABELS: Record<Role, string> = {
  dev: 'Developer',
  admin: 'Administrator',
  manager: 'Manager',
  cashier: 'Cashier',
  storekeeper: 'Storekeeper',
  pharmacist: 'Pharmacist',
};

export type OrderType = 'walk_in' | 'prescription' | 'delivery';

export const ORDER_TYPE_LABELS: Record<OrderType, string> = {
  walk_in: 'Walk-in',
  prescription: 'Prescription',
  delivery: 'Delivery',
};

export type PaymentMethod = 'cash' | 'pos' | 'transfer';

export const PAYMENT_LABELS: Record<PaymentMethod, string> = {
  cash: 'Cash',
  pos: 'POS / Card',
  transfer: 'Bank Transfer',
};

export type SaleStatus = 'completed' | 'voided' | 'refunded';

export type KotStatus = 'pending' | 'preparing' | 'ready' | 'served' | 'cancelled';

export const DISPENSE_STATUSES: KotStatus[] = ['pending', 'preparing', 'ready', 'served'];

export type CashbackEntryType = 'earn' | 'redeem' | 'reversal' | 'adjust' | 'expiry';

export interface CartLineInput {
  productId: string;
  /** Name of a portion size defined on the product, or undefined for the base price. */
  size?: string;
  qty: number;
}

export interface PricedLine {
  productId: string;
  name: string;
  categoryId: string | null;
  section: string;
  size?: string;
  unitPrice: number;
  cost: number;
  qty: number;
  total: number;
  isDispensing: boolean;
}

export interface Settings {
  pharmacy_name: string;
  pharmacy_phone: string;
  pharmacy_address: string;
  currency_symbol: string;
  vat_rate: number;
  prices_include_vat: boolean;
  cashback_enabled: boolean;
  cashback_rate: number;
  cashback_min_redeem: number;
  cashback_expiry_days: number;
  discount_limit_cashier: number;
  /** Hashed manager PIN used to void or refund a sale. Empty means any admin/manager PIN works. */
  manager_pin: string;
  receipt_footer: string;
  theme: ThemeMode;
  shop_bank_name: string;
  shop_bank_account_name: string;
  shop_bank_account_number: string;
  dispensing_stations: string;
  auto_backup_hours: number;
  sync_url: string;
  sync_anon_key: string;
  tenant_id: string;
  device_id: string;
  device_name: string;
  sync_enabled: boolean;
  trial_seeded: boolean;
  license_public_key: string;
  /** JSON array of ShiftPreset: ready-made shift times such as Morning, Afternoon and Evening. */
  shift_presets: string;
}

export const DEFAULT_SETTINGS: Settings = {
  pharmacy_name: 'VitaRx Pharmacy',
  pharmacy_phone: '+234 800 000 0000',
  pharmacy_address: 'Lagos, Nigeria',
  currency_symbol: '₦',
  vat_rate: 7.5,
  prices_include_vat: false,
  cashback_enabled: true,
  cashback_rate: 5,
  cashback_min_redeem: 500,
  cashback_expiry_days: 0,
  discount_limit_cashier: 0,
  manager_pin: '',
  receipt_footer: 'Thank you for choosing VitaRx Pharmacy. Get well soon!',
  theme: 'light',
  shop_bank_name: '',
  shop_bank_account_name: '',
  shop_bank_account_number: '',
  dispensing_stations: 'Main Dispensing, Cold Chain, Controlled Drugs',
  auto_backup_hours: 24,
  sync_url: '',
  sync_anon_key: '',
  tenant_id: '',
  device_id: '',
  device_name: '',
  sync_enabled: false,
  trial_seeded: false,
  license_public_key: '',
  shift_presets: JSON.stringify([
    { id: 'morning', name: 'Morning', startTime: '07:00', endTime: '15:00' },
    { id: 'afternoon', name: 'Afternoon', startTime: '12:00', endTime: '20:00' },
    { id: 'evening', name: 'Evening', startTime: '16:00', endTime: '23:00' },
  ]),
};

/** A ready-made shift time the admin can pick when assigning a shift. */
export interface ShiftPreset {
  id: string;
  name: string;
  /** HH:MM in 24-hour time. */
  startTime: string;
  /** HH:MM in 24-hour time. */
  endTime: string;
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Default shift times: Morning, Afternoon and Evening. */
export function defaultShiftPresets(): ShiftPreset[] {
  return [
    { id: 'morning', name: 'Morning', startTime: '07:00', endTime: '15:00' },
    { id: 'afternoon', name: 'Afternoon', startTime: '12:00', endTime: '20:00' },
    { id: 'evening', name: 'Evening', startTime: '16:00', endTime: '23:00' },
  ];
}

/** Read and clean the saved shift presets. Falls back to the default times when empty or broken. */
export function parseShiftPresets(raw: unknown): ShiftPreset[] {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { return defaultShiftPresets(); }
  }
  if (!Array.isArray(value)) return defaultShiftPresets();
  const out: ShiftPreset[] = [];
  const names = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const name = String(o.name ?? '').trim().slice(0, 30);
    const startTime = String(o.startTime ?? '').trim();
    const endTime = String(o.endTime ?? '').trim();
    if (!name || names.has(name.toLowerCase())) continue;
    if (!TIME_RE.test(startTime) || !TIME_RE.test(endTime) || endTime <= startTime) continue;
    names.add(name.toLowerCase());
    out.push({ id: String(o.id ?? '').trim().slice(0, 40) || `preset-${out.length + 1}`, name, startTime, endTime });
    if (out.length >= 8) break;
  }
  return out.length > 0 ? out : defaultShiftPresets();
}
