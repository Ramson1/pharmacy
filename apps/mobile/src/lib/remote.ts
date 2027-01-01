/**
 * Apply rows that arrive from the desktop (Wi-Fi) or from Supabase (cloud) into local SQLite.
 * The incoming row is merged with the local row (see merge.ts): a newer copy wins, ticket
 * status only moves forward, and a clock out is never lost. Stock quantity is never taken
 * from the item row: it is recomputed from the stock_movements ledger so sales and usage on
 * every device are counted.
 */
import type { SQLiteBindValue, SQLiteDatabase } from 'expo-sqlite';
import { bumpAfter, isoOf, maxIso, mergeRow, sameRow, timeMs, type SyncRow } from './merge';
import { enqueue } from './local-db';

export type RemoteTable =
  | 'prescriptions'
  | 'kot'
  | 'inventory_items'
  | 'stock_movements'
  | 'users'
  | 'staff_shifts'
  | 'clock_records'
  | 'licenses'
  | 'settings';

export const REMOTE_COLUMNS: Record<RemoteTable, string[]> = {
  prescriptions: ['id', 'rx_no', 'patient_id', 'patient_name', 'doctor_name', 'status', 'note', 'diagnosis', 'priority', 'refills', 'prescription_date', 'dispensed_by', 'dispensed_at', 'created_at', 'updated_at', 'deleted_at'],
  kot: ['id', 'sale_id', 'table_id', 'table_name', 'section', 'items_json', 'status', 'created_at', 'updated_at', 'ready_at', 'served_at', 'deleted_at'],
  inventory_items: ['id', 'name', 'unit', 'qty', 'cost', 'low_stock', 'expiry_date', 'batch_no', 'supplier', 'area', 'created_at', 'updated_at', 'deleted_at'],
  stock_movements: ['id', 'item_id', 'type', 'qty', 'reason', 'ref', 'user_id', 'area', 'used_by', 'created_at', 'updated_at', 'deleted_at'],
  users: ['id', 'name', 'role', 'username', 'active', 'updated_at', 'deleted_at'],
  staff_shifts: ['id', 'user_id', 'shift_date', 'start_time', 'end_time', 'position', 'note', 'status', 'assigned_by', 'assigned_by_name', 'created_at', 'updated_at', 'deleted_at'],
  clock_records: ['id', 'user_id', 'shift_id', 'clock_in_at', 'clock_out_at', 'clock_in_note', 'clock_out_note', 'created_at', 'updated_at', 'deleted_at'],
  licenses: ['id', 'tenant_id', 'plan', 'expires_at', 'token', 'max_devices', 'updated_at', 'deleted_at'],
  settings: ['id', 'value', 'updated_at'],
};

export const REMOTE_TABLES = Object.keys(REMOTE_COLUMNS) as RemoteTable[];

/** Convert a value for SQLite. Timestamps are stored as UTC ISO strings. */
export function bindValue(key: string, v: unknown): SQLiteBindValue {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' || typeof v === 'string') {
    if (typeof v === 'string' && key.endsWith('_at') && timeMs(v) > 0) return isoOf(timeMs(v));
    return v;
  }
  return String(v);
}

/** Update an existing local row from a merged row. Keeps local stock qty (ledger value). */
export async function writeLocalRow(
  db: SQLiteDatabase,
  table: RemoteTable,
  id: string,
  local: Record<string, unknown>,
  merged: Record<string, unknown>,
): Promise<void> {
  const cols = REMOTE_COLUMNS[table].filter(
    (c) => c !== 'id' && c in merged && !(table === 'inventory_items' && c === 'qty'),
  );
  if (cols.length === 0) return;
  await db.runAsync(
    `UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`,
    ...cols.map((c) => bindValue(c, merged[c])),
    id,
  );
}

/** Save one remote row, merging with any local changes. Returns true when the local row changed. */
export async function applyRemoteRow(db: SQLiteDatabase, table: RemoteTable, remote: Record<string, unknown>): Promise<boolean> {
  const id = String(remote.id ?? '');
  if (!id) return false;
  const local = await db.getFirstAsync<Record<string, unknown>>(`SELECT * FROM ${table} WHERE id = ?`, id);

  if (!local) {
    const cols = REMOTE_COLUMNS[table];
    const values = cols.map((c) => bindValue(c, remote[c]));
    await db.runAsync(
      `INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      ...values,
    );
    return true;
  }

  const localRow = local as SyncRow;
  const remoteRow = remote as SyncRow;
  const merged = mergeRow(table, localRow, remoteRow);
  if (table === 'inventory_items') merged.qty = local.qty;
  merged.id = id;

  // Local copy holds changes the incoming copy lacks (for example a clock out): keep them
  // and queue the merged row so the desktop and the cloud receive it too.
  if (!sameRow(table, merged, remoteRow)) {
    merged.updated_at = bumpAfter(maxIso(local.updated_at, remote.updated_at), '');
    await writeLocalRow(db, table, id, local, merged);
    await enqueue(table, id);
    return true;
  }

  if (sameRow(table, merged, localRow)) return false;
  await writeLocalRow(db, table, id, local, merged);
  return true;
}

/** Set each item quantity to the sum of its movement ledger. */
export async function reconcileStock(db: SQLiteDatabase): Promise<void> {
  await db.runAsync(
    `UPDATE inventory_items SET qty = ROUND((SELECT SUM(m.qty) FROM stock_movements m
       WHERE m.item_id = inventory_items.id AND m.deleted_at IS NULL), 2)
     WHERE EXISTS (SELECT 1 FROM stock_movements m WHERE m.item_id = inventory_items.id AND m.deleted_at IS NULL)
       AND ABS(qty - ROUND((SELECT SUM(m.qty) FROM stock_movements m
       WHERE m.item_id = inventory_items.id AND m.deleted_at IS NULL), 2)) > 0.0001`,
  );
}
