import type { Role } from './types.ts';

/**
 * Prescriptions mirrored to Supabase. Order matters: parents first for pull.
 * Local-only prescriptions (outbox, settings, licenses, devices, audit_logs, shifts, ...)
 * are not in this list except licenses/devices which have dedicated handling.
 */
export const SYNCED_TABLES = [
  'users',
  'settings',
  'categories',
  'products',
  'patients',
  'prescriptions',
  'inventory_items',
  'recipes',
  'stock_movements',
  'sales',
  'sale_items',
  'sale_payments',
  'cashback_ledger',
  'expenses',
  'kot',
  'chat_messages',
  'staff_shifts',
  'clock_records',
  'licenses',
  'devices',
] as const;

export type SyncedTable = (typeof SYNCED_TABLES)[number];

/**
 * Settings keys that stay on each device and never sync: cloud connection values (from .env),
 * device identity and license data. Every other setting syncs over Wi-Fi and the cloud.
 */
export const LOCAL_SETTING_KEYS = [
  'sync_url',
  'sync_anon_key',
  'sync_enabled',
  'tenant_id',
  'device_id',
  'device_name',
  'license_public_key',
  'trial_seeded',
] as const;

/** True when a saved setting must be shared with other devices and the cloud. */
export function isSyncedSettingKey(key: string): boolean {
  return !(LOCAL_SETTING_KEYS as readonly string[]).includes(key);
}

/** Every Supabase table name starts with this prefix. Local SQLite names stay the same. */
export const CLOUD_TABLE_PREFIX = 'vitarx_';

/** Map a local table name to its Supabase table name. */
export function cloudTable(table: string): string {
  return `${CLOUD_TABLE_PREFIX}${table}`;
}

export interface OutboxRow {
  id: number;
  table_name: SyncedTable;
  row_id: string;
  created_at: string;
  tries: number;
  last_error: string | null;
}

export interface SyncStatus {
  configured: boolean;
  enabled: boolean;
  online: boolean;
  state: 'idle' | 'syncing' | 'ok' | 'error' | 'offline' | 'disabled';
  pending: number;
  last_push_at: string | null;
  last_pull_at: string | null;
  last_error: string | null;
  device_id: string;
  tenant_id: string;
}

export interface DeviceRow {
  id: string;
  name: string;
  kind: Role;
  platform: string;
  tenant_id: string;
  last_seen_at: string | null;
  last_sync_at: string | null;
  updated_at: string;
}

export interface LicenseRow {
  id: string;
  tenant_id: string;
  plan: string;
  expires_at: string;
  token: string;
  max_devices: number;
  updated_at: string;
  deleted_at: string | null;
}

export const SYNC_CONFIG_KEYS = [
  'sync_url',
  'sync_anon_key',
  'tenant_id',
  'device_id',
  'device_name',
  'sync_enabled',
] as const;
