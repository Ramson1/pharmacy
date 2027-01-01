/**
 * Local Wi-Fi sharing between desktop apps. No internet or cloud account is needed.
 * It shares team chat messages, dispensing tickets (DISPENSE) and stock (inventory) changes.
 *
 * How it works:
 *  - Every desktop app opens a small HTTP server on the LAN (port 47832 and up).
 *  - Every desktop app sends a UDP "hello" broadcast on port 47831 with its name,
 *    the signed-in staff member and its HTTP port. Peers reply with their own hello.
 *  - When a chat message or dispensing ticket changes, it is saved in the local SQLite
 *    database and posted to every known peer. Rows are de-duplicated by id.
 *  - A new peer receives recent chat messages and dispensing tickets once, so late joiners
 *    see the chat and the open dispensing tickets.
 *  - Dispensing ticket status changes (preparing, ready, served, cancelled) travel the same
 *    way, so the cashier sees when the dispensing finishes an order.
 *  - Stock items and stock movements travel the same way. A stock change on one device
 *    (sale deduction, use, delivery, waste, edit or delete) reaches every device at once.
 */
import { createSocket, type Socket as UdpSocket } from 'node:dgram';
import { createReadStream } from 'node:fs';
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import { DEFAULT_SETTINGS, genId, isSyncedSettingKey, localDateKey, nowIso, type Role, type UpdateManifest } from '@vitarx/core';
import { audit, outbox, verifyPin, type Db } from './db';
import { bumpAfter, maxIso, mergeRow, sameRow, type SyncRow } from './merge';
import type { ChatMessageRow, ChatPeer, ClockRecordRow, InventoryItemRow, KotRow, StaffShiftRow, StockMovementRow, PrescriptionRow } from '../shared/types';

// Pharmacy uses its own Wi-Fi ports. The restaurant app uses 47811 / 47812, so the two apps never see each other on one network.
const APP_ID = 'vitarx';
const DISCOVERY_PORT = 47831;
const HTTP_PORT_START = 47832;
const HTTP_PORT_TRIES = 10;
const HEARTBEAT_MS = 4000;
const PEER_TIMEOUT_MS = 16000;
const MAX_BODY_CHARS = 1000;
const MAX_CHAT_BYTES = 16 * 1024;
const MAX_DISPENSE_BYTES = 64 * 1024;
const MAX_STOCK_BYTES = 8 * 1024;
const DISPENSE_CATCHUP_DAYS = 2;
const DISPENSE_STATUSES: KotRow['status'][] = ['pending', 'preparing', 'ready', 'served', 'cancelled'];
const TABLE_STATUSES: PrescriptionRow['status'][] = ['pending', 'dispensing', 'dispensed', 'cancelled'];
const MAX_MOBILE_BYTES = 512 * 1024;
const MAX_SETTINGS_BYTES = 64 * 1024;
const MOBILE_PUSH_TABLES = ['kot', 'prescriptions', 'inventory_items', 'stock_movements'] as const;
const OWNER_ROLES = ['admin', 'manager', 'dev'];

interface LanChatOptions {
  getDb: () => Db;
  getDeviceId: () => string;
  getDeviceName: () => string;
  getSession: () => { id: string; name: string; role: Role } | null;
  emit: (name: string, payload: unknown) => void;
  /** Run a desktop RPC action as the staff member signed in on a phone (owner roles). */
  rpcAs?: (user: { id: string; name: string; role: Role; username?: string }, method: string, params: unknown) => Promise<unknown>;
  /** Saved app update manifest, shared with phones and other desktops on the Wi-Fi. */
  getUpdateManifest?: () => UpdateManifest | null;
  /** An update file kept on this computer, shared with devices that have no internet. */
  getUpdateFile?: (platformKey: string, version: string) => { path: string; filename: string; size: number } | null;
}

interface PeerRecord {
  deviceId: string;
  deviceName: string;
  userName: string;
  role: string;
  address: string;
  port: number;
  lastSeen: number;
}

interface HelloMessage {
  t: 'vrx-chat-hello';
  deviceId: string;
  deviceName: string;
  userName: string;
  role: string;
  port: number;
}

function parseHello(raw: string): HelloMessage | null {
  try {
    const v = JSON.parse(raw) as Partial<HelloMessage>;
    if (!v || v.t !== 'vrx-chat-hello' || typeof v.deviceId !== 'string' || !v.deviceId) return null;
    return {
      t: 'vrx-chat-hello',
      deviceId: v.deviceId,
      deviceName: String(v.deviceName ?? '').slice(0, 80),
      userName: String(v.userName ?? '').slice(0, 80),
      role: String(v.role ?? '').slice(0, 20),
      port: Number(v.port) || 0,
    };
  } catch {
    return null;
  }
}

function text(value: unknown, max: number): string {
  return String(value ?? '').slice(0, max);
}

function optionalText(value: unknown, max: number): string | null {
  return typeof value === 'string' && value ? value.slice(0, max) : null;
}

export interface RemoteSettingRow {
  id: string;
  value: string;
  updated_at: string;
}

/** Check a setting that arrived from another device on the LAN. Only synced keys are accepted. */
export function parseRemoteSetting(value: unknown): RemoteSettingRow | null {
  if (!value || typeof value !== 'object') return null;
  const o = value as Record<string, unknown>;
  const id = text(o.id, 80).trim();
  if (!id || !(id in DEFAULT_SETTINGS) || !isSyncedSettingKey(id)) return null;
  const raw = typeof o.value === 'string' ? o.value : '';
  if (!raw || raw.length > 20_000) return null;
  try { JSON.parse(raw); } catch { return null; }
  const updatedAt = typeof o.updated_at === 'string' && o.updated_at ? o.updated_at.slice(0, 40) : '';
  if (!updatedAt) return null;
  return { id, value: raw, updated_at: updatedAt };
}

/** Save one setting from another device. The newer copy wins. Returns true when the local value changed. */
export function applyRemoteSetting(db: Db, row: RemoteSettingRow): boolean {
  const local = db.prepare('SELECT * FROM settings WHERE id = ?').get(row.id) as SyncRow | undefined;
  if (!local) {
    db.prepare('INSERT INTO settings(id, value, updated_at) VALUES (?, ?, ?)').run(row.id, row.value, row.updated_at);
    outbox(db, 'settings', row.id);
    return true;
  }
  const merged = mergeRow('settings', local, row as unknown as SyncRow);
  if (sameRow('settings', merged, local)) return false;
  db.prepare('UPDATE settings SET value = ?, updated_at = ? WHERE id = ?').run(merged.value, merged.updated_at, row.id);
  outbox(db, 'settings', row.id);
  return true;
}

/** Check and clean a dispensing ticket that arrived from another device on the LAN. */
export function parseRemoteKot(value: unknown): KotRow | null {
  if (!value || typeof value !== 'object') return null;
  const o = value as Record<string, unknown>;
  const id = text(o.id, 80).trim();
  const saleId = text(o.sale_id, 80).trim();
  const itemsJson = text(o.items_json, 20_000).trim();
  const status = text(o.status, 20).trim() as KotRow['status'];
  if (!id || !saleId || !itemsJson || !DISPENSE_STATUSES.includes(status)) return null;
  try {
    if (!Array.isArray(JSON.parse(itemsJson))) return null;
  } catch {
    return null;
  }
  const createdAt = typeof o.created_at === 'string' && o.created_at ? o.created_at.slice(0, 40) : new Date().toISOString();
  const updatedAt = typeof o.updated_at === 'string' && o.updated_at ? o.updated_at.slice(0, 40) : createdAt;
  return {
    id,
    sale_id: saleId,
    table_id: optionalText(o.table_id, 80),
    table_name: optionalText(o.table_name, 120),
    section: text(o.section, 120) || 'Main Dispensing',
    items_json: itemsJson,
    status,
    created_at: createdAt,
    updated_at: updatedAt,
    ready_at: optionalText(o.ready_at, 40),
    served_at: optionalText(o.served_at, 40),
  };
}

/**
 * Save a dispensing ticket received from another device. Returns true when the local
 * database changed. An older copy never overwrites a newer ticket status.
 */
export function applyRemoteKot(db: Db, row: KotRow): boolean {
  const existing = db.prepare('SELECT * FROM kot WHERE id = ?').get(row.id) as KotRow | undefined;
  if (!existing) {
    db.prepare(
      `INSERT INTO kot(id, sale_id, table_id, table_name, section, items_json, status, created_at, updated_at, ready_at, served_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(row.id, row.sale_id, row.table_id, row.table_name, row.section, row.items_json, row.status, row.created_at, row.updated_at, row.ready_at, row.served_at);
    return true;
  }
  const prev = existing as unknown as SyncRow;
  const incoming = row as unknown as SyncRow;
  const merged = mergeRow('kot', prev, incoming);
  if (sameRow('kot', merged, prev)) return false;
  // Local copy has progress the sender lacks (for example 'ready' vs 'preparing'): keep it
  // and give it a newer stamp so the desktop pushes the merged ticket to the cloud.
  if (!sameRow('kot', merged, incoming)) {
    merged.updated_at = bumpAfter(maxIso(prev.updated_at, incoming.updated_at), '');
    outbox(db, 'kot', row.id);
  }
  db.prepare(
    `UPDATE kot SET sale_id = ?, table_id = ?, table_name = ?, section = ?, items_json = ?, status = ?, created_at = ?, updated_at = ?, ready_at = ?, served_at = ?
     WHERE id = ?`,
  ).run(
    merged.sale_id as string, merged.table_id as string | null, merged.table_name as string | null, merged.section as string,
    merged.items_json as string, merged.status as string, merged.created_at as string, merged.updated_at as string,
    merged.ready_at as string | null, merged.served_at as string | null, row.id,
  );
  return true;
}

/**
 * Check and clean a stock item that arrived from another device on the LAN.
 */
export function parseRemoteInventoryItem(value: unknown): InventoryItemRow | null {
  if (!value || typeof value !== 'object') return null;
  const o = value as Record<string, unknown>;
  const id = text(o.id, 80).trim();
  const name = text(o.name, 160).trim();
  if (!id || !name) return null;
  const nonNegative = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  const qty = nonNegative(o.qty);
  const cost = nonNegative(o.cost ?? 0);
  const lowStock = nonNegative(o.low_stock ?? 0);
  if (qty === null || cost === null || lowStock === null) return null;
  const createdAt = typeof o.created_at === 'string' && o.created_at ? o.created_at.slice(0, 40) : new Date().toISOString();
  const updatedAt = typeof o.updated_at === 'string' && o.updated_at ? o.updated_at.slice(0, 40) : createdAt;
  return {
    id,
    name,
    unit: text(o.unit, 40).trim() || 'pcs',
    qty,
    cost,
    low_stock: lowStock,
    batch_no: text(o.batch_no, 60).trim(),
    supplier: text(o.supplier, 120).trim(),
    expiry_date: optionalText(o.expiry_date, 20),
    area: text(o.area, 60).trim() || 'Dispensary',
    created_at: createdAt,
    updated_at: updatedAt,
    deleted_at: optionalText(o.deleted_at, 40),
  };
}

/**
 * Save a stock item received from another device. Returns true when the local database
 * changed. An older copy never overwrites a newer item. The quantity is not copied for an
 * item we already have: quantity changes travel as stock movements (deltas), so two devices
 * that sell at the same time both subtract their sale. A new item takes the sender quantity
 * as its starting point.
 */
export function applyRemoteInventoryItem(db: Db, row: InventoryItemRow): boolean {
  const existing = db.prepare('SELECT * FROM inventory_items WHERE id = ?').get(row.id) as InventoryItemRow | undefined;
  if (!existing) {
    db.prepare(
      `INSERT INTO inventory_items(id, name, unit, qty, cost, low_stock, expiry_date, created_at, updated_at, deleted_at, area)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(row.id, row.name, row.unit, row.qty, row.cost, row.low_stock, row.expiry_date, row.created_at, row.updated_at, row.deleted_at, row.area);
    return true;
  }
  const prev = existing as unknown as SyncRow;
  const incoming = row as unknown as SyncRow;
  const merged = mergeRow('inventory_items', prev, incoming);
  // Quantity of an item we already have comes from the stock_movements ledger, not this row.
  merged.qty = existing.qty;
  if (sameRow('inventory_items', merged, prev)) return false;
  if (!sameRow('inventory_items', merged, incoming)) {
    merged.updated_at = bumpAfter(maxIso(prev.updated_at, incoming.updated_at), '');
    outbox(db, 'inventory_items', row.id);
  }
  db.prepare(
    `UPDATE inventory_items SET name = ?, unit = ?, cost = ?, low_stock = ?, expiry_date = ?, created_at = ?, updated_at = ?, deleted_at = ?, area = ?
     WHERE id = ?`,
  ).run(
    merged.name as string, merged.unit as string, merged.cost as number, merged.low_stock as number,
    (merged.expiry_date as string | null) ?? null, merged.created_at as string, merged.updated_at as string,
    (merged.deleted_at as string | null) ?? null, merged.area as string, row.id,
  );
  return true;
}

/** Check and clean a stock movement that arrived from another device on the LAN. */
export function parseRemoteMovement(value: unknown): StockMovementRow | null {
  if (!value || typeof value !== 'object') return null;
  const o = value as Record<string, unknown>;
  const id = text(o.id, 80).trim();
  const itemId = text(o.item_id, 80).trim();
  const type = text(o.type, 20).trim();
  if (!id || !itemId || !type) return null;
  if (typeof o.qty !== 'number' || !Number.isFinite(o.qty)) return null;
  const createdAt = typeof o.created_at === 'string' && o.created_at ? o.created_at.slice(0, 40) : new Date().toISOString();
  const updatedAt = typeof o.updated_at === 'string' && o.updated_at ? o.updated_at.slice(0, 40) : createdAt;
  return {
    id,
    item_id: itemId,
    type,
    qty: o.qty,
    reason: text(o.reason, 300),
    ref: optionalText(o.ref, 80),
    user_id: optionalText(o.user_id, 80),
    area: text(o.area, 60),
    used_by: text(o.used_by, 120),
    created_at: createdAt,
    updated_at: updatedAt,
    deleted_at: optionalText(o.deleted_at, 40),
  };
}

/**
 * Save a stock movement received from another device. Movements are never changed, so a
 * duplicate id is ignored. A new movement moves the quantity of a known item by its signed
 * value (a sale of 2 drinks is -2). If the item is not here yet, the item row that follows
 * carries the full quantity. Returns true when the local database changed.
 */
export function applyRemoteMovement(db: Db, row: StockMovementRow): boolean {
  const info = db.prepare(
    `INSERT OR IGNORE INTO stock_movements(id, item_id, type, qty, reason, ref, user_id, area, used_by, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(row.id, row.item_id, row.type, row.qty, row.reason, row.ref, row.user_id, row.area, row.used_by, row.created_at, row.updated_at, row.deleted_at);
  if (info.changes === 0) return false;
  const item = db.prepare('SELECT id, updated_at FROM inventory_items WHERE id = ?').get(row.item_id) as { id: string; updated_at: string } | undefined;
  if (item) {
    const stamp = row.updated_at > item.updated_at ? row.updated_at : item.updated_at;
    db.prepare('UPDATE inventory_items SET qty = ROUND(qty + ?, 2), updated_at = ? WHERE id = ?').run(row.qty, stamp, row.item_id);
  }
  return true;
}

// ---------------------------------------------------------------------------
// Prescriptions, staff shifts and clock records over the LAN
// ---------------------------------------------------------------------------

/** Check and clean a pharmacy table that arrived from another device on the LAN. */
export function parseRemoteTable(value: unknown): PrescriptionRow | null {
  if (!value || typeof value !== 'object') return null;
  const o = value as Record<string, unknown>;
  const id = text(o.id, 80).trim();
  const rxNo = text(o.rx_no, 60).trim();
  const patientName = text(o.patient_name, 120).trim();
  const status = text(o.status, 20).trim() as PrescriptionRow['status'];
  if (!id || !rxNo || !patientName || !TABLE_STATUSES.includes(status)) return null;
  const updatedAt = typeof o.updated_at === 'string' && o.updated_at ? o.updated_at.slice(0, 40) : new Date().toISOString();
  return {
    id,
    rx_no: rxNo,
    patient_id: optionalText(o.patient_id, 80),
    patient_name: patientName,
    doctor_name: text(o.doctor_name, 120).trim(),
    status,
    note: text(o.note, 500),
    prescription_date: text(o.prescription_date, 20).trim(),
    priority: o.priority === 'urgent' ? 'urgent' : 'normal',
    diagnosis: text(o.diagnosis, 500),
    refills: Number.isFinite(Number(o.refills)) ? Math.max(0, Math.trunc(Number(o.refills))) : 0,
    dispensed_by: text(o.dispensed_by, 120).trim(),
    dispensed_at: optionalText(o.dispensed_at, 40),
    created_at: optionalText(o.created_at, 40) ?? updatedAt,
    updated_at: updatedAt,
    deleted_at: optionalText(o.deleted_at, 40),
  };
}

/** Save a prescription from another device. An older copy never overwrites a newer one. */
export function applyRemoteTable(db: Db, row: PrescriptionRow): boolean {
  const existing = db.prepare('SELECT * FROM prescriptions WHERE id = ?').get(row.id) as PrescriptionRow | undefined;
  if (!existing) {
    db.prepare('INSERT INTO prescriptions(id, rx_no, patient_id, patient_name, doctor_name, diagnosis, priority, refills, prescription_date, status, note, dispensed_by, dispensed_at, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.rx_no, row.patient_id, row.patient_name, row.doctor_name, row.diagnosis, row.priority, row.refills, row.prescription_date,
        row.status, row.note, row.dispensed_by, row.dispensed_at, row.created_at, row.updated_at, row.deleted_at);
    return true;
  }
  const merged = mergeRow('prescriptions', existing as unknown as SyncRow, row as unknown as SyncRow);
  if (sameRow('prescriptions', merged, existing as unknown as SyncRow)) return false;
  if (!sameRow('prescriptions', merged, row as unknown as SyncRow)) outbox(db, 'prescriptions', row.id);
  db.prepare('UPDATE prescriptions SET rx_no = ?, patient_id = ?, patient_name = ?, doctor_name = ?, diagnosis = ?, priority = ?, refills = ?, prescription_date = ?, status = ?, note = ?, dispensed_by = ?, dispensed_at = ?, updated_at = ?, deleted_at = ? WHERE id = ?')
    .run(merged.rx_no as string, (merged.patient_id as string | null) ?? null, merged.patient_name as string, merged.doctor_name as string,
      (merged.diagnosis as string) ?? '', (merged.priority as string) === 'urgent' ? 'urgent' : 'normal', Number(merged.refills) || 0,
      (merged.prescription_date as string) ?? '', merged.status as string, (merged.note as string) ?? '',
      (merged.dispensed_by as string) ?? '', (merged.dispensed_at as string | null) ?? null,
      merged.updated_at as string, (merged.deleted_at as string | null) ?? null, row.id);
  return true;
}

/** Check and clean a staff shift that arrived from another device on the LAN. */
export function parseRemoteStaffShift(value: unknown): StaffShiftRow | null {
  if (!value || typeof value !== 'object') return null;
  const o = value as Record<string, unknown>;
  const id = text(o.id, 80).trim();
  const userId = text(o.user_id, 80).trim();
  const shiftDate = text(o.shift_date, 10).trim();
  const startTime = text(o.start_time, 5).trim();
  const endTime = text(o.end_time, 5).trim();
  if (!id || !userId || !/^\d{4}-\d{2}-\d{2}$/.test(shiftDate) || !/^\d{2}:\d{2}$/.test(startTime) || !/^\d{2}:\d{2}$/.test(endTime)) return null;
  const created = typeof o.created_at === 'string' && o.created_at ? o.created_at.slice(0, 40) : new Date().toISOString();
  const updated = typeof o.updated_at === 'string' && o.updated_at ? o.updated_at.slice(0, 40) : created;
  return {
    id,
    user_id: userId,
    shift_date: shiftDate,
    start_time: startTime,
    end_time: endTime,
    position: text(o.position, 60),
    note: text(o.note, 300),
    status: text(o.status, 20).trim() === 'cancelled' ? 'cancelled' : 'scheduled',
    assigned_by: optionalText(o.assigned_by, 80),
    assigned_by_name: text(o.assigned_by_name, 120),
    created_at: created,
    updated_at: updated,
    deleted_at: optionalText(o.deleted_at, 40),
  };
}

/** Save a staff shift from another device. An older copy never overwrites a newer one. */
export function applyRemoteStaffShift(db: Db, row: StaffShiftRow): boolean {
  const existing = db.prepare('SELECT * FROM staff_shifts WHERE id = ?').get(row.id) as StaffShiftRow | undefined;
  if (!existing) {
    db.prepare(
      `INSERT INTO staff_shifts(id, user_id, shift_date, start_time, end_time, position, note, status, assigned_by, assigned_by_name, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(row.id, row.user_id, row.shift_date, row.start_time, row.end_time, row.position, row.note, row.status,
      row.assigned_by, row.assigned_by_name, row.created_at, row.updated_at, row.deleted_at);
    return true;
  }
  const merged = mergeRow('staff_shifts', existing as unknown as SyncRow, row as unknown as SyncRow);
  if (sameRow('staff_shifts', merged, existing as unknown as SyncRow)) return false;
  if (!sameRow('staff_shifts', merged, row as unknown as SyncRow)) outbox(db, 'staff_shifts', row.id);
  db.prepare(
    `UPDATE staff_shifts SET user_id = ?, shift_date = ?, start_time = ?, end_time = ?, position = ?, note = ?, status = ?, assigned_by = ?, assigned_by_name = ?, created_at = ?, updated_at = ?, deleted_at = ?
     WHERE id = ?`,
  ).run(merged.user_id as string, merged.shift_date as string, merged.start_time as string, merged.end_time as string,
    merged.position as string, merged.note as string, merged.status as string, (merged.assigned_by as string | null) ?? null,
    merged.assigned_by_name as string, merged.created_at as string, merged.updated_at as string,
    (merged.deleted_at as string | null) ?? null, row.id);
  return true;
}

/** Check and clean a clock record that arrived from another device on the LAN. */
export function parseRemoteClockRecord(value: unknown): ClockRecordRow | null {
  if (!value || typeof value !== 'object') return null;
  const o = value as Record<string, unknown>;
  const id = text(o.id, 80).trim();
  const userId = text(o.user_id, 80).trim();
  const clockInAt = text(o.clock_in_at, 40).trim();
  if (!id || !userId || !clockInAt) return null;
  const created = typeof o.created_at === 'string' && o.created_at ? o.created_at.slice(0, 40) : new Date().toISOString();
  const updated = typeof o.updated_at === 'string' && o.updated_at ? o.updated_at.slice(0, 40) : created;
  return {
    id,
    user_id: userId,
    shift_id: optionalText(o.shift_id, 80),
    clock_in_at: clockInAt,
    clock_out_at: optionalText(o.clock_out_at, 40),
    clock_in_note: text(o.clock_in_note, 200),
    clock_out_note: text(o.clock_out_note, 200),
    created_at: created,
    updated_at: updated,
    deleted_at: optionalText(o.deleted_at, 40),
  };
}

/** Save a clock record from another device. An older copy never overwrites a newer one. */
export function applyRemoteClockRecord(db: Db, row: ClockRecordRow): boolean {
  const existing = db.prepare('SELECT * FROM clock_records WHERE id = ?').get(row.id) as ClockRecordRow | undefined;
  if (!existing) {
    db.prepare(
      `INSERT INTO clock_records(id, user_id, shift_id, clock_in_at, clock_out_at, clock_in_note, clock_out_note, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(row.id, row.user_id, row.shift_id, row.clock_in_at, row.clock_out_at, row.clock_in_note, row.clock_out_note,
      row.created_at, row.updated_at, row.deleted_at);
    return true;
  }
  const prev = existing as unknown as SyncRow;
  const incoming = row as unknown as SyncRow;
  const merged = mergeRow('clock_records', prev, incoming);
  if (sameRow('clock_records', merged, prev)) return false;
  if (!sameRow('clock_records', merged, incoming)) {
    merged.updated_at = bumpAfter(maxIso(prev.updated_at, incoming.updated_at), '');
    outbox(db, 'clock_records', row.id);
  }
  db.prepare(
    `UPDATE clock_records SET user_id = ?, shift_id = ?, clock_in_at = ?, clock_out_at = ?, clock_in_note = ?, clock_out_note = ?, created_at = ?, updated_at = ?, deleted_at = ?
     WHERE id = ?`,
  ).run(merged.user_id as string, (merged.shift_id as string | null) ?? null, merged.clock_in_at as string,
    (merged.clock_out_at as string | null) ?? null, merged.clock_in_note as string, merged.clock_out_note as string,
    merged.created_at as string, merged.updated_at as string, (merged.deleted_at as string | null) ?? null, row.id);
  return true;
}

// ---------------------------------------------------------------------------
// Staff phone sync over Wi-Fi (/mobile/sync)
// ---------------------------------------------------------------------------

export interface MobileSyncPush {
  table: string;
  row: Record<string, unknown>;
}

export interface MobileSyncRequest {
  deviceId: string;
  deviceName: string;
  /** Last server time the phone received. Empty on the first sync. */
  since: string;
  push: MobileSyncPush[];
  login?: { userId: string; pin: string; password?: string };
  clock?: { action: 'in' | 'out'; staffId: string; note?: string };
}

export interface MobileSyncOptions {
  deviceName: string;
  /** Desktop admin dashboard on this network (admin, manager or developer signed in). */
  admin: { online: boolean; deviceName: string | null };
}

export interface MobileSyncResult {
  ok: true;
  now: string;
  deviceId: string;
  deviceName: string;
  adminOnline: boolean;
  adminDeviceName: string | null;
  rows: {
    users: unknown[];
    prescriptions: unknown[];
    kot: unknown[];
    inventory_items: unknown[];
    stock_movements: unknown[];
    staff_shifts: unknown[];
    clock_records: unknown[];
    licenses: unknown[];
    settings: unknown[];
  };
  loginResult?: { ok: boolean; error?: string; token?: string; user?: { id: string; name: string; role: string; username: string } };
  clockResult?: { ok: boolean; error?: string; record?: ClockRecordRow; shift?: StaffShiftRow | null; minutes?: number };
  changed: {
    kot: string[];
    prescriptions: string[];
    inventory_items: string[];
    stock_movements: string[];
    staff_shifts: string[];
    clock_records: string[];
  };
  rejected: number;
}

/** Read and clean a staff phone sync request. Returns null when the request is unusable. */
export function parseMobileSyncRequest(value: unknown): MobileSyncRequest | null {
  if (!value || typeof value !== 'object') return null;
  const o = value as Record<string, unknown>;
  const deviceId = text(o.deviceId, 80).trim() || 'mobile-device';
  const deviceName = text(o.deviceName, 80).trim() || 'Staff phone';
  const since = typeof o.since === 'string' ? o.since.slice(0, 40) : '';
  const push: MobileSyncPush[] = [];
  if (Array.isArray(o.push)) {
    for (const item of o.push.slice(0, 1000)) {
      if (!item || typeof item !== 'object') continue;
      const p = item as Record<string, unknown>;
      const table = text(p.table, 40).trim();
      if (!(MOBILE_PUSH_TABLES as readonly string[]).includes(table)) continue;
      if (!p.row || typeof p.row !== 'object') continue;
      push.push({ table, row: p.row as Record<string, unknown> });
    }
  }
  let login: MobileSyncRequest['login'];
  if (o.login && typeof o.login === 'object') {
    const l = o.login as Record<string, unknown>;
    login = {
      userId: text(l.userId, 80).trim(),
      pin: text(l.pin, 10).trim(),
      password: typeof l.password === 'string' ? l.password.slice(0, 200) : undefined,
    };
  }
  let clock: MobileSyncRequest['clock'];
  if (o.clock && typeof o.clock === 'object') {
    const c = o.clock as Record<string, unknown>;
    const action = c.action === 'out' ? 'out' : c.action === 'in' ? 'in' : null;
    if (action) clock = { action, staffId: text(c.staffId, 80).trim(), note: text(c.note, 200) };
  }
  return { deviceId, deviceName, since, push, login, clock };
}

function pushRank(table: string): number {
  // Stock movements change the item quantity, so they must land before the item row.
  if (table === 'stock_movements') return 0;
  if (table === 'inventory_items') return 1;
  return 2;
}

function todayLocalKey(): string {
  return localDateKey(new Date());
}

/** Validate and run a staff phone login against the desktop staff table. */
function mobileLogin(db: Db, login: NonNullable<MobileSyncRequest['login']>): NonNullable<MobileSyncResult['loginResult']> {
  // Hidden developer sign in: the password comes from VRX_DEV_PASSWORD in the desktop .env file.
  if (login.password !== undefined) {
    const expected = process.env.VRX_DEV_PASSWORD || '';
    const given = login.password;
    if (!expected) return { ok: false, error: 'Developer access is not set up. Add VRX_DEV_PASSWORD to the desktop .env file.' };
    if (!given || given.length !== expected.length) return { ok: false, error: 'Incorrect developer password.' };
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
    if (diff !== 0) return { ok: false, error: 'Incorrect developer password.' };
    const now = nowIso();
    let dev = db.prepare("SELECT id, name, role, username FROM users WHERE role = 'dev' LIMIT 1")
      .get() as { id: string; name: string; role: string; username: string } | undefined;
    if (!dev) {
      const id = genId();
      db.prepare("INSERT INTO users(id, name, role, username, pin_hash, active, phone, created_at, updated_at) VALUES (?, 'Developer', 'dev', 'developer', '!dev', 1, '', ?, ?)")
        .run(id, now, now);
      outbox(db, 'users', id);
      dev = { id, name: 'Developer', role: 'dev', username: 'developer' };
    }
    db.prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?').run(now, now, dev.id);
    audit(db, { id: dev.id, name: dev.name, role: 'dev' }, 'auth.devLogin', 'users', dev.id, 'on phone');
    return { ok: true, user: dev };
  }
  const u = db.prepare('SELECT id, name, role, username, pin_hash FROM users WHERE id = ? AND active = 1 AND deleted_at IS NULL')
    .get(login.userId) as { id: string; name: string; role: string; username: string; pin_hash: string } | undefined;
  if (!u || u.role === 'dev' || !verifyPin(login.pin, u.pin_hash)) return { ok: false, error: 'Incorrect PIN. Please try again.' };
  return { ok: true, user: { id: u.id, name: u.name, role: u.role, username: u.username } };
}

/** Validate and run a staff phone clock in or clock out. Same rules as the desktop. */
function mobileClock(
  db: Db,
  clock: NonNullable<MobileSyncRequest['clock']>,
  opts: MobileSyncOptions,
): NonNullable<MobileSyncResult['clockResult']> {
  const action = clock.action === 'out' ? 'out' : 'in';
  const user = db.prepare('SELECT id, name, role FROM users WHERE id = ? AND active = 1 AND deleted_at IS NULL')
    .get(clock.staffId) as { id: string; name: string; role: Role } | undefined;
  if (!user || user.role === 'dev') return { ok: false, error: 'Your staff profile was not found. Ask the admin to check it.' };
  if (!opts.admin.online) {
    return { ok: false, error: `You must be on the same Wi-Fi network as the admin dashboard to clock ${action}. Connect to the pharmacy Wi-Fi and try again.` };
  }
  const open = db.prepare(
    'SELECT * FROM clock_records WHERE user_id = ? AND clock_out_at IS NULL AND deleted_at IS NULL ORDER BY clock_in_at DESC LIMIT 1',
  ).get(user.id) as ClockRecordRow | undefined;
  const note = text(clock.note, 200).trim();
  const actor = { id: user.id, name: user.name, role: user.role };
  if (action === 'in') {
    if (open) {
      const since = new Date(open.clock_in_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      return { ok: false, error: `You are already clocked in since ${since}. Clock out first.` };
    }
    const shifts = db.prepare(
      "SELECT * FROM staff_shifts WHERE user_id = ? AND shift_date = ? AND status = 'scheduled' AND deleted_at IS NULL ORDER BY start_time",
    ).all(user.id, todayLocalKey()) as unknown as StaffShiftRow[];
    const d = new Date();
    const mins = d.getHours() * 60 + d.getMinutes();
    const toMins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    const shift = shifts.find((s) => mins >= toMins(s.start_time) && mins <= toMins(s.end_time)) ?? shifts[0] ?? null;
    if (!shift && !OWNER_ROLES.includes(user.role)) {
      return { ok: false, error: 'You have no shift assigned for today. Ask your manager or administrator to assign a shift.' };
    }
    const now = nowIso();
    const id = genId();
    db.prepare(
      'INSERT INTO clock_records(id, user_id, shift_id, clock_in_at, clock_in_note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(id, user.id, shift?.id ?? null, now, note, now, now);
    outbox(db, 'clock_records', id);
    audit(db, actor, 'attendance.clockIn', 'clock_records', id,
      `${user.name} on phone${shift ? ` · ${shift.position || 'Shift'} ${shift.start_time}-${shift.end_time}` : ' · no assigned shift'}`);
    const record = db.prepare('SELECT * FROM clock_records WHERE id = ?').get(id) as ClockRecordRow;
    return { ok: true, record, shift };
  }
  if (!open) return { ok: false, error: 'You are not clocked in.' };
  const now = nowIso();
  db.prepare('UPDATE clock_records SET clock_out_at = ?, clock_out_note = ?, updated_at = ? WHERE id = ?')
    .run(now, note, now, open.id);
  outbox(db, 'clock_records', open.id);
  const minutes = Math.max(0, Math.round((Date.parse(now) - Date.parse(open.clock_in_at)) / 60_000));
  audit(db, actor, 'attendance.clockOut', 'clock_records', open.id, `${user.name} on phone · ${minutes} min`);
  const record = db.prepare('SELECT * FROM clock_records WHERE id = ?').get(open.id) as ClockRecordRow;
  return { ok: true, record, minutes };
}

/**
 * One staff phone sync cycle over Wi-Fi. The phone pushes its local changes, then gets every
 * row changed since its last sync. Stock keeps the movement-ledger rule: movements are applied
 * as deltas, never as an item quantity overwrite. Clock in and out is checked here with the
 * same rules as the desktop.
 */
export function mobileSync(db: Db, req: MobileSyncRequest, opts: MobileSyncOptions): MobileSyncResult {
  const changed: MobileSyncResult['changed'] = {
    kot: [], prescriptions: [], inventory_items: [], stock_movements: [], staff_shifts: [], clock_records: [],
  };
  let rejected = 0;
  for (const item of [...req.push].sort((a, b) => pushRank(a.table) - pushRank(b.table))) {
    if (item.table === 'kot') {
      const row = parseRemoteKot(item.row);
      if (!row) { rejected++; continue; }
      if (applyRemoteKot(db, row)) { outbox(db, 'kot', row.id); changed.kot.push(row.id); }
    } else if (item.table === 'stock_movements') {
      const row = parseRemoteMovement(item.row);
      if (!row) { rejected++; continue; }
      if (applyRemoteMovement(db, row)) {
        outbox(db, 'stock_movements', row.id);
        const present = db.prepare('SELECT id FROM inventory_items WHERE id = ?').get(row.item_id) as { id: string } | undefined;
        if (present) outbox(db, 'inventory_items', present.id);
        changed.stock_movements.push(row.id);
        changed.inventory_items.push(row.item_id);
      }
    } else if (item.table === 'inventory_items') {
      const row = parseRemoteInventoryItem(item.row);
      if (!row) { rejected++; continue; }
      if (applyRemoteInventoryItem(db, row)) { outbox(db, 'inventory_items', row.id); changed.inventory_items.push(row.id); }
    } else if (item.table === 'prescriptions') {
      const row = parseRemoteTable(item.row);
      if (!row) { rejected++; continue; }
      if (applyRemoteTable(db, row)) { outbox(db, 'prescriptions', row.id); changed.prescriptions.push(row.id); }
    }
  }

  let loginResult: MobileSyncResult['loginResult'];
  if (req.login) loginResult = mobileLogin(db, req.login);

  let clockResult: MobileSyncResult['clockResult'];
  if (req.clock) {
    clockResult = mobileClock(db, req.clock, opts);
    if (clockResult.ok && clockResult.record) changed.clock_records.push(clockResult.record.id);
  }

  const since = req.since;
  const rowsSince = <T>(sql: string, limit: number): T[] => db.prepare(`${sql} AND updated_at > ? ORDER BY updated_at ASC LIMIT ${limit}`).all(since) as unknown as T[];
  const rows = {
    users: db.prepare(
      "SELECT id, name, role, username, active, updated_at, deleted_at FROM users WHERE role != 'dev' AND updated_at > ? ORDER BY updated_at ASC LIMIT 500",
    ).all(since) as unknown[],
    prescriptions: rowsSince('SELECT * FROM prescriptions WHERE 1 = 1', 500),
    kot: rowsSince('SELECT * FROM kot WHERE 1 = 1', 500),
    inventory_items: rowsSince('SELECT * FROM inventory_items WHERE 1 = 1', 1000),
    stock_movements: rowsSince('SELECT * FROM stock_movements WHERE 1 = 1', 2000),
    staff_shifts: rowsSince('SELECT * FROM staff_shifts WHERE 1 = 1', 1000),
    clock_records: rowsSince('SELECT * FROM clock_records WHERE 1 = 1', 1000),
    licenses: rowsSince('SELECT id, tenant_id, plan, expires_at, token, max_devices, updated_at, deleted_at FROM licenses WHERE 1 = 1', 50),
    settings: (db.prepare('SELECT id, value, updated_at FROM settings WHERE updated_at > ? ORDER BY updated_at ASC LIMIT 500').all(since) as Array<{ id: string }>)
      .filter((r) => isSyncedSettingKey(r.id)),
  };

  return {
    ok: true,
    now: nowIso(),
    deviceId: req.deviceId,
    deviceName: req.deviceName,
    adminOnline: opts.admin.online,
    adminDeviceName: opts.admin.deviceName,
    rows,
    loginResult,
    clockResult,
    changed,
    rejected,
  };
}

export class LanChat {
  private udp: UdpSocket | null = null;
  private server: Server | null = null;
  private httpPort = 0;
  private peerMap = new Map<string, PeerRecord>();
  private timer: NodeJS.Timeout | null = null;
  /** Phones signed in over Wi-Fi. The token lets the phone run desktop actions as that user. */
  private mobileSessions = new Map<string, { id: string; name: string; role: Role; username: string; expires: number }>();

  constructor(private opts: LanChatOptions) {}

  start(): void {
    void this.startHttp().then((port) => {
      this.httpPort = port;
      if (port > 0) this.startUdp();
    });
  }

  stop(): void {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    try { this.udp?.close(); } catch { /* already closed */ }
    try { this.server?.close(); } catch { /* already closed */ }
    this.udp = null;
    this.server = null;
  }

  peers(): ChatPeer[] {
    return [...this.peerMap.values()].map((p) => ({
      deviceId: p.deviceId, deviceName: p.deviceName, userName: p.userName, role: p.role,
    }));
  }

  publish(row: ChatMessageRow): void {
    for (const peer of this.peerMap.values()) this.postJson(peer, '/message', row);
  }

  /** Send a new or changed dispensing ticket to every device on the Wi-Fi network. */
  publishKot(row: KotRow): void {
    for (const peer of this.peerMap.values()) this.postJson(peer, '/kot', row);
  }

  /** Send a new or changed stock item to every device on the Wi-Fi network. */
  publishInventoryItem(row: InventoryItemRow): void {
    for (const peer of this.peerMap.values()) this.postJson(peer, '/inventory', row);
  }

  /** Send a new stock movement (sale deduct, use, delivery, waste, edit, refund) to every device. */
  publishInventoryMovement(row: StockMovementRow): void {
    for (const peer of this.peerMap.values()) this.postJson(peer, '/stock-movement', row);
  }

  /** Send a new or changed staff shift to every desktop on the Wi-Fi network. */
  publishShift(row: StaffShiftRow): void {
    for (const peer of this.peerMap.values()) this.postJson(peer, '/shift', row);
  }

  /** Send a new or changed clock record to every desktop on the Wi-Fi network. */
  publishClockRecord(row: ClockRecordRow): void {
    for (const peer of this.peerMap.values()) this.postJson(peer, '/clock', row);
  }

  /** Send changed settings to every desktop on the Wi-Fi network. */
  publishSettings(rows: RemoteSettingRow[]): void {
    for (const row of rows) {
      for (const peer of this.peerMap.values()) this.postJson(peer, '/settings', row);
    }
  }

  /** Address and port staff phones use to reach this desktop on the Wi-Fi network. */
  info(): { port: number; addresses: string[] } {
    return { port: this.httpPort, addresses: this.reachableAddresses() };
  }

  /** IPv4 addresses of real network adapters (Wi-Fi / Ethernet), not virtual ones. */
  private reachableAddresses(): string[] {
    const virtual = /virtual|vmware|vbox|hyper-v|vEthernet|bluetooth|docker|wsl|loopback/i;
    const list: string[] = [];
    try {
      for (const [name, addrs] of Object.entries(networkInterfaces())) {
        if (virtual.test(name)) continue;
        for (const a of addrs ?? []) {
          if (a.family !== 'IPv4' || a.internal) continue;
          if (a.address.startsWith('127.') || a.address.startsWith('169.254.')) continue;
          list.push(a.address);
        }
      }
    } catch { /* ignore */ }
    // Fall back to all non-loopback addresses when nothing matched (e.g. odd adapter names).
    if (list.length === 0) {
      for (const a of this.localAddresses()) if (!a.startsWith('127.') && !a.startsWith('169.254.')) list.push(a);
    }
    return [...new Set(list)];
  }

  /** Web addresses of every desktop found on the Wi-Fi network. */
  peerUrls(): string[] {
    return [...this.peerMap.values()].map((p) => `http://${p.address}:${p.port}`);
  }

  // ---------------------------------------------------------------------------
  // HTTP endpoint (receives messages and dispensing tickets from peers on the LAN)
  // ---------------------------------------------------------------------------

  private async startHttp(): Promise<number> {
    for (let port = HTTP_PORT_START; port < HTTP_PORT_START + HTTP_PORT_TRIES; port++) {
      const ok = await new Promise<boolean>((resolve) => {
        const srv = createServer((req, res) => this.handleHttp(req, res));
        const onError = () => { srv.removeListener('listening', onListening); resolve(false); };
        const onListening = () => { srv.removeListener('error', onError); this.server = srv; resolve(true); };
        srv.once('error', onError);
        srv.once('listening', onListening);
        srv.listen(port, '0.0.0.0');
      });
      if (ok) return port;
    }
    return 0;
  }

  private handleHttp(req: IncomingMessage, res: ServerResponse): void {
    const reply = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && req.url === '/hello') {
      reply(200, { ok: true, deviceId: this.opts.getDeviceId() });
      return;
    }
    if (req.method === 'POST' && req.url === '/message') {
      this.readBody(req, res, MAX_CHAT_BYTES, (raw) => {
        const msg = this.parseIncoming(raw);
        if (!msg) { reply(400, { ok: false }); return; }
        const db = this.opts.getDb();
        const info = db.prepare(
          'INSERT OR IGNORE INTO chat_messages(id, from_user_id, from_name, from_role, body, device_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        ).run(msg.id, msg.from_user_id, msg.from_name, msg.from_role, msg.body, msg.device_id, msg.created_at, msg.updated_at);
        if (info.changes > 0) {
          // Also queue the message for cloud sync, in case the sender has no internet.
          outbox(db, 'chat_messages', msg.id);
          this.opts.emit('chat:changed', { id: msg.id });
        }
        reply(200, { ok: true });
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/kot') {
      this.readBody(req, res, MAX_DISPENSE_BYTES, (raw) => {
        let row: KotRow | null = null;
        try { row = parseRemoteKot(JSON.parse(raw)); } catch { row = null; }
        if (!row) { reply(400, { ok: false }); return; }
        try {
          const changed = applyRemoteKot(this.opts.getDb(), row);
          if (changed) {
            this.opts.emit('kot:changed', { id: row.id, remote: true });
            this.opts.emit('data:changed', { entity: 'kot' });
          }
          reply(200, { ok: true });
        } catch {
          reply(400, { ok: false });
        }
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/inventory') {
      this.readBody(req, res, MAX_STOCK_BYTES, (raw) => {
        let row: InventoryItemRow | null = null;
        try { row = parseRemoteInventoryItem(JSON.parse(raw)); } catch { row = null; }
        if (!row) { reply(400, { ok: false }); return; }
        try {
          const changed = applyRemoteInventoryItem(this.opts.getDb(), row);
          if (changed) {
            // Also queue for cloud sync, so a device with internet shares it for the sender.
            outbox(this.opts.getDb(), 'inventory_items', row.id);
            this.opts.emit('inventory:changed', { id: row.id, remote: true });
            this.opts.emit('data:changed', { entity: 'inventory' });
          }
          reply(200, { ok: true });
        } catch {
          reply(400, { ok: false });
        }
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/stock-movement') {
      this.readBody(req, res, MAX_STOCK_BYTES, (raw) => {
        let row: StockMovementRow | null = null;
        try { row = parseRemoteMovement(JSON.parse(raw)); } catch { row = null; }
        if (!row) { reply(400, { ok: false }); return; }
        try {
          const changed = applyRemoteMovement(this.opts.getDb(), row);
          if (changed) {
            // Also queue for cloud sync, so a device with internet shares it for the sender.
            const db = this.opts.getDb();
            outbox(db, 'stock_movements', row.id);
            const item = db.prepare('SELECT id FROM inventory_items WHERE id = ?').get(row.item_id) as { id: string } | undefined;
            if (item) outbox(db, 'inventory_items', item.id);
            this.opts.emit('inventory:changed', { id: row.id, remote: true });
            this.opts.emit('data:changed', { entity: 'inventory' });
          }
          reply(200, { ok: true });
        } catch {
          reply(400, { ok: false });
        }
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/shift') {
      this.readBody(req, res, MAX_STOCK_BYTES, (raw) => {
        let row: StaffShiftRow | null = null;
        try { row = parseRemoteStaffShift(JSON.parse(raw)); } catch { row = null; }
        if (!row) { reply(400, { ok: false }); return; }
        try {
          const db = this.opts.getDb();
          if (applyRemoteStaffShift(db, row)) {
            outbox(db, 'staff_shifts', row.id);
            this.opts.emit('shifts:changed', { id: row.id, remote: true });
            this.opts.emit('data:changed', { entity: 'shifts' });
          }
          reply(200, { ok: true });
        } catch {
          reply(400, { ok: false });
        }
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/clock') {
      this.readBody(req, res, MAX_STOCK_BYTES, (raw) => {
        let row: ClockRecordRow | null = null;
        try { row = parseRemoteClockRecord(JSON.parse(raw)); } catch { row = null; }
        if (!row) { reply(400, { ok: false }); return; }
        try {
          const db = this.opts.getDb();
          if (applyRemoteClockRecord(db, row)) {
            outbox(db, 'clock_records', row.id);
            this.opts.emit('shifts:changed', { id: row.id, remote: true });
            this.opts.emit('data:changed', { entity: 'shifts' });
          }
          reply(200, { ok: true });
        } catch {
          reply(400, { ok: false });
        }
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/settings') {
      this.readBody(req, res, MAX_SETTINGS_BYTES, (raw) => {
        let row: RemoteSettingRow | null = null;
        try { row = parseRemoteSetting(JSON.parse(raw)); } catch { row = null; }
        if (!row) { reply(400, { ok: false }); return; }
        try {
          if (applyRemoteSetting(this.opts.getDb(), row)) {
            this.opts.emit('data:changed', { entity: 'settings' });
          }
          reply(200, { ok: true });
        } catch {
          reply(400, { ok: false });
        }
      });
      return;
    }
    if (req.method === 'GET' && req.url === '/update/manifest') {
      const manifest = this.opts.getUpdateManifest?.() ?? null;
      if (!manifest) { reply(404, { ok: false }); return; }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(manifest));
      return;
    }
    const updateFile = /^\/update\/file\/([A-Za-z0-9]+)\/([^/?#]+)$/.exec((req.url ?? '').split('?')[0]);
    if (updateFile && (req.method === 'GET' || req.method === 'HEAD')) {
      let version = '';
      try { version = decodeURIComponent(updateFile[2]); } catch { version = ''; }
      const file = version ? this.opts.getUpdateFile?.(updateFile[1], version) ?? null : null;
      if (!file) { reply(404, { ok: false }); return; }
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': file.size,
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="${file.filename.replace(/"/g, '')}"`,
      });
      if (req.method === 'HEAD') { res.end(); return; }
      const stream = createReadStream(file.path);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
      return;
    }
    if (req.method === 'GET' && req.url === '/mobile/ping') {
      const admin = this.mobileAdmin();
      reply(200, {
        ok: true,
        app: APP_ID,
        deviceId: this.opts.getDeviceId(),
        deviceName: this.opts.getDeviceName(),
        adminOnline: admin.online,
        adminDeviceName: admin.deviceName,
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/mobile/sync') {
      this.readBody(req, res, MAX_MOBILE_BYTES, (raw) => {
        let parsed: MobileSyncRequest | null = null;
        try { parsed = parseMobileSyncRequest(JSON.parse(raw)); } catch { parsed = null; }
        if (!parsed) { reply(400, { ok: false, error: 'Invalid sync request.' }); return; }
        try {
          const result = mobileSync(this.opts.getDb(), parsed, { deviceName: this.opts.getDeviceName(), admin: this.mobileAdmin() });
          this.afterMobileSync(result);
          if (result.loginResult?.ok && result.loginResult.user) {
            const now = Date.now();
            for (const [key, sess] of this.mobileSessions) if (sess.expires <= now) this.mobileSessions.delete(key);
            const token = `${genId()}${genId()}`.replace(/-/g, '');
            const u = result.loginResult.user;
            this.mobileSessions.set(token, {
              id: u.id, name: u.name, role: u.role as Role, username: u.username || '', expires: now + 12 * 3600_000,
            });
            result.loginResult = { ...result.loginResult, token };
          }
          reply(200, result);
        } catch (e) {
          reply(400, { ok: false, error: e instanceof Error ? e.message : 'Sync failed.' });
        }
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/mobile/rpc') {
      this.readBody(req, res, MAX_MOBILE_BYTES, async (raw) => {
        let body: { token?: string; method?: string; params?: unknown } | null = null;
        try { body = JSON.parse(raw) as { token?: string; method?: string; params?: unknown }; } catch { body = null; }
        if (!body || typeof body.token !== 'string' || typeof body.method !== 'string') {
          reply(400, { ok: false, error: 'Invalid request.' });
          return;
        }
        const sess = this.mobileSessions.get(body.token);
        if (!sess || sess.expires <= Date.now()) {
          if (sess) this.mobileSessions.delete(body.token);
          reply(401, { ok: false, error: 'The desktop session ended. Sign in again.' });
          return;
        }
        if (!this.opts.rpcAs) {
          reply(500, { ok: false, error: 'Desktop features are not ready yet.' });
          return;
        }
        try {
          const data = await this.opts.rpcAs(
            { id: sess.id, name: sess.name, role: sess.role, username: sess.username },
            body.method,
            body.params,
          );
          reply(200, { ok: true, data });
        } catch (e) {
          reply(200, { ok: false, error: e instanceof Error ? e.message : 'Action failed.' });
        }
      });
      return;
    }
    reply(404, { ok: false });
  }

  private readBody(req: IncomingMessage, res: ServerResponse, maxBytes: number, done: (raw: string) => void): void {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) { tooLarge = true; req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      done(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', () => { try { res.writeHead(400); res.end(); } catch { /* ignore */ } });
  }

  private parseIncoming(raw: string): ChatMessageRow | null {
    try {
      const v = JSON.parse(raw) as Partial<ChatMessageRow>;
      if (!v || typeof v.id !== 'string' || !v.id) return null;
      const body = String(v.body ?? '').trim().slice(0, MAX_BODY_CHARS);
      if (!body) return null;
      return {
        id: v.id.slice(0, 80),
        from_user_id: typeof v.from_user_id === 'string' ? v.from_user_id.slice(0, 80) : null,
        from_name: String(v.from_name ?? 'Staff').slice(0, 80),
        from_role: String(v.from_role ?? '').slice(0, 20),
        body,
        device_id: String(v.device_id ?? '').slice(0, 80),
        created_at: typeof v.created_at === 'string' && v.created_at ? v.created_at : new Date().toISOString(),
        updated_at: typeof v.updated_at === 'string' && v.updated_at ? v.updated_at : (typeof v.created_at === 'string' && v.created_at ? v.created_at : new Date().toISOString()),
      };
    } catch {
      return null;
    }
  }

  private postJson(peer: PeerRecord, path: string, body: unknown): void {
    try {
      const payload = Buffer.from(JSON.stringify(body), 'utf8');
      const req = httpRequest({
        host: peer.address,
        port: peer.port,
        path,
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': payload.length },
        timeout: 2500,
      }, (res) => { res.resume(); });
      req.on('timeout', () => req.destroy());
      req.on('error', () => { /* peer went away; discovery will clean it up */ });
      req.end(payload);
    } catch { /* ignore delivery errors */ }
  }

  // ---------------------------------------------------------------------------
  // UDP discovery
  // ---------------------------------------------------------------------------

  private startUdp(): void {
    try {
      const sock = createSocket({ type: 'udp4', reuseAddr: true });
      this.udp = sock;
      sock.on('error', () => { /* ignore network errors (Wi-Fi off, port busy) */ });
      sock.on('message', (buf, rinfo) => this.onHello(buf.toString('utf8'), rinfo.address, rinfo.port));
      sock.bind(DISCOVERY_PORT, () => {
        try { sock.setBroadcast(true); } catch { /* some adapters refuse broadcast */ }
        this.announce();
      });
      this.timer = setInterval(() => {
        this.prune();
        this.announce();
      }, HEARTBEAT_MS);
    } catch { /* discovery unavailable */ }
  }

  private localAddresses(): string[] {
    const list: string[] = [];
    try {
      for (const addrs of Object.values(networkInterfaces())) {
        for (const a of addrs ?? []) if (a.family === 'IPv4') list.push(a.address);
      }
    } catch { /* ignore */ }
    return list;
  }

  private broadcastAddresses(): string[] {
    const list = new Set<string>(['255.255.255.255']);
    try {
      for (const addrs of Object.values(networkInterfaces())) {
        for (const a of addrs ?? []) {
          if (a.family !== 'IPv4' || a.internal || !a.netmask) continue;
          const ip = a.address.split('.').map(Number);
          const mask = a.netmask.split('.').map(Number);
          if (ip.length !== 4 || mask.length !== 4) continue;
          const b = ip.map((part, i) => (part & mask[i]) | (~mask[i] & 255));
          list.add(b.join('.'));
        }
      }
    } catch { /* ignore */ }
    return [...list];
  }

  private hello(): HelloMessage {
    const session = this.opts.getSession();
    return {
      t: 'vrx-chat-hello',
      deviceId: this.opts.getDeviceId(),
      deviceName: this.opts.getDeviceName(),
      userName: session?.name ?? '',
      role: session?.role ?? '',
      port: this.httpPort,
    };
  }

  private announce(): void {
    const sock = this.udp;
    if (!sock || this.httpPort <= 0) return;
    const payload = Buffer.from(JSON.stringify(this.hello()), 'utf8');
    for (const address of this.broadcastAddresses()) {
      try { sock.send(payload, 0, payload.length, DISCOVERY_PORT, address, () => { /* ignore */ }); } catch { /* ignore */ }
    }
  }

  private onHello(raw: string, address: string, udpPort: number): void {
    const hello = parseHello(raw);
    if (!hello || hello.deviceId === this.opts.getDeviceId() || hello.port <= 0) return;
    const prev = this.peerMap.get(hello.deviceId);
    // Two app copies on the same computer talk over loopback, which is always reachable.
    const connectAddress = this.localAddresses().includes(address) ? '127.0.0.1' : address;
    const record: PeerRecord = {
      deviceId: hello.deviceId,
      deviceName: hello.deviceName,
      userName: hello.userName,
      role: hello.role,
      address: connectAddress,
      port: hello.port,
      lastSeen: Date.now(),
    };
    this.peerMap.set(hello.deviceId, record);
    // Reply directly so the other device finds us at once.
    if (this.udp && this.httpPort > 0) {
      const payload = Buffer.from(JSON.stringify(this.hello()), 'utf8');
      try { this.udp.send(payload, 0, payload.length, udpPort, address, () => { /* ignore */ }); } catch { /* ignore */ }
    }
    const changed = !prev || prev.userName !== record.userName || prev.role !== record.role || prev.deviceName !== record.deviceName;
    if (!prev) { this.catchUp(record); this.catchUpKot(record); this.catchUpInventory(record); this.catchUpShiftsAndClock(record); this.catchUpSettings(record); }
    if (changed) this.opts.emit('chat:changed', { peer: record.deviceId });
  }

  /** Send the recent chat history to a newly found peer. Duplicates are ignored by id. */
  private catchUp(peer: PeerRecord): void {
    try {
      const rows = this.opts.getDb()
        .prepare('SELECT * FROM chat_messages ORDER BY created_at DESC LIMIT 200')
        .all() as unknown as ChatMessageRow[];
      for (const row of rows.reverse()) this.postJson(peer, '/message', row);
    } catch { /* ignore */ }
  }

  /** Send open dispensing tickets and recent ones to a newly found peer. Older copies are ignored. */
  private catchUpKot(peer: PeerRecord): void {
    try {
      const cutoff = new Date(Date.now() - DISPENSE_CATCHUP_DAYS * 86_400_000).toISOString();
      const rows = this.opts.getDb()
        .prepare(
          "SELECT * FROM kot WHERE status IN ('pending','preparing','ready') OR updated_at >= ? ORDER BY updated_at DESC LIMIT 200",
        )
        .all(cutoff) as unknown as KotRow[];
      for (const row of rows.reverse()) this.postJson(peer, '/kot', row);
    } catch { /* ignore */ }
  }

  /** Send stock movements first, then the items. A new item takes the sender quantity as a
   * starting point; for an item the peer already has, only the movements change its quantity. */
  private catchUpInventory(peer: PeerRecord): void {
    try {
      const movements = this.opts.getDb()
        .prepare('SELECT * FROM stock_movements ORDER BY created_at DESC LIMIT 300')
        .all() as unknown as StockMovementRow[];
      for (const row of movements.reverse()) this.postJson(peer, '/stock-movement', row);
      const items = this.opts.getDb()
        .prepare('SELECT * FROM inventory_items ORDER BY updated_at DESC LIMIT 500')
        .all() as unknown as InventoryItemRow[];
      for (const row of items.reverse()) this.postJson(peer, '/inventory', row);
    } catch { /* ignore */ }
  }

  /** The admin dashboard on this network: an owner signed in here, or an owner on another desktop peer. */
  private mobileAdmin(): { online: boolean; deviceName: string | null } {
    const session = this.opts.getSession();
    if (session && OWNER_ROLES.includes(session.role)) {
      return { online: true, deviceName: this.opts.getDeviceName() || session.name || 'Admin dashboard' };
    }
    const admin = [...this.peerMap.values()].find((p) => OWNER_ROLES.includes(p.role));
    return admin
      ? { online: true, deviceName: admin.deviceName || admin.userName || 'Admin dashboard' }
      : { online: false, deviceName: null };
  }

  /** Share rows that a staff phone sent or received with the desktop peers, and refresh their screens. */
  private afterMobileSync(result: MobileSyncResult): void {
    const db = this.opts.getDb();
    try {
      for (const id of result.changed.kot) {
        const row = db.prepare('SELECT * FROM kot WHERE id = ?').get(id) as KotRow | undefined;
        if (row) this.publishKot(row);
      }
      for (const id of result.changed.inventory_items) {
        const row = db.prepare('SELECT * FROM inventory_items WHERE id = ?').get(id) as InventoryItemRow | undefined;
        if (row) this.publishInventoryItem(row);
      }
      for (const id of result.changed.stock_movements) {
        const row = db.prepare('SELECT * FROM stock_movements WHERE id = ?').get(id) as StockMovementRow | undefined;
        if (row) this.publishInventoryMovement(row);
      }
      for (const id of result.changed.clock_records) {
        const row = db.prepare('SELECT * FROM clock_records WHERE id = ?').get(id) as ClockRecordRow | undefined;
        if (row) this.publishClockRecord(row);
      }
    } catch { /* sharing is best effort; the data is saved */ }
    if (result.changed.kot.length > 0) {
      this.opts.emit('kot:changed', { remote: true });
      this.opts.emit('data:changed', { entity: 'kot' });
    }
    if (result.changed.inventory_items.length > 0 || result.changed.stock_movements.length > 0) {
      this.opts.emit('inventory:changed', { remote: true });
      this.opts.emit('data:changed', { entity: 'inventory' });
    }
    if (result.changed.clock_records.length > 0 || result.changed.staff_shifts.length > 0) {
      this.opts.emit('shifts:changed', { remote: true });
      this.opts.emit('data:changed', { entity: 'shifts' });
    }
  }

  /** Send staff shifts and clock records to a newly found desktop peer. */
  private catchUpShiftsAndClock(peer: PeerRecord): void {
    try {
      const db = this.opts.getDb();
      const shifts = db.prepare('SELECT * FROM staff_shifts ORDER BY updated_at DESC LIMIT 500').all() as unknown as StaffShiftRow[];
      for (const row of shifts.reverse()) this.postJson(peer, '/shift', row);
      const records = db.prepare('SELECT * FROM clock_records ORDER BY updated_at DESC LIMIT 500').all() as unknown as ClockRecordRow[];
      for (const row of records.reverse()) this.postJson(peer, '/clock', row);
    } catch { /* ignore */ }
  }

  /** Send the saved settings to a newly found desktop peer. */
  private catchUpSettings(peer: PeerRecord): void {
    try {
      const rows = this.opts.getDb().prepare('SELECT id, value, updated_at FROM settings').all() as unknown as RemoteSettingRow[];
      for (const row of rows) if (isSyncedSettingKey(row.id)) this.postJson(peer, '/settings', row);
    } catch { /* ignore */ }
  }

  private prune(): void {
    const now = Date.now();
    let removed = false;
    for (const [id, peer] of this.peerMap) {
      if (now - peer.lastSeen > PEER_TIMEOUT_MS) { this.peerMap.delete(id); removed = true; }
    }
    if (removed) this.opts.emit('chat:changed', { peer: 'offline' });
  }
}
