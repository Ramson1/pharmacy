/**
 * Local SQLite store for the staff app (expo-sqlite).
 * Offline-first: every read and write hits SQLite first. Sync is a background job.
 * The schema mirrors the desktop prescriptions the staff app needs (kot, prescriptions,
 * licenses) plus a local outbox and sync_state.
 */
import * as SQLite from 'expo-sqlite';

let opening: Promise<SQLite.SQLiteDatabase> | null = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kot (
  id TEXT PRIMARY KEY, sale_id TEXT, table_id TEXT, table_name TEXT, section TEXT NOT NULL DEFAULT 'Main Dispensing',
  items_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'pending', created_at TEXT, updated_at TEXT,
  ready_at TEXT, served_at TEXT, deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS prescriptions (
  id TEXT PRIMARY KEY, rx_no TEXT NOT NULL, patient_id TEXT, patient_name TEXT NOT NULL, doctor_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending', note TEXT NOT NULL DEFAULT '', diagnosis TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'normal', refills INTEGER NOT NULL DEFAULT 0, prescription_date TEXT NOT NULL DEFAULT '',
  dispensed_by TEXT NOT NULL DEFAULT '', dispensed_at TEXT,
  created_at TEXT, updated_at TEXT, deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS licenses (
  id TEXT PRIMARY KEY, tenant_id TEXT, plan TEXT, expires_at TEXT, token TEXT, max_devices INTEGER,
  updated_at TEXT, deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS inventory_items (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, unit TEXT NOT NULL DEFAULT 'pcs', qty REAL NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0, low_stock REAL NOT NULL DEFAULT 0, expiry_date TEXT, batch_no TEXT NOT NULL DEFAULT '',
  supplier TEXT NOT NULL DEFAULT '', area TEXT NOT NULL DEFAULT 'Dispensary',
  created_at TEXT, updated_at TEXT, deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS stock_movements (
  id TEXT PRIMARY KEY, item_id TEXT NOT NULL, type TEXT NOT NULL, qty REAL NOT NULL, reason TEXT NOT NULL DEFAULT '',
  ref TEXT, user_id TEXT, area TEXT NOT NULL DEFAULT '', used_by TEXT NOT NULL DEFAULT '',
  created_at TEXT, updated_at TEXT, deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS outbox (
  table_name TEXT NOT NULL, row_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (table_name, row_id)
);
CREATE TABLE IF NOT EXISTS lan_outbox (
  table_name TEXT NOT NULL, row_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (table_name, row_id)
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT '', username TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1, updated_at TEXT, deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS staff_shifts (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL DEFAULT '', shift_date TEXT NOT NULL DEFAULT '', start_time TEXT NOT NULL DEFAULT '',
  end_time TEXT NOT NULL DEFAULT '', position TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'scheduled', assigned_by TEXT, assigned_by_name TEXT NOT NULL DEFAULT '',
  created_at TEXT, updated_at TEXT, deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS clock_records (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL DEFAULT '', shift_id TEXT,
  clock_in_at TEXT NOT NULL DEFAULT '', clock_out_at TEXT, clock_in_note TEXT NOT NULL DEFAULT '', clock_out_note TEXT NOT NULL DEFAULT '',
  created_at TEXT, updated_at TEXT, deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS settings (
  id TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS sync_state (key TEXT PRIMARY KEY, value TEXT);
CREATE INDEX IF NOT EXISTS idx_kot_status ON kot(status);
CREATE INDEX IF NOT EXISTS idx_stock_movements_created ON stock_movements(created_at);
CREATE INDEX IF NOT EXISTS idx_staff_shifts_user_date ON staff_shifts(user_id, shift_date);
CREATE INDEX IF NOT EXISTS idx_clock_user_in ON clock_records(user_id, clock_in_at);
`;

export function nowIso(): string {
  return new Date().toISOString();
}

export function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!opening) {
    opening = SQLite.openDatabaseAsync('vitarx-staff.db').then(async (db) => {
      await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
      await db.execAsync(SCHEMA);
      // Older installs: add the detailed prescription columns one by one.
      const upgrades = [
        'ALTER TABLE prescriptions ADD COLUMN patient_id TEXT',
        "ALTER TABLE prescriptions ADD COLUMN diagnosis TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE prescriptions ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'",
        'ALTER TABLE prescriptions ADD COLUMN refills INTEGER NOT NULL DEFAULT 0',
        "ALTER TABLE prescriptions ADD COLUMN prescription_date TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE prescriptions ADD COLUMN dispensed_by TEXT NOT NULL DEFAULT ''",
        'ALTER TABLE prescriptions ADD COLUMN dispensed_at TEXT',
      ];
      for (const sql of upgrades) {
        try { await db.execAsync(sql); } catch { /* column already exists */ }
      }
      return db;
    });
  }
  return opening;
}

export async function getState(key: string): Promise<string | null> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM sync_state WHERE key = ?', key);
  return row?.value ?? null;
}

export async function setState(key: string, value: string): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    'INSERT INTO sync_state(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    value,
  );
}

/** Queue a local row for push to the cloud and to the desktop on the pharmacy Wi-Fi. Repeated edits to the same row collapse into one entry. */
export async function enqueue(table: string, rowId: string): Promise<void> {
  const db = await getDb();
  const now = nowIso();
  await db.runAsync(
    'INSERT INTO outbox(table_name, row_id, created_at) VALUES (?, ?, ?) ON CONFLICT(table_name, row_id) DO UPDATE SET created_at = excluded.created_at',
    table,
    rowId,
    now,
  );
  await db.runAsync(
    'INSERT INTO lan_outbox(table_name, row_id, created_at) VALUES (?, ?, ?) ON CONFLICT(table_name, row_id) DO UPDATE SET created_at = excluded.created_at',
    table,
    rowId,
    now,
  );
}

export interface LanOutboxRow {
  table_name: string;
  row_id: string;
  created_at: string;
}

/** Local changes still waiting to go to the desktop on Wi-Fi. */
export async function lanOutbox(limit = 200): Promise<LanOutboxRow[]> {
  const db = await getDb();
  return db.getAllAsync<LanOutboxRow>('SELECT table_name, row_id, created_at FROM lan_outbox ORDER BY created_at LIMIT ?', limit);
}

/** A row reached the desktop on Wi-Fi. The cloud outbox keeps it until the cloud has it too. */
export async function clearLanOutbox(table: string, rowId: string): Promise<void> {
  const db = await getDb();
  await db.runAsync('DELETE FROM lan_outbox WHERE table_name = ? AND row_id = ?', table, rowId);
}

/**
 * Delete the sample rows that the app seeds for offline review (demo prescriptions, tickets, stock).
 * Sample ids are fixed ('t1'..'t6', 'demo-*'), so real rows from the desktop or cloud never match.
 * Called once a real connection exists, so sample prescriptions do not sit beside the real prescriptions.
 */
export async function purgeDemoRows(db: SQLite.SQLiteDatabase): Promise<void> {
  await db.runAsync("DELETE FROM kot WHERE id LIKE 'demo-%'");
  await db.runAsync("DELETE FROM inventory_items WHERE id LIKE 'demo-stock-%'");
  await db.runAsync("DELETE FROM prescriptions WHERE id IN ('t1', 't2', 't3', 't4', 't5', 't6')");
}

export async function pendingCount(): Promise<number> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM outbox');
  return row?.n ?? 0;
}
