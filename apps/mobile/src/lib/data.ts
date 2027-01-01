/**
 * Data access for the staff app. SQLite is the source of truth; sync runs in the background.
 * On the first launch without a cloud connection, sample tickets and prescriptions are inserted so
 * the screens can be reviewed offline.
 */
import { getState, getDb, enqueue, nowIso, purgeDemoRows, setState } from './local-db';
import { cloudEnabled } from './supabase';
import { syncNow } from './sync';

export type StaffRole = 'storekeeper' | 'pharmacist' | 'manager' | 'admin' | 'cashier';
export type TicketStatus = 'pending' | 'preparing' | 'ready' | 'served' | 'cancelled';

export interface TicketItem {
  name: string;
  qty: number;
  size?: string;
  section: string;
}

export interface DispensingTicket {
  id: string;
  table_name: string | null;
  section: string;
  items: TicketItem[];
  status: TicketStatus;
  created_at: string;
}

export interface PrescriptionInfo {
  id: string;
  rx_no: string;
  patient_name: string;
  doctor_name: string;
  status: 'pending' | 'dispensing' | 'dispensed' | 'cancelled';
  note: string;
  diagnosis: string;
  priority: 'normal' | 'urgent';
  refills: number;
  dispensed_by: string;
  dispensed_at: string | null;
}

export interface StockItem {
  id: string;
  name: string;
  unit: string;
  qty: number;
  low_stock: number;
  area: string;
}

export interface StockMovement {
  id: string;
  item_id: string;
  item_name: string;
  type: string;
  qty: number;
  reason: string;
  area: string;
  used_by: string;
  created_at: string;
}

export interface InventoryView {
  items: StockItem[];
  movements: StockMovement[];
  lowStock: StockItem[];
  source: 'cloud' | 'demo';
}

/** Areas a mobile role can record usage for. */
export function staffAreas(role: string): string[] {
  if (role === 'pharmacist') return ['Dispensary', 'Cold Room', 'Controlled Drugs'];
  if (role === 'storekeeper' || role === 'cashier') return ['Retail Shelf', 'Dispensary'];
  return ['Dispensary', 'Retail Shelf', 'Cold Room', 'Store Room', 'Controlled Drugs'];
}

function stockState(it: StockItem): 'out' | 'low' | 'ok' {
  if (it.qty <= 0) return 'out';
  if (it.qty <= it.low_stock) return 'low';
  return 'ok';
}

export function stockBadge(it: StockItem): 'out' | 'low' | 'ok' {
  return stockState(it);
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const DEMO_STOCK: StockItem[] = [
  { id: 'demo-stock-paracetamol', name: 'Paracetamol 500mg', unit: 'pack', qty: 18, low_stock: 5, area: 'Retail Shelf' },
  { id: 'demo-stock-amoxicillin', name: 'Amoxicillin 500mg', unit: 'pack', qty: 2, low_stock: 5, area: 'Dispensary' },
  { id: 'demo-stock-vitc', name: 'Vitamin C 1000mg', unit: 'bottle', qty: 9, low_stock: 3, area: 'Retail Shelf' },
  { id: 'demo-stock-insulin', name: 'Insulin Glargine', unit: 'vial', qty: 6, low_stock: 4, area: 'Cold Room' },
  { id: 'demo-stock-ors', name: 'ORS Sachet', unit: 'sachet', qty: 24, low_stock: 12, area: 'Retail Shelf' },
  { id: 'demo-stock-mask', name: 'Face Mask 3-ply', unit: 'pack', qty: 0, low_stock: 4, area: 'Store Room' },
  { id: 'demo-stock-gloves', name: 'Nitrile Gloves', unit: 'box', qty: 3, low_stock: 6, area: 'Store Room' },
];

/** True when the app can receive real data (cloud or the desktop on Wi-Fi). Demo rows are only for a phone with no connection yet. */
async function isSynced(): Promise<boolean> {
  if (cloudEnabled) return true;
  return Boolean(await getState('lan_host'));
}

async function seedStockIfNeeded(): Promise<void> {
  if (await isSynced()) return;
  if (await getState('demo_stock_seeded')) return;
  const db = await getDb();
  const now = nowIso();
  for (const s of DEMO_STOCK) {
    await db.runAsync(
      'INSERT OR IGNORE INTO inventory_items(id, name, unit, qty, cost, low_stock, area, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)',
      s.id, s.name, s.unit, s.qty, s.low_stock, s.area, now, now,
    );
  }
  await setState('demo_stock_seeded', now);
}

const DEMO_TICKETS: DispensingTicket[] = [
  {
    id: 'demo-1', table_name: 'RX-2601-0001 · Ngozi Okafor', section: 'Main Dispensing', status: 'pending', created_at: new Date(Date.now() - 6 * 60000).toISOString(),
    items: [{ name: 'Amoxicillin 500mg', qty: 21, section: 'Main Dispensing' }, { name: 'Paracetamol 500mg', qty: 10, section: 'Main Dispensing' }],
  },
  {
    id: 'demo-2', table_name: 'RX-2601-0003 · Folake Adebayo', section: 'Main Dispensing', status: 'preparing', created_at: new Date(Date.now() - 14 * 60000).toISOString(),
    items: [{ name: 'Amlodipine 5mg', qty: 30, section: 'Main Dispensing' }],
  },
];

const RX_EXTRA = { diagnosis: '', priority: 'normal' as const, refills: 0, dispensed_by: '', dispensed_at: null as string | null };
const DEMO_PRESCRIPTIONS: PrescriptionInfo[] = [
  { id: 't1', rx_no: 'RX-2601-0001', patient_name: 'Ngozi Okafor', doctor_name: 'Dr. A. Adeyemi', status: 'pending', note: 'Amoxicillin 500mg x 21 capsules', ...RX_EXTRA },
  { id: 't2', rx_no: 'RX-2601-0002', patient_name: 'Musa Ibrahim', doctor_name: 'Dr. K. Bello', status: 'pending', note: 'Metformin 500mg x 60 tablets', ...RX_EXTRA, diagnosis: 'Type 2 Diabetes', refills: 2 },
  { id: 't3', rx_no: 'RX-2601-0003', patient_name: 'Folake Adebayo', doctor_name: 'Dr. A. Adeyemi', status: 'dispensing', note: 'Amlodipine 5mg x 30 tablets', ...RX_EXTRA },
  { id: 't4', rx_no: 'RX-2601-0004', patient_name: 'Emeka Nwosu', doctor_name: 'Dr. S. Ojo', status: 'dispensing', note: 'Artemether/Lumefantrine x 24 tablets', ...RX_EXTRA },
  { id: 't5', rx_no: 'RX-2601-0005', patient_name: 'Halima Yusuf', doctor_name: 'Dr. K. Bello', status: 'dispensed', note: 'Insulin Glargine 100IU/ml x 1 pen', ...RX_EXTRA },
  { id: 't6', rx_no: 'RX-2601-0006', patient_name: 'Tolu Akin', doctor_name: 'Dr. S. Ojo', status: 'dispensed', note: 'Salbutamol Inhaler 100mcg x 1', ...RX_EXTRA },
];

function parseItems(json: string): TicketItem[] {
  try { return JSON.parse(json) as TicketItem[]; } catch { return []; }
}

/** Remove sample rows as soon as the phone has a real connection (cloud or desktop on Wi-Fi). */
async function purgeDemoIfSynced(): Promise<void> {
  if (!(await isSynced())) return;
  const db = await getDb();
  await purgeDemoRows(db);
}

/** Seed sample rows once into SQLite when no cloud is configured (offline review mode). */
async function seedDemoIfNeeded(): Promise<void> {
  if (await isSynced()) {
    await purgeDemoIfSynced();
    return;
  }
  if (await getState('demo_seeded')) return;
  const db = await getDb();
  const now = nowIso();
  for (const t of DEMO_TICKETS) {
    await db.runAsync(
      'INSERT OR IGNORE INTO kot(id, sale_id, table_id, table_name, section, items_json, status, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)',
      t.id, `demo-sale-${t.id}`, t.table_name, t.section, JSON.stringify(t.items), t.status, t.created_at, now,
    );
  }
  for (const t of DEMO_PRESCRIPTIONS) {
    await db.runAsync(
      'INSERT OR IGNORE INTO prescriptions(id, rx_no, patient_name, doctor_name, status, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      t.id, t.rx_no, t.patient_name, t.doctor_name, t.status, t.note, now, now,
    );
  }
  await setState('demo_seeded', now);
}

export async function loadTickets(): Promise<{ tickets: DispensingTicket[]; source: 'cloud' | 'demo' }> {
  await seedDemoIfNeeded();
  const db = await getDb();
  const rows = await db.getAllAsync<{
    id: string; table_name: string | null; section: string; items_json: string; status: string; created_at: string | null;
  }>("SELECT id, table_name, section, items_json, status, created_at FROM kot WHERE status != 'cancelled' AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 100");
  return {
    source: (await isSynced()) ? 'cloud' : 'demo',
    tickets: rows.map((r) => ({
      id: r.id,
      table_name: r.table_name,
      section: r.section,
      items: parseItems(r.items_json),
      status: (r.status || 'pending') as TicketStatus,
      created_at: r.created_at ?? new Date().toISOString(),
    })),
  };
}

/** Update a ticket locally first, then queue it for the next sync. Works offline. */
export async function setTicketStatus(id: string, status: TicketStatus): Promise<void> {
  if (id.startsWith('demo-')) return;
  const db = await getDb();
  const now = nowIso();
  await db.runAsync(
    `UPDATE kot SET status = ?, updated_at = ?,
       ready_at = CASE WHEN ? = 'ready' THEN COALESCE(ready_at, ?) ELSE ready_at END,
       served_at = CASE WHEN ? = 'served' THEN ? ELSE served_at END
     WHERE id = ?`,
    status, now, status, now, status, now, id,
  );
  await enqueue('kot', id);
  if (cloudEnabled) void syncNow();
}

export async function loadPrescriptions(): Promise<{ prescriptions: PrescriptionInfo[]; source: 'cloud' | 'demo' }> {
  await seedDemoIfNeeded();
  await purgeDemoIfSynced();
  const db = await getDb();
  const rows = await db.getAllAsync<{
    id: string; rx_no: string; patient_name: string; doctor_name: string; status: string; note: string;
    diagnosis: string | null; priority: string | null; refills: number | null; dispensed_by: string | null; dispensed_at: string | null;
  }>(
    'SELECT id, rx_no, patient_name, doctor_name, status, note, diagnosis, priority, refills, dispensed_by, dispensed_at FROM prescriptions WHERE deleted_at IS NULL ORDER BY created_at DESC',
  );
  return {
    source: (await isSynced()) ? 'cloud' : 'demo',
    prescriptions: rows.map((r) => ({
      id: r.id, rx_no: r.rx_no || '—', patient_name: r.patient_name || '—', doctor_name: r.doctor_name || '',
      status: (r.status || 'pending') as PrescriptionInfo['status'], note: r.note || '',
      diagnosis: r.diagnosis || '', priority: r.priority === 'urgent' ? 'urgent' : 'normal', refills: Number(r.refills) || 0,
      dispensed_by: r.dispensed_by || '', dispensed_at: r.dispensed_at || null,
    })),
  };
}

/** Stock items, low-stock alerts and recent usage history from local SQLite. */
export async function loadInventory(): Promise<InventoryView> {
  await seedStockIfNeeded();
  const db = await getDb();
  const items = (await db.getAllAsync<StockItem>(
    'SELECT id, name, unit, qty, low_stock, area FROM inventory_items WHERE deleted_at IS NULL ORDER BY area, name',
  )).map((i) => ({ ...i, qty: round2(Number(i.qty)), low_stock: Number(i.low_stock), area: i.area || 'Dispensary' }));
  const movements = (await db.getAllAsync<{
    id: string; item_id: string; item_name: string; type: string; qty: number; reason: string; area: string; used_by: string; created_at: string;
  }>(
    `SELECT m.id, m.item_id, COALESCE(i.name, 'Deleted item') AS item_name, m.type, m.qty, m.reason, m.area, m.used_by, m.created_at
     FROM stock_movements m LEFT JOIN inventory_items i ON i.id = m.item_id
     WHERE m.deleted_at IS NULL ORDER BY m.created_at DESC LIMIT 80`,
  )).map((m) => ({ ...m, qty: Number(m.qty), reason: m.reason || '', area: m.area || '', used_by: m.used_by || '' }));
  return {
    items,
    movements,
    lowStock: items.filter((i) => stockState(i) !== 'ok'),
    source: (await isSynced()) ? 'cloud' : 'demo',
  };
}

/** Record an item used by staff. Saves the staff name, area and quantity, then queues sync. */
export async function recordStockUsage(input: {
  itemId: string; qty: number; area: string; reason: string; staffId: string; staffName: string;
}): Promise<{ item: StockItem; low: boolean }> {
  if (!input.itemId) throw new Error('Choose the item that was used.');
  if (!Number.isFinite(input.qty) || input.qty <= 0) throw new Error('Enter a quantity greater than zero.');
  const db = await getDb();
  const row = await db.getFirstAsync<StockItem>(
    'SELECT id, name, unit, qty, low_stock, area FROM inventory_items WHERE id = ? AND deleted_at IS NULL', input.itemId,
  );
  if (!row) throw new Error('This stock item was not found. Refresh the list.');
  const current = round2(Number(row.qty));
  const qty = round2(input.qty);
  if (qty > current + 0.0001) throw new Error(`Only ${current} ${row.unit} of ${row.name} is in stock.`);
  const now = nowIso();
  const nextQty = round2(current - qty);
  const area = input.area || row.area || 'Dispensary';
  const reason = input.reason.trim() || `Used in ${area}`;
  const staffName = input.staffName.trim() || 'Staff';
  const movementId = newId('sm');
  await db.withTransactionAsync(async () => {
    await db.runAsync('UPDATE inventory_items SET qty = ?, updated_at = ? WHERE id = ?', nextQty, now, row.id);
    await db.runAsync(
      'INSERT INTO stock_movements(id, item_id, type, qty, reason, ref, user_id, area, used_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)',
      movementId, row.id, 'out', -qty, reason, input.staffId, area, staffName, now, now,
    );
    await enqueue('inventory_items', row.id);
    await enqueue('stock_movements', movementId);
  });
  if (cloudEnabled) void syncNow();
  const item: StockItem = { ...row, qty: nextQty, low_stock: Number(row.low_stock), area: row.area || 'Dispensary' };
  return { item, low: stockState(item) !== 'ok' };
}

export interface StaffProfile {
  id: string;
  name: string;
  role: string;
  username: string;
}

export interface StaffShift {
  id: string;
  user_id: string;
  shift_date: string;
  start_time: string;
  end_time: string;
  position: string;
  note: string;
  status: string;
}

export interface ClockRecord {
  id: string;
  user_id: string;
  shift_id: string | null;
  clock_in_at: string;
  clock_out_at: string | null;
  clock_in_note: string;
  clock_out_note: string;
}

export interface MyAttendanceView {
  today: string;
  todayShifts: StaffShift[];
  upcoming: StaffShift[];
  current: ClockRecord | null;
  todayRecords: ClockRecord[];
}

export interface AttendanceHistoryRow extends ClockRecord {
  /** Worked minutes, or null while still clocked in. */
  minutes: number | null;
}

/** Every clock in / clock out record saved for this staff member, newest first. */
export async function loadAttendanceHistory(userId: string): Promise<AttendanceHistoryRow[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<ClockRecord>(
    'SELECT * FROM clock_records WHERE user_id = ? AND deleted_at IS NULL ORDER BY clock_in_at DESC LIMIT 500',
    userId,
  );
  return rows.map((r) => {
    const inMs = Date.parse(r.clock_in_at);
    const outMs = r.clock_out_at ? Date.parse(r.clock_out_at) : NaN;
    const minutes = Number.isFinite(inMs) && Number.isFinite(outMs) ? Math.max(0, Math.round((outMs - inMs) / 60000)) : null;
    return { ...r, minutes };
  });
}

/** Active non-dev staff saved on this phone from the desktop (Wi-Fi) or cloud. */
export async function loadProfiles(): Promise<StaffProfile[]> {
  const db = await getDb();
  return db.getAllAsync<StaffProfile>(
    "SELECT id, name, role, username FROM users WHERE deleted_at IS NULL AND active = 1 AND role != 'dev' ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'manager' THEN 1 WHEN 'cashier' THEN 2 WHEN 'storekeeper' THEN 3 ELSE 4 END, name",
  );
}

function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Own assigned shifts (received from the desktop) and today's clock records. */
export async function loadMyAttendance(userId: string): Promise<MyAttendanceView> {
  const db = await getDb();
  const now = new Date();
  const today = localDateKey(now);
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).toISOString();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).toISOString();
  const todayShifts = await db.getAllAsync<StaffShift>(
    "SELECT * FROM staff_shifts WHERE user_id = ? AND shift_date = ? AND status = 'scheduled' AND deleted_at IS NULL ORDER BY start_time",
    userId, today,
  );
  const upcoming = await db.getAllAsync<StaffShift>(
    "SELECT * FROM staff_shifts WHERE user_id = ? AND shift_date >= ? AND status = 'scheduled' AND deleted_at IS NULL ORDER BY shift_date, start_time LIMIT 200",
    userId, today,
  );
  const current = (await db.getFirstAsync<ClockRecord>(
    'SELECT * FROM clock_records WHERE user_id = ? AND clock_out_at IS NULL AND deleted_at IS NULL ORDER BY clock_in_at DESC LIMIT 1',
    userId,
  )) ?? null;
  const todayRecords = await db.getAllAsync<ClockRecord>(
    'SELECT * FROM clock_records WHERE user_id = ? AND deleted_at IS NULL AND clock_in_at BETWEEN ? AND ? ORDER BY clock_in_at DESC',
    userId, start, end,
  );
  if (current && !todayRecords.some((r) => r.id === current.id)) todayRecords.unshift(current);
  return { today, todayShifts, upcoming, current, todayRecords };
}

/** Cached license expiry (ISO string) from the last cloud sync, or null when none is cached. */
export async function getLicenseExpiry(): Promise<string | null> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ expires_at: string | null }>(
    'SELECT expires_at FROM licenses WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1',
  );
  return row?.expires_at ?? null;
}
