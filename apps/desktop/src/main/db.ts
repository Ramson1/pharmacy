import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import {
  DEFAULT_SETTINGS,
  genId,
  isSyncedSettingKey,
  nowIso,
  type Settings,
  type Role,
} from '@vitarx/core';

/**
 * Local database = SQLite through Node's built-in `node:sqlite` (no native module to
 * compile, works identically in Node 25 and inside Electron). This small adapter keeps
 * small helpers the rest of the main process uses: `transaction()`.
 */
export interface SqlStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
}

export interface Db {
  prepare(sql: string): SqlStatement;
  exec(sql: string): void;
  close(): void;
  /** Run `fn` inside BEGIN IMMEDIATE / COMMIT (rollback on error). Returns a callable. */
  transaction<T>(fn: () => T): () => T;
}

export function hashPin(pin: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(pin, salt, 32).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPin(pin: string, stored: string): boolean {
  try {
    const [algo, salt, hash] = stored.split('$');
    if (algo !== 'scrypt' || !salt || !hash) return false;
    const candidate = scryptSync(pin, salt, 32);
    const expected = Buffer.from(hash, 'hex');
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  } catch {
    return false;
  }
}

const MIGRATIONS: string[] = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE users (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, username TEXT NOT NULL UNIQUE,
    pin_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, phone TEXT NOT NULL DEFAULT '',
    last_login_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
  );
  CREATE TABLE categories (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#0f9d76',
    sort INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, deleted_at TEXT
  );
  CREATE TABLE products (
    id TEXT PRIMARY KEY, category_id TEXT, name TEXT NOT NULL, sku TEXT NOT NULL DEFAULT '',
    generic_name TEXT NOT NULL DEFAULT '', strength TEXT NOT NULL DEFAULT '', form TEXT NOT NULL DEFAULT 'Tablet',
    rx_required INTEGER NOT NULL DEFAULT 0,
    price REAL NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0, sizes_json TEXT NOT NULL DEFAULT '[]',
    image TEXT NOT NULL DEFAULT '', available INTEGER NOT NULL DEFAULT 1, is_special INTEGER NOT NULL DEFAULT 0,
    special_price REAL, stock_item_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
  );
  CREATE TABLE patients (
    id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '',
    birthday TEXT, cashback_balance REAL NOT NULL DEFAULT 0, loyalty_points REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
  );
  CREATE TABLE prescriptions (
    id TEXT PRIMARY KEY, rx_no TEXT NOT NULL, patient_name TEXT NOT NULL, doctor_name TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending', note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
  );
  CREATE TABLE inventory_items (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, unit TEXT NOT NULL DEFAULT 'pcs', qty REAL NOT NULL DEFAULT 0,
    cost REAL NOT NULL DEFAULT 0, low_stock REAL NOT NULL DEFAULT 0, expiry_date TEXT,
    batch_no TEXT NOT NULL DEFAULT '', supplier TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
  );
  CREATE TABLE recipes (
    id TEXT PRIMARY KEY, product_id TEXT NOT NULL, item_id TEXT NOT NULL, qty REAL NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL, deleted_at TEXT
  );
  CREATE TABLE stock_movements (
    id TEXT PRIMARY KEY, item_id TEXT NOT NULL, type TEXT NOT NULL, qty REAL NOT NULL,
    reason TEXT NOT NULL DEFAULT '', ref TEXT, user_id TEXT, created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL, deleted_at TEXT
  );
  CREATE TABLE sales (
    id TEXT PRIMARY KEY, receipt_no TEXT NOT NULL UNIQUE, patient_id TEXT, user_id TEXT NOT NULL,
    order_type TEXT NOT NULL DEFAULT 'walk_in', table_id TEXT, subtotal REAL NOT NULL, discount REAL NOT NULL DEFAULT 0,
    vat REAL NOT NULL DEFAULT 0, delivery_fee REAL NOT NULL DEFAULT 0, total REAL NOT NULL,
    cashback_earned REAL NOT NULL DEFAULT 0, cashback_redeemed REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'completed', note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL, deleted_at TEXT
  );
  CREATE TABLE sale_items (
    id TEXT PRIMARY KEY, sale_id TEXT NOT NULL, product_id TEXT NOT NULL, name TEXT NOT NULL,
    size TEXT, qty REAL NOT NULL, unit_price REAL NOT NULL, cost REAL NOT NULL DEFAULT 0,
    total REAL NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
  );
  CREATE TABLE sale_payments (
    id TEXT PRIMARY KEY, sale_id TEXT NOT NULL, method TEXT NOT NULL, amount REAL NOT NULL,
    reference TEXT, updated_at TEXT NOT NULL, deleted_at TEXT
  );
  CREATE TABLE cashback_ledger (
    id TEXT PRIMARY KEY, patient_id TEXT NOT NULL, sale_id TEXT, type TEXT NOT NULL, amount REAL NOT NULL,
    balance_after REAL NOT NULL, reason TEXT, user_id TEXT, created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL, deleted_at TEXT
  );
  CREATE TABLE expenses (
    id TEXT PRIMARY KEY, category TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', amount REAL NOT NULL,
    method TEXT NOT NULL DEFAULT 'cash', date TEXT NOT NULL, user_id TEXT, created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL, deleted_at TEXT
  );
  CREATE TABLE licenses (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, plan TEXT NOT NULL, expires_at TEXT NOT NULL,
    token TEXT NOT NULL, max_devices INTEGER NOT NULL DEFAULT 5, updated_at TEXT NOT NULL, deleted_at TEXT
  );
  CREATE TABLE devices (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, platform TEXT NOT NULL DEFAULT '',
    tenant_id TEXT NOT NULL DEFAULT '', last_seen_at TEXT, last_sync_at TEXT,
    updated_at TEXT NOT NULL, deleted_at TEXT
  );
  CREATE TABLE held_orders (
    id TEXT PRIMARY KEY, label TEXT NOT NULL, order_type TEXT NOT NULL, table_id TEXT, patient_id TEXT,
    cart_json TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', user_id TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE kot (
    id TEXT PRIMARY KEY, sale_id TEXT NOT NULL, table_id TEXT, table_name TEXT, section TEXT NOT NULL DEFAULT 'Main Dispensing',
    items_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL, ready_at TEXT, served_at TEXT
  );
  CREATE TABLE shifts (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, opened_at TEXT NOT NULL, opening_float REAL NOT NULL DEFAULT 0,
    closed_at TEXT, counted_cash REAL, expected_cash REAL, note TEXT, status TEXT NOT NULL DEFAULT 'open'
  );
  CREATE TABLE audit_logs (
    id TEXT PRIMARY KEY, user_id TEXT, user_name TEXT NOT NULL, action TEXT NOT NULL, entity TEXT NOT NULL,
    entity_id TEXT, detail TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
  );
  CREATE TABLE outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT, table_name TEXT NOT NULL, row_id TEXT NOT NULL,
    created_at TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, last_error TEXT
  );
  CREATE UNIQUE INDEX outbox_unique ON outbox(table_name, row_id);
  CREATE TABLE sync_state (key TEXT PRIMARY KEY, value TEXT);
  CREATE INDEX idx_sales_created ON sales(created_at);
  CREATE INDEX idx_sale_items_sale ON sale_items(sale_id);
  CREATE INDEX idx_ledger_patient ON cashback_ledger(patient_id);
  CREATE INDEX idx_kot_status ON kot(status);
  CREATE INDEX idx_stock_item ON stock_movements(item_id);
  `,
  // 2: kot is synced to the cloud mirror so the staff mobile app receives dispensing tickets.
  `
  ALTER TABLE kot ADD COLUMN deleted_at TEXT;
  CREATE INDEX idx_kot_updated ON kot(updated_at);
  `,
  // 3: inventory tracking by area, and who used/took each item.
  `
  ALTER TABLE inventory_items ADD COLUMN area TEXT NOT NULL DEFAULT 'Dispensing';
  ALTER TABLE stock_movements ADD COLUMN area TEXT NOT NULL DEFAULT '';
  ALTER TABLE stock_movements ADD COLUMN used_by TEXT NOT NULL DEFAULT '';
  CREATE INDEX idx_stock_created ON stock_movements(created_at);
  `,
  // 4: team chat messages. Shared instantly between devices on the same Wi-Fi network.
  `
  CREATE TABLE chat_messages (
    id TEXT PRIMARY KEY, from_user_id TEXT, from_name TEXT NOT NULL, from_role TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL, device_id TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
  );
  CREATE INDEX idx_chat_created ON chat_messages(created_at);
  `,
  // 5: team chat messages also sync to the cloud. updated_at tracks the last change for sync.
  `
  ALTER TABLE chat_messages ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
  UPDATE chat_messages SET updated_at = created_at WHERE updated_at = '';
  CREATE INDEX idx_chat_updated ON chat_messages(updated_at);
  `,
  // 6: staff shift schedule (assigned by admin / manager) and staff clock in / clock out records.
  `
  CREATE TABLE staff_shifts (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, shift_date TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL,
    position TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'scheduled',
    assigned_by TEXT, assigned_by_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
  );
  CREATE INDEX idx_staff_shifts_user_date ON staff_shifts(user_id, shift_date);
  CREATE INDEX idx_staff_shifts_date ON staff_shifts(shift_date);
  CREATE TABLE clock_records (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, shift_id TEXT,
    clock_in_at TEXT NOT NULL, clock_out_at TEXT, clock_in_note TEXT NOT NULL DEFAULT '', clock_out_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
  );
  CREATE INDEX idx_clock_user_in ON clock_records(user_id, clock_in_at);
  CREATE INDEX idx_clock_shift ON clock_records(shift_id);
  `,
  // 7: every stock quantity must come from the movement ledger (opening stock + sale, use, delivery,
  // waste, adjust and refund movements). Add one opening movement per item so the ledger sums to qty.
  `
  INSERT OR IGNORE INTO stock_movements(id, item_id, type, qty, reason, ref, user_id, area, used_by, created_at, updated_at, deleted_at)
  SELECT 'open-' || i.id, i.id, 'in',
         ROUND(i.qty - COALESCE((SELECT SUM(m.qty) FROM stock_movements m WHERE m.item_id = i.id AND m.deleted_at IS NULL), 0), 2),
         'Opening stock', NULL, NULL, i.area, '', i.created_at, i.updated_at, NULL
  FROM inventory_items i
  WHERE ABS(i.qty - COALESCE((SELECT SUM(m.qty) FROM stock_movements m WHERE m.item_id = i.id AND m.deleted_at IS NULL), 0)) > 0.0001;
  INSERT OR IGNORE INTO outbox(table_name, row_id, created_at)
  SELECT 'stock_movements', 'open-' || i.id, i.updated_at FROM inventory_items i;
  `,
  // 8: settings sync like other prescriptions. The row id is the setting key. Existing values are
  // queued so they reach the cloud and Wi-Fi peers after the update.
  `
  ALTER TABLE settings RENAME COLUMN key TO id;
  INSERT OR IGNORE INTO outbox(table_name, row_id, created_at)
  SELECT 'settings', id, updated_at FROM settings
  WHERE id NOT IN ('sync_url','sync_anon_key','sync_enabled','tenant_id','device_id','device_name','license_public_key','trial_seeded');
  `,
  // 9: patients on continuous treatment (admitted care plans) and detailed prescriptions.
  `
  ALTER TABLE patients ADD COLUMN care_type TEXT NOT NULL DEFAULT 'outpatient';
  ALTER TABLE patients ADD COLUMN diagnosis TEXT NOT NULL DEFAULT '';
  ALTER TABLE patients ADD COLUMN doctor_name TEXT NOT NULL DEFAULT '';
  ALTER TABLE patients ADD COLUMN treatment_plan TEXT NOT NULL DEFAULT '';
  ALTER TABLE patients ADD COLUMN treatment_start TEXT;
  ALTER TABLE patients ADD COLUMN treatment_end TEXT;
  ALTER TABLE prescriptions ADD COLUMN patient_id TEXT;
  ALTER TABLE prescriptions ADD COLUMN prescription_date TEXT NOT NULL DEFAULT '';
  ALTER TABLE prescriptions ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal';
  ALTER TABLE prescriptions ADD COLUMN diagnosis TEXT NOT NULL DEFAULT '';
  ALTER TABLE prescriptions ADD COLUMN refills INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE prescriptions ADD COLUMN dispensed_by TEXT NOT NULL DEFAULT '';
  ALTER TABLE prescriptions ADD COLUMN dispensed_at TEXT;
  `,
];

function migrate(db: Db): void {
  const current = Number((db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined)?.user_version ?? 0);
  for (let i = current; i < MIGRATIONS.length; i++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[i]);
      db.exec(`PRAGMA user_version = ${i + 1}`);
    })();
  }
}

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const raw = new DatabaseSync(path);
  raw.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;');
  const db: Db = {
    prepare: (sql) => raw.prepare(sql) as unknown as SqlStatement,
    exec: (sql) => raw.exec(sql),
    close: () => raw.close(),
    transaction: <T,>(fn: () => T) => () => {
      raw.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        raw.exec('COMMIT');
        return result;
      } catch (e) {
        try { raw.exec('ROLLBACK'); } catch { /* already rolled back */ }
        throw e;
      }
    },
  };
  migrate(db);
  return db;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export function getSettings(db: Db): Settings {
  const rows = db.prepare('SELECT id, value FROM settings').all() as Array<{ id: string; value: string }>;
  const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    if (!(row.id in DEFAULT_SETTINGS)) continue;
    try {
      const parsed = JSON.parse(row.value);
      const def = (DEFAULT_SETTINGS as unknown as Record<string, unknown>)[row.id];
      out[row.id] =
        typeof def === 'number' ? Number(parsed) : typeof def === 'boolean' ? Boolean(parsed) : String(parsed ?? '');
    } catch {
      /* ignore malformed setting */
    }
  }
  return out as unknown as Settings;
}

export function saveSettings(db: Db, partial: Record<string, unknown>): Settings {
  const now = nowIso();
  const stmt = db.prepare(
    'INSERT INTO settings(id, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
  );
  const synced: string[] = [];
  db.transaction(() => {
    for (const [key, value] of Object.entries(partial)) {
      if (!(key in DEFAULT_SETTINGS)) continue;
      stmt.run(key, JSON.stringify(value), now);
      if (isSyncedSettingKey(key)) synced.push(key);
    }
    for (const key of synced) outbox(db, 'settings', key);
  })();
  return getSettings(db);
}

/** Default values on a new device are dated 1970, so a saved cloud value always wins on first sync. */
const DEFAULT_SEED_STAMP = '1970-01-01T00:00:00.000Z';

function seedSettingIfMissing(db: Db, key: string, value: unknown, stamp?: string): void {
  const exists = db.prepare('SELECT 1 FROM settings WHERE id = ?').get(key);
  if (!exists) {
    db.prepare('INSERT INTO settings(id, value, updated_at) VALUES (?, ?, ?)').run(key, JSON.stringify(value), stamp ?? nowIso());
  }
}

// ---------------------------------------------------------------------------
// Outbox / audit helpers
// ---------------------------------------------------------------------------

export function outbox(db: Db, table: string, id: string): void {
  db.prepare(
    'INSERT INTO outbox(table_name, row_id, created_at) VALUES (?, ?, ?) ON CONFLICT(table_name, row_id) DO UPDATE SET created_at = excluded.created_at',
  ).run(table, id, nowIso());
}

export function audit(
  db: Db,
  user: { id: string | null; name: string; role?: Role },
  action: string,
  entity: string,
  entityId: string | null,
  detail = '',
): void {
  // Developer actions never show up in the audit log.
  if (user.role === 'dev') return;
  db.prepare(
    'INSERT INTO audit_logs(id, user_id, user_name, action, entity, entity_id, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(genId(), user.id, user.name, action, entity, entityId, detail, nowIso());
}

export function getSyncState(db: Db, key: string): string | null {
  const row = db.prepare('SELECT value FROM sync_state WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setSyncState(db: Db, key: string, value: string | null): void {
  if (value === null) db.prepare('DELETE FROM sync_state WHERE key = ?').run(key);
  else
    db.prepare(
      'INSERT INTO sync_state(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).run(key, value);
}

// ---------------------------------------------------------------------------
// Seed
// ---------------------------------------------------------------------------

export interface SeedOptions {
  deviceName?: string;
  deviceKind?: Role;
  skipSampleData?: boolean;
}

/** Seed default settings, the first admin, and a sample pharmacy catalog. Idempotent. */
export function seedDb(db: Db, opts: SeedOptions = {}): void {
  const now = nowIso();
  seedSettingIfMissing(db, 'device_id', genId());
  seedSettingIfMissing(db, 'device_name', opts.deviceName || 'Admin Desktop');
  seedSettingIfMissing(db, 'tenant_id', '');
  seedSettingIfMissing(db, 'license_public_key', '');
  // store defaults for all settings keys (synced defaults use an old stamp so cloud values win)
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    seedSettingIfMissing(db, k, v, isSyncedSettingKey(k) ? DEFAULT_SEED_STAMP : undefined);
  }

  const userCount = (db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c;
  if (userCount > 0) return;

  db.transaction(() => {
    const insUser = db.prepare(
      'INSERT INTO users(id, name, role, username, pin_hash, active, phone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)',
    );
    insUser.run(genId(), 'Pharmacy Admin', 'admin', 'admin', hashPin('1234'), '', now, now);
    insUser.run(genId(), 'Front Cashier', 'cashier', 'cashier', hashPin('1234'), '', now, now);
    insUser.run(genId(), 'Dispensing Lead', 'pharmacist', 'pharmacist', hashPin('1234'), '', now, now);
    insUser.run(genId(), 'Stock Keeper', 'storekeeper', 'storekeeper', hashPin('1234'), '', now, now);

    const deviceId = getSettings(db).device_id;
    db.prepare('INSERT INTO devices(id, name, kind, platform, tenant_id, last_seen_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      deviceId,
      opts.deviceName || 'Admin Desktop',
      opts.deviceKind ?? 'admin',
      'win32',
      '',
      now,
      now,
    );

    if (opts.skipSampleData) return;

    // Prescriptions (Rx records)
    const insRx = db.prepare(
      'INSERT INTO prescriptions(id, rx_no, patient_name, doctor_name, status, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const rxSeed: Array<[string, string, string, string, string]> = [
      ['RX-2601-0001', 'Ngozi Okafor', 'Dr. A. Adeyemi', 'pending', 'Amoxicillin 500mg x 21 capsules'],
      ['RX-2601-0002', 'Musa Ibrahim', 'Dr. K. Bello', 'pending', 'Metformin 500mg x 60 tablets'],
      ['RX-2601-0003', 'Folake Adebayo', 'Dr. A. Adeyemi', 'dispensing', 'Amlodipine 5mg x 30 tablets'],
      ['RX-2601-0004', 'Emeka Nwosu', 'Dr. S. Ojo', 'dispensing', 'Artemether/Lumefantrine x 24 tablets'],
      ['RX-2601-0005', 'Halima Yusuf', 'Dr. K. Bello', 'dispensed', 'Insulin Glargine 100IU/ml x 1 pen'],
      ['RX-2601-0006', 'Tolu Akin', 'Dr. S. Ojo', 'dispensed', 'Salbutamol Inhaler 100mcg x 1'],
      ['RX-2601-0007', 'Grace Etim', 'Dr. A. Adeyemi', 'pending', 'Azithromycin 500mg x 6 tablets'],
      ['RX-2601-0008', 'Ibrahim Sule', 'Dr. K. Bello', 'cancelled', 'Duplicate prescription — cancelled'],
    ];
    rxSeed.forEach(([rxNo, patientName, doctorName, status, note]) =>
      insRx.run(genId(), rxNo, patientName, doctorName, status, note, now, now),
    );

    // Inventory items (medicine batches and supplies)
    const inv: Record<string, string> = {};
    const insInv = db.prepare(
      'INSERT INTO inventory_items(id, name, unit, qty, cost, low_stock, expiry_date, batch_no, supplier, area, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const invSeed: Array<[string, string, string, number, number, number, string, string, string, string]> = [
      ['paracetamol', 'Paracetamol 500mg (100 packs)', 'pack', 40, 250, 8, '2027-08-31', 'PCM-2408', 'Emzor Pharma', 'Retail Shelf'],
      ['ibuprofen', 'Ibuprofen 400mg', 'pack', 30, 400, 6, '2027-05-31', 'IBU-2405', 'Emzor Pharma', 'Retail Shelf'],
      ['amoxicillin', 'Amoxicillin 500mg', 'pack', 24, 1600, 5, '2027-03-31', 'AMX-2403', 'GSK Nigeria', 'Dispensary'],
      ['azithro', 'Azithromycin 500mg', 'pack', 16, 3000, 4, '2027-07-31', 'AZI-2407', 'Fidson Healthcare', 'Dispensary'],
      ['coartem', 'Artemether/Lumefantrine', 'pack', 28, 2400, 6, '2027-09-30', 'ACT-2409', 'Novartis', 'Dispensary'],
      ['vitc', 'Vitamin C 1000mg', 'bottle', 60, 700, 10, '2028-01-31', 'VTC-2501', 'Vitabiotics', 'Retail Shelf'],
      ['ors', 'ORS Sachet 20.5g', 'sachet', 120, 300, 20, '2027-11-30', 'ORS-2411', 'May & Baker', 'Retail Shelf'],
      ['cough', 'Cough Syrup 100ml', 'bottle', 22, 1200, 5, '2027-04-30', 'CGH-2404', 'Fidson Healthcare', 'Retail Shelf'],
      ['metformin', 'Metformin 500mg', 'pack', 35, 900, 8, '2027-10-31', 'MET-2410', 'May & Baker', 'Dispensary'],
      ['amlodipine', 'Amlodipine 5mg', 'pack', 32, 1100, 7, '2027-12-31', 'AML-2412', 'May & Baker', 'Dispensary'],
      ['insulin', 'Insulin Glargine 100IU/ml', 'vial', 14, 8500, 4, '2027-06-30', 'INS-2406', 'Sanofi', 'Cold Room'],
      ['salbutamol', 'Salbutamol Inhaler 100mcg', 'pcs', 18, 3500, 4, '2027-08-31', 'SAL-2408', 'GSK Nigeria', 'Dispensary'],
      ['omeprazole', 'Omeprazole 20mg', 'pack', 30, 600, 6, '2027-07-31', 'OME-2407', 'Fidson Healthcare', 'Dispensary'],
      ['multivite', 'Multivitamin Syrup 200ml', 'bottle', 20, 1500, 5, '2027-05-31', 'MVT-2405', 'Vitabiotics', 'Retail Shelf'],
      ['mask', 'Face Mask 3-ply (50 pcs)', 'pack', 45, 800, 10, '2028-12-31', 'MSK-2501', 'MediSafe Supplies', 'Store Room'],
      ['gloves', 'Nitrile Gloves Medium (100)', 'box', 25, 2800, 5, '2028-10-31', 'GLV-2502', 'MediSafe Supplies', 'Store Room'],
    ];
    const insOpenMove = db.prepare(
      'INSERT OR IGNORE INTO stock_movements(id, item_id, type, qty, reason, ref, user_id, area, used_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)',
    );
    for (const [key, name, unit, qty, cost, low, expiry, batch, supplier, area] of invSeed) {
      const id = genId();
      inv[key] = id;
      insInv.run(id, name, unit, qty, cost, low, expiry, batch, supplier, area, now, now);
      insOpenMove.run(`open-${id}`, id, 'in', qty, 'Opening stock', area, '', now, now);
    }

    // Categories
    const cats: Record<string, string> = {};
    const insCat = db.prepare('INSERT INTO categories(id, name, color, sort, updated_at) VALUES (?, ?, ?, ?, ?)');
    const catSeed: Array<[string, string, string]> = [
      ['analgesics', 'Analgesics & Fever', '#0f9d76'],
      ['antibiotics', 'Antibiotics', '#0ea5a4'],
      ['antimalarials', 'Antimalarials', '#14b8a6'],
      ['vitamins', 'Vitamins & Supplements', '#34d399'],
      ['cardio', 'Cardiovascular', '#059669'],
      ['respiratory', 'Respiratory & Cough', '#0284c7'],
      ['gastro', 'Gastro & ORS', '#65a30d'],
      ['supplies', 'Medical Supplies', '#64748b'],
    ];
    catSeed.forEach(([key, name, color], i) => {
      const id = genId();
      cats[key] = id;
      insCat.run(id, name, color, i, now);
    });

    // Products (drug catalog)
    const insProd = db.prepare(
      `INSERT INTO products(id, category_id, name, sku, generic_name, strength, form, rx_required, price, cost, sizes_json, image, available, is_special, special_price, stock_item_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 1, ?, ?, ?, ?, ?)`,
    );
    const prod = (
      cat: string,
      name: string,
      sku: string,
      price: number,
      cost: number,
      info: { generic: string; strength: string; form: string; rx?: boolean; sizes?: Array<{ name: string; price: number }>; special?: number; stockItem?: string },
    ) => {
      insProd.run(
        genId(), cats[cat], name, sku, info.generic, info.strength, info.form, info.rx ? 1 : 0, price, cost,
        JSON.stringify(info.sizes ?? []), info.special ? 1 : 0, info.special ?? null,
        info.stockItem ? inv[info.stockItem] : null, now, now,
      );
    };
    prod('analgesics', 'Paracetamol 500mg', 'VRX-A01', 500, 250, { generic: 'Paracetamol', strength: '500mg', form: 'Tablet', stockItem: 'paracetamol', sizes: [{ name: '10 Tablets', price: 500 }, { name: '30 Tablets', price: 1200 }] });
    prod('analgesics', 'Ibuprofen 400mg', 'VRX-A02', 800, 400, { generic: 'Ibuprofen', strength: '400mg', form: 'Tablet', stockItem: 'ibuprofen' });
    prod('antibiotics', 'Amoxicillin 500mg', 'VRX-B01', 2500, 1600, { generic: 'Amoxicillin', strength: '500mg', form: 'Capsule', rx: true, stockItem: 'amoxicillin' });
    prod('antibiotics', 'Azithromycin 500mg', 'VRX-B02', 4500, 3000, { generic: 'Azithromycin', strength: '500mg', form: 'Tablet', rx: true, stockItem: 'azithro' });
    prod('antimalarials', 'Artemether/Lumefantrine', 'VRX-M01', 3800, 2400, { generic: 'Artemether/Lumefantrine', strength: '20/120mg', form: 'Tablet', rx: true, stockItem: 'coartem' });
    prod('vitamins', 'Vitamin C 1000mg', 'VRX-V01', 1500, 700, { generic: 'Ascorbic Acid', strength: '1000mg', form: 'Tablet', stockItem: 'vitc', sizes: [{ name: '30 Tablets', price: 1500 }, { name: '100 Tablets', price: 3800 }] });
    prod('gastro', 'ORS Sachet 20.5g', 'VRX-G01', 600, 300, { generic: 'Oral Rehydration Salts', strength: '20.5g', form: 'Sachet', stockItem: 'ors' });
    prod('respiratory', 'Cough Syrup 100ml', 'VRX-R01', 2200, 1200, { generic: 'Dextromethorphan', strength: '15mg/5ml', form: 'Syrup', stockItem: 'cough' });
    prod('cardio', 'Metformin 500mg', 'VRX-C01', 1800, 900, { generic: 'Metformin', strength: '500mg', form: 'Tablet', rx: true, stockItem: 'metformin' });
    prod('cardio', 'Amlodipine 5mg', 'VRX-C02', 2000, 1100, { generic: 'Amlodipine', strength: '5mg', form: 'Tablet', rx: true, stockItem: 'amlodipine' });
    prod('cardio', 'Insulin Glargine 100IU/ml', 'VRX-C03', 12000, 8500, { generic: 'Insulin Glargine', strength: '100IU/ml', form: 'Injection', rx: true, stockItem: 'insulin' });
    prod('respiratory', 'Salbutamol Inhaler 100mcg', 'VRX-R02', 5500, 3500, { generic: 'Salbutamol', strength: '100mcg', form: 'Inhaler', rx: true, stockItem: 'salbutamol' });
    prod('gastro', 'Omeprazole 20mg', 'VRX-G02', 1200, 600, { generic: 'Omeprazole', strength: '20mg', form: 'Capsule', stockItem: 'omeprazole' });
    prod('vitamins', 'Multivitamin Syrup 200ml', 'VRX-V02', 2800, 1500, { generic: 'Multivitamin', strength: '200ml', form: 'Syrup', stockItem: 'multivite' });
    prod('supplies', 'Face Mask 3-ply (50 pcs)', 'VRX-S01', 1500, 800, { generic: 'Protective Mask', strength: '3-ply', form: 'Pack', stockItem: 'mask', special: 1200 });
    prod('supplies', 'Nitrile Gloves Medium (100)', 'VRX-S02', 4500, 2800, { generic: 'Nitrile Gloves', strength: 'Medium', form: 'Box', stockItem: 'gloves' });

    // Sample patients
    const insCust = db.prepare(
      `INSERT INTO patients(id, code, name, phone, birthday, cashback_balance, loyalty_points, care_type, diagnosis, doctor_name, treatment_plan, treatment_start, treatment_end, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insCust.run(genId(), 'VRP-0001', 'Ada Obi', '08030000001', '1994-05-12', 'continuous', 'Type 2 Diabetes', 'Dr. A. Adeyemi', 'Metformin 500mg — 1 tablet twice daily, 90-day review', '2026-01-05', '2026-04-05', now, now);
    insCust.run(genId(), 'VRP-0002', 'Tunde Bakare', '08030000002', null, 'outpatient', '', '', '', null, null, now, now);
    insCust.run(genId(), 'VRP-0003', 'Chidinma Eze', '08030000003', '1988-11-03', 'continuous', 'Hypertension', 'Dr. K. Bello', 'Amlodipine 5mg — 1 tablet daily, 60-day review', '2026-01-12', '2026-03-12', now, now);
  })();
}
