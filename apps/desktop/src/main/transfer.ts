/**
 * Portable data file for offline transfer between devices.
 * Use this when two devices cannot sync over the internet or Wi-Fi: export on one device,
 * move the .json file (flash drive, Bluetooth, chat, email) and import it on the other.
 *
 * The file holds every synced business table (staff, drug catalog, patients, sales, prescriptions, stock
 * and stock movements, dispensing tickets, chat, shifts, clock records). Licenses and device
 * registry rows are not included: a license has its own renewal and code flow.
 *
 * Import MERGES with the data already on the device using the same rules as online sync
 * (newer updated_at wins, ticket status moves forward, clock out is never lost, stock qty is
 * rebuilt from the stock_movements ledger). Imported changes are queued in the outbox so
 * they also reach the cloud and Wi-Fi peers on the next sync.
 */
import { SYNCED_TABLES, isSyncedSettingKey, nowIso, type SyncedTable } from '@vitarx/core';
import { outbox, type Db } from './db';
import { bumpAfter, isoOf, maxIso, mergeRow, sameRow, timeMs, type SyncRow } from './merge';
import { uniqueLocalRow } from './sync';

export const TRANSFER_FORMAT = 'vitarx-transfer';
export const TRANSFER_VERSION = 1;

/** Business prescriptions included in the transfer file. */
export const TRANSFER_TABLES: SyncedTable[] = SYNCED_TABLES.filter((t) => t !== 'licenses' && t !== 'devices');

export interface TransferBundle {
  format: typeof TRANSFER_FORMAT;
  version: number;
  exported_at: string;
  source: string;
  prescriptions: Partial<Record<SyncedTable, SyncRow[]>>;
}

export interface TransferImportResult {
  prescriptions: number;
  rows: number;
  changed: number;
  exported_at: string | null;
}

function valueForSql(key: string, v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string' && key.endsWith('_at') && timeMs(v) > 0) return isoOf(timeMs(v));
  return v;
}

function tableColumns(db: Db, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
  return new Set(rows.map((r) => String(r.name ?? '')).filter(Boolean));
}

/** Read every synced business table into one JSON bundle. */
export function buildTransferBundle(db: Db, source = 'desktop'): TransferBundle {
  const prescriptions: Partial<Record<SyncedTable, SyncRow[]>> = {};
  for (const table of TRANSFER_TABLES) {
    const rows = db.prepare(`SELECT * FROM ${table}`).all() as SyncRow[];
    // Device identity, cloud connection and license values stay on this device.
    prescriptions[table] = table === 'settings' ? rows.filter((r) => isSyncedSettingKey(String(r.id ?? ''))) : rows;
  }
  return {
    format: TRANSFER_FORMAT,
    version: TRANSFER_VERSION,
    exported_at: nowIso(),
    source,
    prescriptions,
  };
}

/** Check a file before import. Throws a clear message when it is not a VitaRx data file. */
export function parseTransferBundle(text: string): TransferBundle {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('This file is not a VitaRx data file. Choose a .json file exported from the app.');
  }
  const b = data as Partial<TransferBundle> | null;
  if (!b || b.format !== TRANSFER_FORMAT || !b.prescriptions || typeof b.prescriptions !== 'object') {
    throw new Error('This file is not a VitaRx data file. Choose a .json file exported from the app.');
  }
  if (Number(b.version) !== TRANSFER_VERSION) {
    throw new Error(`This data file version (${String(b.version)}) is not supported by this app.`);
  }
  return {
    format: TRANSFER_FORMAT,
    version: TRANSFER_VERSION,
    exported_at: typeof b.exported_at === 'string' ? b.exported_at : '',
    source: typeof b.source === 'string' ? b.source : 'unknown',
    prescriptions: b.prescriptions as Partial<Record<SyncedTable, SyncRow[]>>,
  };
}

/** Set each inventory item quantity to the sum of its movement ledger. */
export function reconcileStock(db: Db): void {
  db.prepare(
    `UPDATE inventory_items SET qty = ROUND((SELECT SUM(m.qty) FROM stock_movements m
       WHERE m.item_id = inventory_items.id AND m.deleted_at IS NULL), 2)
     WHERE EXISTS (SELECT 1 FROM stock_movements m WHERE m.item_id = inventory_items.id AND m.deleted_at IS NULL)
       AND ABS(qty - ROUND((SELECT SUM(m.qty) FROM stock_movements m
       WHERE m.item_id = inventory_items.id AND m.deleted_at IS NULL), 2)) > 0.0001`,
  ).run();
}

/** Merge an imported data file into the local database. Existing data is kept and merged. */
export function importTransferBundle(db: Db, bundle: TransferBundle): TransferImportResult {
  let rows = 0;
  let changed = 0;
  const touched = new Set<string>();

  db.transaction(() => {
    for (const table of TRANSFER_TABLES) {
      const list = bundle.prescriptions[table];
      if (!Array.isArray(list) || list.length === 0) continue;
      const localCols = tableColumns(db, table);

      for (const raw of list) {
        if (!raw || typeof raw !== 'object') continue;
        const id = String((raw as SyncRow).id ?? '').trim();
        if (!id) continue;
        if (table === 'settings' && !isSyncedSettingKey(id)) continue;
        rows++;
        const incomingRaw: SyncRow = {};
        for (const [key, value] of Object.entries(raw as SyncRow)) {
          if (localCols.has(key)) incomingRaw[key] = valueForSql(key, value);
        }
        incomingRaw.id = id;
        if (!incomingRaw.updated_at) incomingRaw.updated_at = nowIso();
        // Keep local unique columns valid (username, patient code, receipt number).
        const incoming = uniqueLocalRow(db, table, incomingRaw);

        const local = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as SyncRow | undefined;
        if (!local) {
          const cols = Object.keys(incoming).filter((c) => localCols.has(c));
          db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
            .run(...cols.map((c) => valueForSql(c, incoming[c])));
          outbox(db, table, id);
          changed++;
          touched.add(table);
          continue;
        }

        const prev = local as SyncRow;
        const merged = uniqueLocalRow(db, table, { ...mergeRow(table, prev, incoming), id });
        // Quantity of an existing stock item comes from the merged movement ledger.
        if (table === 'inventory_items') merged.qty = prev.qty;
        if (sameRow(table, merged, prev)) continue;

        // Imported copy adds changes: make it newer than both copies so it travels onward.
        if (!sameRow(table, merged, incoming)) {
          merged.updated_at = bumpAfter(maxIso(prev.updated_at, incoming.updated_at), '');
        }
        const cols = Object.keys(prev).filter(
          (c) => c !== 'id' && c !== 'tenant_id' && c in merged && localCols.has(c) && !(table === 'inventory_items' && c === 'qty'),
        );
        if (cols.length > 0) {
          db.prepare(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`)
            .run(...cols.map((c) => valueForSql(c, merged[c])), id);
        }
        outbox(db, table, id);
        changed++;
        touched.add(table);
      }
    }
    reconcileStock(db);
  })();

  return { prescriptions: touched.size, rows, changed, exported_at: bundle.exported_at || null };
}
