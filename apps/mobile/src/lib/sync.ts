/**
 * Mobile cloud sync. Push outbox rows to Supabase, pull newer rows, cache the tenant license row.
 * Runs only when the cloud env vars are set in apps/mobile/.env.
 * Sync never blocks the UI: screens read SQLite, then sync updates SQLite.
 * Wi-Fi sync with the desktop runs in lan.ts. Both save into the same local SQLite store.
 *
 * Offline edits by several devices are merged (see merge.ts):
 *  - Before a row is pushed, the cloud copy is read and both copies are merged. A stale
 *    phone never overwrites a newer cloud row.
 *  - A merged row gets a timestamp newer than both copies, so the desktop and other phones
 *    pull it.
 *  - Stock quantity is never taken from an item row; it is the sum of stock_movements.
 */
import type { SQLiteDatabase } from 'expo-sqlite';
import { cloud, cloudEnabled, cloudTable, tenantId } from './supabase';
import { getDb, getState, nowIso, pendingCount, purgeDemoRows, setState } from './local-db';
import { applyRemoteRow, reconcileStock, REMOTE_COLUMNS, writeLocalRow, type RemoteTable } from './remote';
import { bumpAfter, isoOf, maxIso, mergeRow, sameRow, timeMs, type SyncRow } from './merge';

export interface MobileSyncStatus {
  enabled: boolean;
  online: boolean;
  syncing: boolean;
  last_sync_at: string | null;
  pending: number;
  error: string | null;
}

type Row = Record<string, unknown>;

const PULL_TABLES: RemoteTable[] = ['prescriptions', 'kot', 'inventory_items', 'stock_movements', 'users', 'staff_shifts', 'clock_records', 'settings'];

/** Prescriptions this device may push to the cloud (it edits tickets, prescriptions and stock usage). */
const PUSH_TABLES: readonly RemoteTable[] = ['prescriptions', 'kot', 'inventory_items', 'stock_movements'];

let syncing = false;
let online = false;
let lastError: string | null = null;

function isNetworkError(message: string): boolean {
  return /fetch|network|failed to fetch|timeout/i.test(message);
}

export async function syncStatus(): Promise<MobileSyncStatus> {
  return {
    enabled: cloudEnabled,
    online,
    syncing,
    last_sync_at: await getState('last_sync_at'),
    pending: await pendingCount(),
    error: lastError,
  };
}

async function noteHwm(db: SQLiteDatabase, stamp: unknown): Promise<void> {
  const cur = (await getState('sync_hwm')) ?? '';
  if (timeMs(stamp) > timeMs(cur)) await setState('sync_hwm', isoOf(timeMs(stamp)));
}

async function push(db: SQLiteDatabase): Promise<void> {
  if (!cloud) return;
  const queued = await db.getAllAsync<{ table_name: string; row_id: string }>(
    'SELECT table_name, row_id FROM outbox ORDER BY created_at LIMIT 300',
  );
  if (queued.length === 0) return;

  const byTable = new Map<RemoteTable, string[]>();
  for (const item of queued) {
    if (!PUSH_TABLES.includes(item.table_name as RemoteTable)) {
      // Drop entries this device does not own.
      await db.runAsync('DELETE FROM outbox WHERE table_name = ? AND row_id = ?', item.table_name, item.row_id);
      continue;
    }
    const table = item.table_name as RemoteTable;
    const ids = byTable.get(table) ?? [];
    if (!ids.includes(item.row_id)) ids.push(item.row_id);
    byTable.set(table, ids);
  }

  const clear = async (table: string, id: string) => {
    await db.runAsync('DELETE FROM outbox WHERE table_name = ? AND row_id = ?', table, id);
  };

  for (const table of PUSH_TABLES) {
    const ids = byTable.get(table);
    if (!ids || ids.length === 0) continue;

    // Read the cloud copies first, so a stale local row never overwrites a newer cloud row.
    const { data, error } = await cloud.from(cloudTable(table)).select('*').in('id', ids).eq('tenant_id', tenantId);
    if (error) throw new Error(`Push ${table}: ${error.message}`);
    const remoteMap = new Map((data ?? []).map((r) => [String((r as Row).id), r as Row]));

    for (const id of ids) {
      const local = await db.getFirstAsync<Row>(`SELECT * FROM ${table} WHERE id = ?`, id);
      if (!local) {
        await clear(table, id);
        continue;
      }
      const remote = remoteMap.get(id);
      const hwm = (await getState('sync_hwm')) ?? '';
      let merged: SyncRow;

      if (!remote) {
        merged = { ...local };
        merged.updated_at = isoOf(Math.max(timeMs(merged.updated_at), timeMs(hwm) + 1));
      } else {
        merged = mergeRow(table, local, remote);
        if (sameRow(table, merged, remote)) {
          // The cloud copy already has everything (and maybe more). Accept it locally.
          await writeLocalRow(db, table, String(local.id), local, merged);
          await clear(table, id);
          continue;
        }
        // Local adds changes. Make the merged copy newer than both copies and the high-water mark.
        merged.updated_at = bumpAfter(maxIso(local.updated_at, remote.updated_at), hwm);
      }

      const payload: Row = { tenant_id: tenantId };
      for (const col of REMOTE_COLUMNS[table]) {
        // Quantity of an existing stock item is the movement ledger total, never an item overwrite.
        if (table === 'inventory_items' && remote && col === 'qty') continue;
        payload[col] = merged[col] === undefined ? null : merged[col];
      }
      const { error: upErr } = await cloud.from(cloudTable(table)).upsert(payload, { onConflict: 'id' });
      if (upErr) throw new Error(`Push ${table}: ${upErr.message}`);
      await writeLocalRow(db, table, String(local.id), local, merged);
      await noteHwm(db, merged.updated_at);
      await clear(table, id);
    }
  }
}

/** Pull newer rows for one table. Pages through all changed rows. Returns the newest cloud stamp seen. */
async function pullTable(db: SQLiteDatabase, table: RemoteTable): Promise<string> {
  if (!cloud) return '';
  const key = `last_pull:${table}`;
  const cursor = await getState(key);
  const start = cursor ? new Date(Date.parse(cursor) - 5000).toISOString() : new Date(0).toISOString();
  const pageSize = 500;
  let from = 0;
  let maxSeen = '';

  for (;;) {
    let query = cloud
      .from(cloudTable(table))
      .select('*')
      .gt('updated_at', start)
      .order('updated_at', { ascending: true })
      .range(from, from + pageSize - 1);
    // Rows are tenant-scoped except the license table; users follow the same rule as the desktop.
    if (table !== 'licenses' && table !== 'users') query = query.eq('tenant_id', tenantId);
    const { data, error } = await query;
    if (error) throw new Error(`Pull ${table}: ${error.message}`);
    const rows = (data ?? []) as Row[];
    if (rows.length === 0) break;
    for (const row of rows) {
      if (timeMs(row.updated_at) > timeMs(maxSeen)) maxSeen = isoOf(timeMs(row.updated_at));
      await applyRemoteRow(db, table, row);
    }
    if (rows.length < pageSize) break;
    from += pageSize;
  }

  if (maxSeen) await setState(key, maxIso(cursor, maxSeen));
  return maxSeen;
}

async function pullLicense(db: SQLiteDatabase): Promise<void> {
  if (!cloud) return;
  const { data, error } = await cloud
    .from(cloudTable('licenses'))
    .select('*')
    .eq('tenant_id', tenantId)
    .order('updated_at', { ascending: false })
    .limit(1);
  if (error) throw new Error(`Pull licenses: ${error.message}`);
  const row = (data ?? [])[0] as Row | undefined;
  if (!row) return;
  await applyRemoteRow(db, 'licenses', row);
}

/** One full sync cycle: push local changes (merged with the cloud), pull newer rows, refresh the license cache. */
export async function syncNow(): Promise<MobileSyncStatus> {
  if (!cloudEnabled || !cloud || syncing) return syncStatus();
  syncing = true;
  try {
    const db = await getDb();
    await push(db);
    let maxSeen = '';
    for (const table of PULL_TABLES) {
      const seen = await pullTable(db, table);
      if (timeMs(seen) > timeMs(maxSeen)) maxSeen = isoOf(timeMs(seen));
    }
    await pullLicense(db);
    // Sample rows from offline review mode must not sit beside real synced rows.
    await purgeDemoRows(db);
    // Stock quantity is a ledger total, never a last-write-wins column.
    await reconcileStock(db);
    if (maxSeen) await noteHwm(db, maxSeen);
    await setState('last_sync_at', nowIso());
    online = true;
    lastError = null;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    lastError = message;
    if (isNetworkError(message)) online = false;
  } finally {
    syncing = false;
  }
  return syncStatus();
}

/** Start the background sync timer. Returns a stop function. */
export function startSync(onChange: (status: MobileSyncStatus) => void, intervalMs = 20_000): () => void {
  if (!cloudEnabled) {
    void syncStatus().then(onChange);
    return () => {};
  }
  const run = async () => {
    onChange(await syncNow());
  };
  void run();
  const timer = setInterval(() => void run(), intervalMs);
  return () => clearInterval(timer);
}
