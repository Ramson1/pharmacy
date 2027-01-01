import type { Role } from './types.ts';

/** Where stock is stored or used: main dispensary, retail shelf, cold chain, store room or controlled drugs cabinet. */
export const INVENTORY_AREAS = ['Dispensary', 'Retail Shelf', 'Cold Room', 'Store Room', 'Controlled Drugs'] as const;
export type InventoryArea = (typeof INVENTORY_AREAS)[number];

/** Common pharmacy units shown as suggestions in the unit field. Any other unit is still allowed. */
export const INVENTORY_UNITS = [
  'pcs', 'pack', 'box', 'carton', 'strip', 'sachet', 'bottle', 'vial', 'ampoule', 'tube', 'kg', 'g', 'litre', 'ml', 'roll', 'pair',
] as const;

/** Accept a known area name in any letter case; otherwise return the fallback area. */
export function normalizeArea(value: string | null | undefined, fallback = 'Dispensary'): string {
  const v = (value ?? '').trim();
  if (!v) return fallback;
  const hit = INVENTORY_AREAS.find((a) => a.toLowerCase() === v.toLowerCase());
  return hit ?? fallback;
}

/** Areas a role may take items from. Pharmacists use dispensary and cold chain; storekeepers and cashiers use retail. */
export function areasForRole(role: Role | string): string[] {
  if (role === 'pharmacist') return ['Dispensary', 'Cold Room', 'Controlled Drugs'];
  if (role === 'storekeeper' || role === 'cashier') return ['Retail Shelf', 'Dispensary'];
  return [...INVENTORY_AREAS];
}

/** Staff roles that are alerted when an item in their area is low. */
export function roleUsesArea(role: Role | string, area: string): boolean {
  if (role === 'admin' || role === 'manager' || role === 'dev') return true;
  return areasForRole(role).includes(normalizeArea(area));
}

export type StockStatus = 'out' | 'low' | 'ok';

/** Low-stock state for an item: out (zero), low (at or below level) or ok. */
export function stockStatus(qty: number, lowStock: number): StockStatus {
  if (qty <= 0) return 'out';
  if (qty <= lowStock) return 'low';
  return 'ok';
}

export function normalizeUnit(value: string | null | undefined, fallback = 'pcs'): string {
  return (value ?? '').trim() || fallback;
}
