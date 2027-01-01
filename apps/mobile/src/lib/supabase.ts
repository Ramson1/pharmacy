/**
 * Optional cloud connection for the staff app.
 * Set EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_ANON_KEY and EXPO_PUBLIC_TENANT_ID
 * in apps/mobile/.env. Without them the app runs in demo mode (sample tickets) so the
 * screens can be reviewed. The full offline SQLite + outbox sync lands in phase P5.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';
export const tenantId = process.env.EXPO_PUBLIC_TENANT_ID ?? '';

export const cloud: SupabaseClient | null =
  url && anonKey
    ? createClient(url, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: tenantId ? { 'x-tenant-id': tenantId } : {} },
      })
    : null;

export const cloudEnabled = Boolean(cloud && tenantId);

/** Every Supabase table name starts with this prefix. Local SQLite names stay the same. */
export function cloudTable(table: string): string {
  return `vitarx_${table}`;
}
