/**
 * Portable data file for offline transfer between devices.
 * Use this when the phone cannot sync over Wi-Fi or the internet: export on one device,
 * move the .json file and import it on the other device.
 *
 * The file holds the staff app's synced prescriptions: users (without PIN hashes), pharmacy
 * prescriptions, dispensing tickets, inventory items, stock movements, staff shifts and clock records.
 * Import merges with the data already on the phone (same rules as online sync) and queues
 * the imported rows so they also go to the desktop and the cloud on the next connection.
 */
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { applyRemoteRow, reconcileStock, REMOTE_COLUMNS, type RemoteTable } from './remote';
import { enqueue, getDb } from './local-db';
import { syncNow } from './sync';
import { syncLanNow } from './lan';

export const TRANSFER_FORMAT = 'vitarx-transfer';
export const TRANSFER_VERSION = 1;

/** Prescriptions included in the mobile transfer file. Licenses stay with the desktop and cloud. */
const TRANSFER_TABLES: RemoteTable[] = [
  'users', 'prescriptions', 'kot', 'inventory_items', 'stock_movements', 'staff_shifts', 'clock_records', 'settings',
];

export interface MobileTransferExport {
  path: string;
  rows: number;
  prescriptions: number;
  shared: boolean;
}

export interface MobileTransferImport {
  cancelled: boolean;
  message: string;
  rows: number;
  changed: number;
  prescriptions: number;
}

/** Write all local data to a .json file in the cache folder and open the phone share sheet. */
export async function exportDataFile(): Promise<MobileTransferExport> {
  const db = await getDb();
  const prescriptions: Record<string, Array<Record<string, unknown>>> = {};
  let rows = 0;
  let tableCount = 0;
  for (const table of TRANSFER_TABLES) {
    const list = await db.getAllAsync<Record<string, unknown>>(`SELECT * FROM ${table}`);
    prescriptions[table] = list;
    if (list.length > 0) {
      tableCount++;
      rows += list.length;
    }
  }
  const bundle = {
    format: TRANSFER_FORMAT,
    version: TRANSFER_VERSION,
    exported_at: new Date().toISOString(),
    source: 'mobile',
    prescriptions,
  };
  const dir = FileSystem.cacheDirectory;
  if (!dir) throw new Error('This phone does not have a cache folder for the export file.');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const path = `${dir}vitarx-pharmacy-data-${stamp}.json`;
  await FileSystem.writeAsStringAsync(path, JSON.stringify(bundle));

  let shared = false;
  try {
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(path, {
        mimeType: 'application/json',
        dialogTitle: 'Save or send the VitaRx data file',
        UTI: 'public.json',
      });
      shared = true;
    }
  } catch { /* the share sheet was closed; the file is still saved in the cache folder */ }
  return { path, rows, prescriptions: tableCount, shared };
}

/** Pick a .json data file and merge its rows into this phone's database. */
export async function importDataFile(): Promise<MobileTransferImport> {
  const pick = await DocumentPicker.getDocumentAsync({
    type: ['application/json', 'text/plain', '*/*'],
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (pick.canceled || !pick.assets || pick.assets.length === 0) {
    return { cancelled: true, message: 'No file chosen.', rows: 0, changed: 0, prescriptions: 0 };
  }
  const text = await FileSystem.readAsStringAsync(pick.assets[0].uri);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('This file is not a VitaRx data file. Choose the .json file exported from the app.');
  }
  const bundle = data as { format?: string; version?: number; prescriptions?: Record<string, unknown> } | null;
  if (!bundle || bundle.format !== TRANSFER_FORMAT || !bundle.prescriptions || typeof bundle.prescriptions !== 'object') {
    throw new Error('This file is not a VitaRx data file. Choose the .json file exported from the app.');
  }
  if (Number(bundle.version) !== TRANSFER_VERSION) {
    throw new Error(`This data file version (${String(bundle.version)}) is not supported by this app.`);
  }

  const db = await getDb();
  let rows = 0;
  let changed = 0;
  const touched = new Set<string>();

  for (const table of TRANSFER_TABLES) {
    const list = bundle.prescriptions[table];
    if (!Array.isArray(list) || list.length === 0) continue;
    const cols = new Set(REMOTE_COLUMNS[table]);
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const row: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (cols.has(key)) row[key] = value;
      }
      const id = String(row.id ?? '').trim();
      if (!id) continue;
      row.id = id;
      rows++;
      const didChange = await applyRemoteRow(db, table, row);
      // Queue every imported row so it also reaches the desktop and cloud on the next sync.
      await enqueue(table, id);
      if (didChange) {
        changed++;
        touched.add(table);
      }
    }
  }
  await reconcileStock(db);
  // Try to send the imported rows right away when a connection is available.
  void syncNow();
  void syncLanNow();
  return {
    cancelled: false,
    message: `Imported ${changed} changed rows from ${rows} rows in the file. Data is saved and will sync on the next connection.`,
    rows,
    changed,
    prescriptions: touched.size,
  };
}
