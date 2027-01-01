/**
 * RPC server: every renderer action goes through `RpcServer.call(method, params)`.
 * Gates: authenticated session -> license not expired -> role permission -> handler.
 * Handlers own all money math and write inside SQLite transactions.
 */
import {
  ASSIGNABLE_ROLES,
  areasForRole,
  can,
  computeSale,
  isSyncedSettingKey,
  endOfDayIso,
  formatNaira,
  genId,
  localDateKey,
  normalizeArea,
  nowIso,
  parseShiftPresets,
  roleUsesArea,
  round2,
  startOfDayIso,
  type Permission,
  type PricedLine,
  type Role,
  type Settings,
  type CartLineInput,
} from '@vitarx/core';
import type { LicenseManager } from './license';
import type { SyncWorker } from './sync';
import {
  audit,
  getSettings,
  hashPin,
  outbox,
  openDb,
  saveSettings,
  verifyPin,
  type Db,
} from './db';
import type {
  AdminNetworkStatus, BackupInfo, Bootstrap, BusinessAttendance, CashbackLedgerRow, CategoryRow, ChatListResult, ChatMessageRow, ChatPeer, CheckoutPayload, CheckoutResult, ClockRecordRow, ClockRecordWithMeta, PatientDetail,
  PatientInput, PatientRow, DashboardSummary, DeviceRow, ExpenseInput, ExpenseRow, HeldOrderInput, HeldOrderRow, MyAttendance, ShiftAssignResult, ShiftBoard, ShiftPreset, StaffShiftRow, StaffShiftWithMeta,
  InventoryItemInput, InventoryItemRow, KotItem, KotRow, LoginProfile, ProductInput, ProductRow, ProductSize, ProductStock,
  RecipeRow, ReportKind, ReportResult, SaleDetail, SaleItemRow, SalePaymentRow, SaleRow, SaleWithMeta, SessionUser,
  Settings as SettingsType, ShiftCloseResult, ShiftRow, StaffInput, StaffRow, StockMovementRow, PrescriptionRow, TopPatient,
} from '../shared/types';
import type { UpdateStatus } from '@vitarx/core';
import type { RpcMethod, RpcParams, RpcResult } from '../shared/rpc';
import { buildTransferBundle, importTransferBundle, parseTransferBundle } from './transfer';

export interface RpcContext {
  db: Db;
  dbPath: string;
  backupDir: string;
  appVersion: string;
  platform: string;
  getLicense: () => LicenseManager;
  sync: () => SyncWorker;
  /** Team chat, dispensing tickets and stock over the local Wi-Fi network. */
  lanChat: () => {
    peers: () => ChatPeer[];
    publish: (row: ChatMessageRow) => void;
    publishKot: (row: KotRow) => void;
    publishInventoryItem: (row: InventoryItemRow) => void;
    publishInventoryMovement: (row: StockMovementRow) => void;
    publishShift: (row: StaffShiftRow) => void;
    publishClockRecord: (row: ClockRecordRow) => void;
    publishSettings: (rows: Array<{ id: string; value: string; updated_at: string }>) => void;
    info: () => { port: number; addresses: string[] };
  };
  /** App updates for this device. Works before sign in and when the license expired. */
  updates?: () => {
    status: () => UpdateStatus;
    check: () => Promise<UpdateStatus>;
    download: () => Promise<UpdateStatus>;
    install: () => Promise<{ ok: boolean; message: string }>;
  };
  emit: (name: string, payload: unknown) => void;
  pickSavePath: (defaultName: string) => Promise<string | null>;
  pickOpenPath: () => Promise<string | null>;
  /** Choose where to save a portable .json data file. */
  pickSaveJsonPath: (defaultName: string) => Promise<string | null>;
  /** Choose a portable .json data file to import. */
  pickOpenJsonPath: () => Promise<string | null>;
  replaceDb: (db: Db) => void;
}

const PUBLIC_METHODS = new Set<RpcMethod>([
  'app.bootstrap', 'auth.profiles', 'auth.login', 'auth.devLogin', 'auth.session', 'auth.logout', 'license.status', 'license.activate', 'license.plans', 'lan.info',
  'update.status', 'update.check', 'update.download', 'update.install',
]);
const LOCKED_ALLOWED = new Set<RpcMethod>([
  'app.bootstrap', 'auth.profiles', 'auth.login', 'auth.devLogin', 'auth.session', 'auth.logout', 'license.status', 'license.activate',
  'license.plans', 'license.startPayment', 'license.verifyPayment', 'lan.info',
  'update.status', 'update.check', 'update.download', 'update.install',
]);

const PERMISSIONS: Partial<Record<RpcMethod, Permission>> = {
  'catalog.getRecipe': 'catalog.view',
  'catalog.saveCategory': 'catalog.manage',
  'catalog.deleteCategory': 'catalog.manage',
  'catalog.saveProduct': 'catalog.manage',
  'catalog.deleteProduct': 'catalog.manage',
  'catalog.setRecipe': 'catalog.manage',
  'patients.list': 'patients.view',
  'patients.get': 'patients.view',
  'patients.top': 'reports.view',
  'patients.delete': 'patients.delete',
  'patients.adjustCashback': 'cashback.adjust',
  'prescriptions.save': 'prescriptions.manage',
  'prescriptions.delete': 'prescriptions.manage',
  'prescriptions.setStatus': 'prescriptions.manage',
  'prescriptions.transfer': 'prescriptions.manage',
  'sales.checkout': 'pos.sell',
  'sales.quote': 'pos.sell',
  'sales.voidSale': 'pos.void',
  'sales.refund': 'pos.refund',
  'held.list': 'pos.sell',
  'held.save': 'pos.sell',
  'held.delete': 'pos.sell',
  'kot.list': 'dispensing.view',
  'kot.setStatus': 'dispensing.manage',
  'kot.cancel': 'dispensing.manage',
  'chat.list': 'chat.use',
  'chat.send': 'chat.use',
  'inventory.list': 'inventory.view',
  'inventory.availability': 'inventory.view',
  'inventory.saveItem': 'inventory.manage',
  'inventory.deleteItem': 'inventory.manage',
  'inventory.adjust': 'inventory.manage',
  'inventory.use': 'inventory.use',
  'expenses.list': 'expenses.manage',
  'expenses.save': 'expenses.manage',
  'expenses.delete': 'expenses.manage',
  'reports.run': 'reports.view',
  'staff.list': 'devices.view',
  'staff.save': 'staff.manage',
  'staff.delete': 'staff.manage',
  'staff.setPin': 'staff.manage',
  'shifts.current': 'shift.manage',
  'shifts.open': 'shift.manage',
  'shifts.close': 'shift.manage',
  'shifts.board': 'shifts.view',
  'shifts.save': 'shifts.assign',
  'shifts.assignMany': 'shifts.assign',
  'shifts.savePresets': 'shifts.assign',
  'shifts.cancel': 'shifts.assign',
  'attendance.clockIn': 'shifts.clock',
  'attendance.clockOut': 'shifts.clock',
  'sync.now': 'sync.manage',
  'sync.test': 'sync.manage',
  'audit.list': 'settings.manage',
  'backup.create': 'backup.manage',
  'backup.export': 'backup.manage',
  'backup.restorePick': 'backup.manage',
  'backup.restorePath': 'backup.manage',
  'backup.list': 'backup.manage',
  'transfer.export': 'backup.manage',
  'transfer.importPick': 'backup.manage',
  'license.startPayment': 'license.manage',
  'license.verifyPayment': 'license.manage',
  'settings.save': 'settings.manage',
};

function parseSizes(json: string): ProductSize[] {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x) => x && typeof x.name === 'string' && typeof x.price === 'number') : [];
  } catch {
    return [];
  }
}

function sectionFor(categoryName: string): string {
  if (/controlled|narcotic/i.test(categoryName)) return 'Controlled Drugs';
  if (/cold|insulin|vaccine/i.test(categoryName)) return 'Cold Chain';
  return 'Main Dispensing';
}

function dayRange(from?: string, to?: string): [string, string] {
  const f = from ? new Date(`${from}T00:00:00`) : new Date(1970, 0, 1);
  const t = to ? new Date(`${to}T23:59:59.999`) : new Date(2999, 11, 31, 23, 59, 59, 999);
  return [f.toISOString(), t.toISOString()];
}

function todayKey(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return localDateKey(d);
}

export class RpcServer {
  session: SessionUser | null = null;
  /** Stock rows changed by the running action. They are shared on the LAN after it succeeds. */
  private lanQueue = { items: new Set<string>(), movements: new Set<string>() };

  constructor(private ctx: RpcContext) {}

  private get db(): Db {
    return this.ctx.db;
  }

  private one<T>(sql: string, ...params: unknown[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  private rows<T>(sql: string, ...params: unknown[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  private run(sql: string, ...params: unknown[]): void {
    this.db.prepare(sql).run(...params);
  }

  private settings(): Settings {
    return getSettings(this.db);
  }

  /** Settings shown to the renderer. Cloud connection values come from the .env file, never from settings. */
  private visibleSettings(): SettingsType {
    const s = this.settings();
    return { ...s, sync_url: '', sync_anon_key: '', sync_enabled: false, tenant_id: '', manager_pin: '' };
  }

  private actor(): { id: string | null; name: string; role?: Role } {
    return this.session
      ? { id: this.session.id, name: this.session.name, role: this.session.role }
      : { id: null, name: 'system' };
  }

  private findManager(pin: string): { id: string; name: string } | null {
    if (!pin) return null;
    const users = this.rows<{ id: string; name: string; pin_hash: string }>(
      "SELECT id, name, pin_hash FROM users WHERE role IN ('dev','admin','manager') AND active = 1 AND deleted_at IS NULL",
    );
    for (const u of users) if (verifyPin(pin, u.pin_hash)) return { id: u.id, name: u.name };
    return null;
  }

  /** Check the dedicated manager PIN set in settings; falls back to any admin/manager/dev staff PIN. */
  private checkManagerPin(pin: string): boolean {
    if (!pin) return false;
    const stored = String(this.settings().manager_pin ?? '');
    if (stored) return verifyPin(pin, stored);
    return this.findManager(pin) !== null;
  }

  // -------------------------------------------------------------------------
  // Gate + dispatch
  // -------------------------------------------------------------------------

  async call<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>> {
    const handler = (this.handlers as Record<string, (p: unknown) => unknown>)[method];
    if (!handler) throw new Error(`Unknown action: ${String(method)}`);

    if (!PUBLIC_METHODS.has(method) && !this.session) throw new Error('Please sign in first.');
    const license = this.ctx.getLicense().status();
    // The developer account overrides every lock, including an expired license.
    if (license.state === 'expired' && this.session?.role !== 'dev' && !LOCKED_ALLOWED.has(method)) {
      throw new Error('Your subscription has expired. Enter a renewal code in License to unlock all devices.');
    }
    const perm = PERMISSIONS[method];
    // Any signed-in staff member may change only the app theme from the sidebar.
    const themeOnly = method === 'settings.save' && params !== null && typeof params === 'object'
      && Object.keys(params as Record<string, unknown>).length > 0
      && Object.keys(params as Record<string, unknown>).every((k) => k === 'theme');
    if (perm && this.session && !can(this.session.role, perm) && !themeOnly) {
      throw new Error('Your role does not allow this action.');
    }
    if (method === 'license.activate' && license.state !== 'expired' && this.session && !can(this.session.role, 'license.manage')) {
      throw new Error('Only the administrator or a manager can manage the license.');
    }
    const result = await handler.call(this, params);
    try {
      this.flushLanInventory();
    } finally {
      this.lanQueue.items.clear();
      this.lanQueue.movements.clear();
    }
    return result as RpcResult<M>;
  }

  // -------------------------------------------------------------------------
  // Handlers
  // -------------------------------------------------------------------------

  private handlers: Record<string, (p: never) => unknown> = {
    'app.bootstrap': (): Bootstrap => ({
      settings: this.visibleSettings(),
      license: this.ctx.getLicense().status(),
      app: { version: this.ctx.appVersion, platform: this.ctx.platform, userData: this.ctx.dbPath, dbPath: this.ctx.dbPath },
    }),

    'auth.profiles': (): LoginProfile[] =>
      this.rows<LoginProfile>('SELECT id, name, role FROM users WHERE active = 1 AND deleted_at IS NULL AND role != \'dev\' ORDER BY CASE role WHEN \'admin\' THEN 0 WHEN \'manager\' THEN 1 WHEN \'cashier\' THEN 2 WHEN \'storekeeper\' THEN 3 ELSE 4 END, name'),

    'auth.devLogin': (p: { password: string }): SessionUser => {
      const expected = process.env.VRX_DEV_PASSWORD || '';
      if (!expected) throw new Error('Developer access is not set up. Add VRX_DEV_PASSWORD to the .env file.');
      const given = String(p?.password ?? '');
      if (!given || given.length !== expected.length) throw new Error('Incorrect developer password.');
      { let diff = 0; for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i); if (diff !== 0) throw new Error('Incorrect developer password.'); }
      const now = nowIso();
      let dev = this.one<SessionUser>('SELECT id, name, role, username FROM users WHERE role = \'dev\' LIMIT 1');
      if (!dev) {
        const id = genId();
        this.run(
          'INSERT INTO users(id, name, role, username, pin_hash, active, phone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)',
          id, 'Developer', 'dev', 'developer', '!dev', '', now, now,
        );
        dev = { id, name: 'Developer', role: 'dev', username: 'developer' };
      }
      this.session = dev;
      this.run('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?', now, now, dev.id);
      audit(this.db, this.actor(), 'auth.devLogin', 'users', dev.id);
      this.ctx.emit('data:changed', { entity: 'session' });
      return dev;
    },

    'auth.login': (p: { userId: string; pin: string }): SessionUser => {
      const u = this.one<SessionUser & { pin_hash: string }>(
        'SELECT id, name, role, username, pin_hash FROM users WHERE id = ? AND active = 1 AND deleted_at IS NULL',
        p.userId,
      );
      if (!u || !verifyPin(p.pin, u.pin_hash)) throw new Error('Incorrect PIN. Please try again.');
      this.session = { id: u.id, name: u.name, role: u.role, username: u.username };
      const now = nowIso();
      this.run('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?', now, now, u.id);
      audit(this.db, this.actor(), 'auth.login', 'users', u.id, `role ${u.role}`);
      return this.session;
    },

    'auth.session': (): SessionUser | null => this.session,

    'auth.logout': (): null => {
      if (this.session) audit(this.db, this.actor(), 'auth.logout', 'users', this.session.id);
      this.session = null;
      return null;
    },

    'auth.authorize': (p: { pin: string }): { userId: string; name: string } | null => {
      const m = this.findManager(p.pin);
      return m ? { userId: m.id, name: m.name } : null;
    },

    'auth.changePin': (p: { currentPin: string; newPin: string }): true => {
      const user = this.session!;
      if (!/^\d{4,6}$/.test(p.newPin)) throw new Error('PIN must be 4 to 6 digits.');
      const row = this.one<{ pin_hash: string }>('SELECT pin_hash FROM users WHERE id = ?', user.id);
      if (!row || !verifyPin(p.currentPin, row.pin_hash)) throw new Error('Current PIN is incorrect.');
      this.run('UPDATE users SET pin_hash = ?, updated_at = ? WHERE id = ?', hashPin(p.newPin), nowIso(), user.id);
      this.queue('users', user.id);
      audit(this.db, this.actor(), 'auth.changePin', 'users', user.id);
      return true;
    },

    // ---- Dashboard ---------------------------------------------------------

    'dashboard.summary': (): DashboardSummary => {
      const role = this.session!.role;
      if (role === 'cashier') return this.cashierDashboard();
      if (role !== 'admin' && role !== 'manager' && role !== 'dev') return this.staffDashboard();
      const [from, to] = dayRange(todayKey(), todayKey());
      const t = this.one<{ total: number | null; orders: number; cb: number | null }>(
        "SELECT SUM(total) AS total, COUNT(*) AS orders, SUM(cashback_earned) AS cb FROM sales WHERE status = 'completed' AND created_at BETWEEN ? AND ? AND (user_id IS NULL OR user_id NOT IN (SELECT id FROM users WHERE role = 'dev'))",
        from, to,
      );
      const week: Array<{ date: string; total: number }> = [];
      for (let i = 6; i >= 0; i--) {
        const key = todayKey(-i);
        const [f, e] = dayRange(key, key);
                const row = this.one<{ total: number | null }>(
        "SELECT SUM(total) AS total FROM sales WHERE status = 'completed' AND created_at BETWEEN ? AND ? AND (user_id IS NULL OR user_id NOT IN (SELECT id FROM users WHERE role = 'dev'))", f, e,
      );
        week.push({ date: key, total: round2(row?.total ?? 0) });
      }
      const counts = {
        staff: this.one<{ c: number }>("SELECT COUNT(*) AS c FROM users WHERE deleted_at IS NULL AND active = 1 AND role != 'dev'")!.c,
        devices: this.one<{ c: number }>('SELECT COUNT(*) AS c FROM devices WHERE deleted_at IS NULL')!.c,
        patients: this.one<{ c: number }>('SELECT COUNT(*) AS c FROM patients WHERE deleted_at IS NULL')!.c,
        continuousPatients: this.one<{ c: number }>("SELECT COUNT(*) AS c FROM patients WHERE deleted_at IS NULL AND care_type = 'continuous'")!.c,
        lowStock: this.one<{ c: number }>('SELECT COUNT(*) AS c FROM inventory_items WHERE deleted_at IS NULL AND qty <= low_stock')!.c,
        products: this.one<{ c: number }>('SELECT COUNT(*) AS c FROM products WHERE deleted_at IS NULL')!.c,
      };
      const recentSales = this.salesList({ excludeDev: true });
      const lowStockItems = this.rows<InventoryItemRow>(
        'SELECT * FROM inventory_items WHERE deleted_at IS NULL AND qty <= low_stock ORDER BY qty LIMIT 6',
      );
      return {
        kind: 'business',
        today: {
          total: round2(t?.total ?? 0),
          orders: t?.orders ?? 0,
          cashbackIssued: 0,
          avgTicket: t && t.orders > 0 ? round2((t.total ?? 0) / t.orders) : 0,
        },
        week,
        counts,
        prescriptions: this.tableCounts(),
        kot: this.kotCounts(),
        recentSales: recentSales.slice(0, 6),
        lowStockItems,
        topPatients: this.topPatients(),
        myAttendance: this.myAttendance(),
        attendance: this.businessAttendance(),
      };
    },

    // ---- Catalog -----------------------------------------------------------

    'catalog.list': () => {
      // Cost price is sensitive: hide it from roles that cannot see reports (for example cashiers).
      const showCost = this.session ? can(this.session.role, 'reports.view') : false;
      const products = this.rows<ProductRow>('SELECT * FROM products WHERE deleted_at IS NULL ORDER BY name')
        .map((p) => (showCost ? p : { ...p, cost: 0 }));
      return {
        categories: this.rows<CategoryRow>('SELECT * FROM categories WHERE deleted_at IS NULL ORDER BY sort, name'),
        products,
      };
    },

    'catalog.saveCategory': (p: { id?: string; name: string; color: string; sort: number }): CategoryRow => {
      const name = p.name.trim();
      if (!name) throw new Error('Category name is required.');
      const now = nowIso();
      const id = p.id ?? genId();
      if (p.id) {
        this.run('UPDATE categories SET name = ?, color = ?, sort = ?, updated_at = ? WHERE id = ?', name, p.color || '#0f9d76', p.sort ?? 0, now, id);
      } else {
        this.run('INSERT INTO categories(id, name, color, sort, updated_at) VALUES (?, ?, ?, ?, ?)', id, name, p.color || '#0f9d76', p.sort ?? 0, now);
      }
      this.queue('categories', id);
      return this.one<CategoryRow>('SELECT * FROM categories WHERE id = ?', id)!;
    },

    'catalog.deleteCategory': (p: { id: string }): true => {
      const used = this.one<{ c: number }>('SELECT COUNT(*) AS c FROM products WHERE category_id = ? AND deleted_at IS NULL', p.id)!.c;
      if (used > 0) throw new Error('This category still has products. Move or delete them first.');
      this.run('UPDATE categories SET deleted_at = ?, updated_at = ? WHERE id = ?', nowIso(), nowIso(), p.id);
      this.queue('categories', p.id);
      return true;
    },

    'catalog.saveProduct': (p: ProductInput): ProductRow => {
      const name = p.name.trim();
      if (!name) throw new Error('Product name is required.');
      if (!Number.isFinite(p.price) || p.price < 0) throw new Error('Selling price must be zero or more.');
      const now = nowIso();
      const id = p.id ?? genId();
      const sizes = (p.sizes ?? []).filter((s) => s.name.trim() && Number.isFinite(s.price) && s.price >= 0);
      this.db.transaction(() => {
        const generic = (p.genericName ?? '').trim();
        const strength = (p.strength ?? '').trim();
        const form = (p.form ?? 'Tablet').trim() || 'Tablet';
        const rxRequired = p.rxRequired ? 1 : 0;
        if (p.id) {
          this.run(
            `UPDATE products SET category_id=?, name=?, sku=?, generic_name=?, strength=?, form=?, rx_required=?, price=?, cost=?, sizes_json=?, image=?, available=?, is_special=?, special_price=?, stock_item_id=?, updated_at=? WHERE id=?`,
            p.categoryId, name, p.sku.trim(), generic, strength, form, rxRequired, round2(p.price), round2(p.cost || 0), JSON.stringify(sizes), p.image || '',
            p.available ? 1 : 0, p.isSpecial ? 1 : 0, p.isSpecial && p.specialPrice != null ? round2(p.specialPrice) : null,
            p.stockItemId || null, now, id,
          );
        } else {
          this.run(
            `INSERT INTO products(id, category_id, name, sku, generic_name, strength, form, rx_required, price, cost, sizes_json, image, available, is_special, special_price, stock_item_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            id, p.categoryId, name, p.sku.trim(), generic, strength, form, rxRequired, round2(p.price), round2(p.cost || 0), JSON.stringify(sizes), p.image || '',
            p.available ? 1 : 0, p.isSpecial ? 1 : 0, p.isSpecial && p.specialPrice != null ? round2(p.specialPrice) : null,
            p.stockItemId || null, now, now,
          );
        }
        this.queue('products', id);
        if (p.recipe) this.saveRecipe(id, p.recipe);
      })();
      audit(this.db, this.actor(), 'catalog.saveProduct', 'products', id, name);
      return this.one<ProductRow>('SELECT * FROM products WHERE id = ?', id)!;
    },

    'catalog.deleteProduct': (p: { id: string }): true => {
      this.db.transaction(() => {
        const now = nowIso();
        this.run('UPDATE products SET deleted_at = ?, updated_at = ? WHERE id = ?', now, now, p.id);
        this.queue('products', p.id);
        this.saveRecipe(p.id, []);
      })();
      return true;
    },

    'catalog.getRecipe': (p: { productId: string }): RecipeRow[] =>
      this.rows<RecipeRow>('SELECT * FROM recipes WHERE product_id = ? AND deleted_at IS NULL', p.productId),

    'catalog.setRecipe': (p: { productId: string; items: Array<{ itemId: string; qty: number }> }): true => {
      this.db.transaction(() => this.saveRecipe(p.productId, p.items))();
      return true;
    },

    // ---- Patients + cashback ---------------------------------------------

    'patients.list': (p: { query?: string }): PatientRow[] => {
      const q = (p?.query ?? '').trim();
      if (!q) return this.rows<PatientRow>('SELECT * FROM patients WHERE deleted_at IS NULL ORDER BY name LIMIT 500');
      const like = `%${q}%`;
      return this.rows<PatientRow>(
        'SELECT * FROM patients WHERE deleted_at IS NULL AND (name LIKE ? OR phone LIKE ? OR code LIKE ?) ORDER BY name LIMIT 200',
        like, like, like,
      );
    },

    'patients.get': (p: { id: string }): PatientDetail => {
      const patient = this.one<PatientRow>('SELECT * FROM patients WHERE id = ? AND deleted_at IS NULL', p.id);
      if (!patient) throw new Error('Patient not found.');
      const sales = this.rows<SaleWithMeta>(
        `SELECT s.*, COALESCE(u.name, '—') AS cashier_name, c.name AS patient_name
         FROM sales s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN patients c ON c.id = s.patient_id
         WHERE s.patient_id = ? AND s.deleted_at IS NULL ORDER BY s.created_at DESC LIMIT 100`,
        p.id,
      );
      const ledger = this.rows<CashbackLedgerRow>(
        'SELECT * FROM cashback_ledger WHERE patient_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 200',
        p.id,
      );
      return { patient, sales, ledger };
    },

    'patients.save': (p: PatientInput): PatientRow => {
      // Creating a patient needs patients.create. Editing an existing patient needs patients.edit.
      const role = this.session!.role;
      if (!can(role, p.id ? 'patients.edit' : 'patients.create')) throw new Error('Your role does not allow this action.');
      const name = p.name.trim();
      const phone = p.phone.trim();
      if (!name) throw new Error('Patient name is required.');
      if (!/^[0-9+\-\s]{7,}$/.test(phone)) throw new Error('Enter a valid phone number.');
      const now = nowIso();
      const careType = p.careType === 'continuous' ? 'continuous' : 'outpatient';
      const diagnosis = (p.diagnosis ?? '').trim();
      const doctorName = (p.doctorName ?? '').trim();
      const treatmentPlan = (p.treatmentPlan ?? '').trim();
      const treatmentStart = p.treatmentStart || null;
      const treatmentEnd = p.treatmentEnd || null;
      if (treatmentStart && treatmentEnd && treatmentEnd < treatmentStart) {
        throw new Error('The treatment review date cannot be before the start date.');
      }
      if (p.id) {
        this.run(
          `UPDATE patients SET name = ?, phone = ?, birthday = ?, care_type = ?, diagnosis = ?, doctor_name = ?, treatment_plan = ?, treatment_start = ?, treatment_end = ?, updated_at = ? WHERE id = ?`,
          name, phone, p.birthday || null, careType, diagnosis, doctorName, treatmentPlan, treatmentStart, treatmentEnd, now, p.id,
        );
        this.queue('patients', p.id);
        return this.one<PatientRow>('SELECT * FROM patients WHERE id = ?', p.id)!;
      }
      const existing = this.one<PatientRow>('SELECT * FROM patients WHERE phone = ? AND deleted_at IS NULL', phone);
      if (existing) throw new Error(`This phone number already belongs to ${existing.name} (${existing.code}).`);
      const codes = this.rows<{ code: string }>('SELECT code FROM patients');
      let max = 0;
      for (const c of codes) {
        const m = /^VRP-(\d+)$/.exec(c.code);
        if (m) max = Math.max(max, Number(m[1]));
      }
      const code = `VRP-${String(max + 1).padStart(4, '0')}`;
      const id = genId();
      this.run(
        `INSERT INTO patients(id, code, name, phone, birthday, cashback_balance, loyalty_points, care_type, diagnosis, doctor_name, treatment_plan, treatment_start, treatment_end, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, code, name, phone, p.birthday || null, careType, diagnosis, doctorName, treatmentPlan, treatmentStart, treatmentEnd, now, now,
      );
      this.queue('patients', id);
      audit(this.db, this.actor(), 'patients.create', 'patients', id, `${name} ${code}`);
      return this.one<PatientRow>('SELECT * FROM patients WHERE id = ?', id)!;
    },

    'patients.delete': (p: { id: string }): true => {
      this.run('UPDATE patients SET deleted_at = ?, updated_at = ? WHERE id = ?', nowIso(), nowIso(), p.id);
      this.queue('patients', p.id);
      return true;
    },

    'patients.adjustCashback': (p: { id: string; amount: number; reason: string }): PatientRow => {
      if (!p.reason.trim()) throw new Error('A reason is required for a cashback adjustment.');
      if (!Number.isFinite(p.amount) || p.amount === 0) throw new Error('Enter a non-zero amount.');
      return this.db.transaction(() => {
        const c = this.one<PatientRow>('SELECT * FROM patients WHERE id = ? AND deleted_at IS NULL', p.id);
        if (!c) throw new Error('Patient not found.');
        const now = nowIso();
        const amount = round2(p.amount);
        const balance = round2(c.cashback_balance + amount);
        this.run('UPDATE patients SET cashback_balance = ?, updated_at = ? WHERE id = ?', balance, now, p.id);
        const ledgerId = genId();
        this.run(
          "INSERT INTO cashback_ledger(id, patient_id, sale_id, type, amount, balance_after, reason, user_id, created_at, updated_at) VALUES (?, ?, NULL, 'adjust', ?, ?, ?, ?, ?, ?)",
          ledgerId, p.id, amount, balance, p.reason.trim(), this.session?.id ?? null, now, now,
        );
        this.queue('patients', p.id);
        this.queue('cashback_ledger', ledgerId);
        audit(this.db, this.actor(), 'cashback.adjust', 'patients', p.id, `${amount} ${p.reason.trim()}`);
        return { ...c, cashback_balance: balance, updated_at: now };
      })();
    },

    'patients.top': (): TopPatient[] => this.topPatients(),

    // ---- Prescriptions ------------------------------------------------------------

    'prescriptions.list': (): PrescriptionRow[] =>
      this.rows<PrescriptionRow>('SELECT * FROM prescriptions WHERE deleted_at IS NULL ORDER BY created_at DESC'),

    'prescriptions.save': (p: {
      id?: string; rxNo: string; patientId?: string | null; patientName: string; doctorName: string; status: PrescriptionRow['status'];
      note?: string; diagnosis?: string; priority?: string; refills?: number; prescriptionDate?: string;
    }): PrescriptionRow => {
      const rxNo = p.rxNo.trim();
      const patientName = p.patientName.trim();
      if (!rxNo) throw new Error('Prescription number is required.');
      if (!patientName) throw new Error('Patient name is required.');
      const validStatus = ['pending', 'dispensing', 'dispensed', 'cancelled'];
      const status = validStatus.includes(p.status) ? p.status : 'pending';
      const doctorName = (p.doctorName ?? '').trim();
      if (!doctorName) throw new Error('Enter the prescribing doctor. A prescription needs a doctor.');
      const note = (p.note ?? '').trim();
      if (!note) throw new Error('Enter the prescribed medicines and directions.');
      const diagnosis = (p.diagnosis ?? '').trim();
      const priority = p.priority === 'urgent' ? 'urgent' : 'normal';
      const refills = Math.max(0, Math.floor(Number(p.refills) || 0));
      const rxDate = (p.prescriptionDate ?? '').trim() || todayKey();
      const patientId = p.patientId || null;
      const now = nowIso();
      const id = p.id ?? genId();
      if (p.id) {
        this.run(
          `UPDATE prescriptions SET rx_no = ?, patient_id = ?, patient_name = ?, doctor_name = ?, diagnosis = ?, priority = ?, refills = ?, prescription_date = ?, status = ?, note = ?, updated_at = ? WHERE id = ?`,
          rxNo, patientId, patientName, doctorName, diagnosis, priority, refills, rxDate, status, note, now, id,
        );
      } else {
        this.run(
          `INSERT INTO prescriptions(id, rx_no, patient_id, patient_name, doctor_name, diagnosis, priority, refills, prescription_date, status, note, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, rxNo, patientId, patientName, doctorName, diagnosis, priority, refills, rxDate, status, note, now, now,
        );
      }
      this.queue('prescriptions', id);
      return this.one<PrescriptionRow>('SELECT * FROM prescriptions WHERE id = ?', id)!;
    },

    'prescriptions.delete': (p: { id: string }): true => {
      const held = this.one<{ c: number }>('SELECT COUNT(*) AS c FROM held_orders WHERE table_id = ?', p.id)!.c;
      if (held > 0) throw new Error('This prescription has a held order. Complete or clear it first.');
      this.run('UPDATE prescriptions SET deleted_at = ?, updated_at = ? WHERE id = ?', nowIso(), nowIso(), p.id);
      this.queue('prescriptions', p.id);
      return true;
    },

    'prescriptions.setStatus': (p: { id: string; status: PrescriptionRow['status'] }): PrescriptionRow => {
      this.setTableStatus(p.id, p.status);
      return this.one<PrescriptionRow>('SELECT * FROM prescriptions WHERE id = ?', p.id)!;
    },

    'prescriptions.transfer': (p: { fromId: string; toId: string }): true => {
      if (p.fromId === p.toId) throw new Error('Choose a different prescription.');
      this.db.transaction(() => {
        this.run('UPDATE held_orders SET table_id = ? WHERE table_id = ?', p.toId, p.fromId);
        audit(this.db, this.actor(), 'prescriptions.transfer', 'prescriptions', p.fromId, `to ${p.toId}`);
      })();
      return true;
    },

    // ---- Sales / POS -------------------------------------------------------

    'sales.quote': (p: Omit<CheckoutPayload, 'payments'>): { subtotal: number; discount: number; vat: number; deliveryFee: number; total: number; cashbackEarned: number; cashbackRedeemed: number; redeemApplied: number; notes: string[] } => {
      const user = this.session!;
      const s = this.settings();
      if (!p.lines || p.lines.length === 0) throw new Error('Add at least one item to the order.');
      const patient = p.patientId
        ? this.one<PatientRow>('SELECT * FROM patients WHERE id = ? AND deleted_at IS NULL', p.patientId)
        : undefined;
      if (p.patientId && !patient) throw new Error('The selected patient was not found.');
      const priced: PricedLine[] = [];
      for (const li of p.lines as CartLineInput[]) {
        const qty = Number(li.qty);
        if (!Number.isFinite(qty) || qty <= 0) throw new Error('Item quantity must be greater than zero.');
        const prod = this.one<ProductRow>('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL', li.productId);
        if (!prod) throw new Error('A product in this order no longer exists.');
        if (!prod.available) throw new Error(`${prod.name} is not available right now.`);
        let unitPrice = prod.is_special && prod.special_price != null ? prod.special_price : prod.price;
        let size: string | undefined;
        if (li.size) {
          const match = parseSizes(prod.sizes_json).find((x) => x.name === li.size);
          if (!match) throw new Error(`Portion "${li.size}" is not valid for ${prod.name}.`);
          unitPrice = match.price;
          size = li.size;
        }
        const cat = prod.category_id ? this.one<CategoryRow>('SELECT * FROM categories WHERE id = ?', prod.category_id) : undefined;
        const section = sectionFor(cat?.name ?? '');
        priced.push({
          productId: prod.id, name: prod.name, categoryId: prod.category_id, section, size,
          unitPrice: round2(unitPrice), cost: prod.cost, qty, total: round2(unitPrice * qty), isDispensing: section !== 'Bar',
        });
      }
      // Pharmacies do not run cashback. The cashback wallet is removed from every sale.
      const math = computeSale({
        lines: priced.map((l) => ({ unitPrice: l.unitPrice, qty: l.qty })),
        discountType: p.discountType,
        discountValue: p.discountValue,
        vatRate: s.vat_rate,
        pricesIncludeVat: s.prices_include_vat,
        cashbackEnabled: false,
        cashbackRate: 0,
        redeemRequested: 0,
        walletBalance: 0,
        minRedeem: 0,
        deliveryFee: p.deliveryFee ?? 0,
      });
      if (math.discount > 0) {
        const needsAuth = !can(user.role, 'pos.discount') && math.discount > (s.discount_limit_cashier || 0);
        if (needsAuth) {
          if (!p.discountPin) throw new Error('This discount needs manager authorization. Enter a manager PIN.');
          if (!this.findManager(p.discountPin)) throw new Error('Manager PIN is not valid.');
        }
      }
      return {
        subtotal: math.subtotal, discount: math.discount, vat: math.vat, deliveryFee: math.deliveryFee, total: math.total,
        cashbackEarned: 0, cashbackRedeemed: 0, redeemApplied: 0, notes: math.notes,
      };
    },

    'sales.checkout': (p: CheckoutPayload): CheckoutResult => {
      const user = this.session!;
      const s = this.settings();
      if (!p.lines || p.lines.length === 0) throw new Error('Add at least one item to the order.');

      const result = this.db.transaction((): CheckoutResult => {
        const now = nowIso();
        const patient = p.patientId
          ? this.one<PatientRow>('SELECT * FROM patients WHERE id = ? AND deleted_at IS NULL', p.patientId)
          : undefined;
        if (p.patientId && !patient) throw new Error('The selected patient was not found.');

        // Pharmacy order rules: walk-in and delivery orders never carry a prescription.
        // A prescription order must link a valid prescription that has a prescribing doctor.
        if (p.orderType === 'prescription' && !p.tableId) throw new Error('Choose the prescription to dispense.');
        if (p.orderType !== 'prescription' && p.tableId) throw new Error('A prescription can only be linked to a Prescription order.');
        if (p.tableId) {
          const rx = this.one<PrescriptionRow>('SELECT * FROM prescriptions WHERE id = ? AND deleted_at IS NULL', p.tableId);
          if (!rx) throw new Error('The linked prescription was not found.');
          if (rx.status === 'cancelled') throw new Error('This prescription is cancelled. Choose another prescription.');
          if (!rx.doctor_name.trim()) throw new Error('This prescription has no prescribing doctor. Add the doctor before dispensing.');
        }

        const priced: PricedLine[] = [];
        const productByLine: Array<{ stockItemId: string | null }> = [];
        for (const li of p.lines as CartLineInput[]) {
          const qty = Number(li.qty);
          if (!Number.isFinite(qty) || qty <= 0) throw new Error('Item quantity must be greater than zero.');
          const prod = this.one<ProductRow>('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL', li.productId);
          if (!prod) throw new Error('A product in this order no longer exists.');
          if (!prod.available) throw new Error(`${prod.name} is not available right now.`);
          let unitPrice = prod.is_special && prod.special_price != null ? prod.special_price : prod.price;
          let size: string | undefined;
          if (li.size) {
            const match = parseSizes(prod.sizes_json).find((x) => x.name === li.size);
            if (!match) throw new Error(`Portion "${li.size}" is not valid for ${prod.name}.`);
            unitPrice = match.price;
            size = li.size;
          }
          const cat = prod.category_id ? this.one<CategoryRow>('SELECT * FROM categories WHERE id = ?', prod.category_id) : undefined;
          const section = sectionFor(cat?.name ?? '');
          priced.push({
            productId: prod.id, name: prod.name, categoryId: prod.category_id, section, size,
            unitPrice: round2(unitPrice), cost: prod.cost, qty, total: round2(unitPrice * qty), isDispensing: section !== 'Bar',
          });
          productByLine.push({ stockItemId: prod.stock_item_id });
        }

        // Stock check: linked stock items and recipe ingredients must cover the whole order.
        // The sale is refused when stock is too low, so inventory stays accurate.
        const need = new Map<string, number>();
        for (const [idx, line] of priced.entries()) {
          const linkedId = productByLine[idx]?.stockItemId;
          if (linkedId) need.set(linkedId, (need.get(linkedId) ?? 0) + line.qty);
          const recipes = this.rows<RecipeRow>('SELECT * FROM recipes WHERE product_id = ? AND deleted_at IS NULL', line.productId);
          for (const r of recipes) need.set(r.item_id, (need.get(r.item_id) ?? 0) + r.qty * line.qty);
        }
        for (const [itemId, qty] of need) {
          const item = this.one<InventoryItemRow>('SELECT * FROM inventory_items WHERE id = ? AND deleted_at IS NULL', itemId);
          if (!item) continue;
          if (qty > item.qty + 0.0001) {
            throw new Error(`Not enough stock for ${item.name}. ${round2(item.qty)} ${item.unit} left, but this order needs ${round2(qty)} ${item.unit}.`);
          }
        }

        // Pharmacies do not run cashback. The cashback wallet is removed from every sale.
        const math = computeSale({
          lines: priced.map((l) => ({ unitPrice: l.unitPrice, qty: l.qty })),
          discountType: p.discountType,
          discountValue: p.discountValue,
          vatRate: s.vat_rate,
          pricesIncludeVat: s.prices_include_vat,
          cashbackEnabled: false,
          cashbackRate: 0,
          redeemRequested: 0,
          walletBalance: 0,
          minRedeem: 0,
          deliveryFee: p.deliveryFee ?? 0,
        });

        // Discount authorization: cashier discount above the configured limit needs a manager PIN.
        let discountAuthorizedBy: string | null = null;
        if (math.discount > 0) {
          const needsAuth = !can(user.role, 'pos.discount') && math.discount > (s.discount_limit_cashier || 0);
          if (needsAuth) {
            if (!p.discountPin) throw new Error('This discount needs manager authorization. Enter a manager PIN.');
            const mgr = this.findManager(p.discountPin);
            if (!mgr) throw new Error('Manager PIN is not valid.');
            discountAuthorizedBy = mgr.name;
          }
        }

        // Payments: must cover the total. Change is given from cash only.
        const rawPays = (p.payments ?? []).filter((x) => Number(x.amount) > 0);
        for (const pay of rawPays) if (!['cash', 'pos', 'transfer'].includes(pay.method)) throw new Error('Unknown payment method.');
        const paid = round2(rawPays.reduce((a, b) => a + Number(b.amount), 0));
        if (paid + 0.005 < math.total) {
          throw new Error(`Payments cover ${formatNaira(paid)} but the total is ${formatNaira(math.total)}.`);
        }
        const change = round2(paid - math.total);
        let remaining = change;
        const pays = rawPays.map((x) => {
          let amount = round2(Number(x.amount));
          if (remaining > 0 && x.method === 'cash') {
            const cut = Math.min(amount, remaining);
            amount = round2(amount - cut);
            remaining = round2(remaining - cut);
          }
          return { method: x.method, amount, reference: (x.reference ?? '').trim() || null };
        }).filter((x) => x.amount > 0);
        if (remaining > 0.005) {
          throw new Error('Non-cash payments cannot exceed the total. Give change from cash only.');
        }

        // Receipt number: VRX-YYMMDD-NNNN per local day.
        const [dStart, dEnd] = dayRange(todayKey(), todayKey());
        const dayCount = this.one<{ c: number }>('SELECT COUNT(*) AS c FROM sales WHERE created_at BETWEEN ? AND ?', dStart, dEnd)!.c;
        const ymd = todayKey().replace(/-/g, '').slice(2);
        // Skip numbers already used locally (for example by a sale pulled from another device).
        let seq = dayCount + 1;
        let receiptNo = `VRX-${ymd}-${String(seq).padStart(4, '0')}`;
        while (this.one<{ id: string }>('SELECT id FROM sales WHERE receipt_no = ? LIMIT 1', receiptNo)) {
          seq += 1;
          receiptNo = `VRX-${ymd}-${String(seq).padStart(4, '0')}`;
        }

        const saleId = genId();
        const sale: SaleRow = {
          id: saleId, receipt_no: receiptNo, patient_id: patient?.id ?? null, user_id: user.id,
          order_type: p.orderType, table_id: p.tableId ?? null, subtotal: math.subtotal, discount: math.discount,
          vat: math.vat, delivery_fee: math.deliveryFee, total: math.total, cashback_earned: 0,
          cashback_redeemed: 0, status: 'completed',
          note: (p.note ?? '').trim() + (math.notes.length ? ` [${math.notes.join('; ')}]` : ''),
          created_at: now, updated_at: now, deleted_at: null,
        };
        this.run(
          `INSERT INTO sales(id, receipt_no, patient_id, user_id, order_type, table_id, subtotal, discount, vat, delivery_fee, total, cashback_earned, cashback_redeemed, status, note, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          sale.id, sale.receipt_no, sale.patient_id, sale.user_id, sale.order_type, sale.table_id, sale.subtotal, sale.discount,
          sale.vat, sale.delivery_fee, sale.total, sale.cashback_earned, sale.cashback_redeemed, sale.status, sale.note, now, now,
        );
        this.queue('sales', saleId);

        const items: SaleItemRow[] = [];
        for (const line of priced) {
          const item: SaleItemRow = {
            id: genId(), sale_id: saleId, product_id: line.productId, name: line.name, size: line.size ?? null,
            qty: line.qty, unit_price: line.unitPrice, cost: line.cost, total: line.total, updated_at: now, deleted_at: null,
          };
          this.run(
            'INSERT INTO sale_items(id, sale_id, product_id, name, size, qty, unit_price, cost, total, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            item.id, item.sale_id, item.product_id, item.name, item.size, item.qty, item.unit_price, item.cost, item.total, now,
          );
          this.queue('sale_items', item.id);
          items.push(item);
        }

        const payments: SalePaymentRow[] = [];
        for (const pay of pays) {
          const row: SalePaymentRow = {
            id: genId(), sale_id: saleId, method: pay.method, amount: pay.amount, reference: pay.reference, updated_at: now, deleted_at: null,
          };
          this.run('INSERT INTO sale_payments(id, sale_id, method, amount, reference, updated_at) VALUES (?, ?, ?, ?, ?, ?)', row.id, row.sale_id, row.method, row.amount, row.reference, now);
          this.queue('sale_payments', row.id);
          payments.push(row);
        }

        // No cashback wallet: a pharmacy sale has no earn, no redeem and no ledger entry.
        const newPatient: PatientRow | null = patient ? { ...patient } : null;

        // Stock deduction: linked stock item and/or recipe ingredients.
        priced.forEach((line, idx) => {
          const stockItemId = productByLine[idx]?.stockItemId;
          if (stockItemId) this.moveStock(stockItemId, -line.qty, 'sale', `${line.name} — ${receiptNo}`, saleId, user.id, now);
          const recipes = this.rows<RecipeRow>('SELECT * FROM recipes WHERE product_id = ? AND deleted_at IS NULL', line.productId);
          for (const r of recipes) {
            this.moveStock(r.item_id, -round2(r.qty * line.qty), 'sale', `${line.name} — ${receiptNo}`, saleId, user.id, now);
          }
        });

        // Dispensing order ticket (dispensing items only).
        let kot: KotRow | null = null;
        if (p.sendToDispensing !== false) {
          const dispensingItems = priced.filter((l) => l.isDispensing);
          if (dispensingItems.length > 0) {
            const table = p.tableId ? this.one<PrescriptionRow>('SELECT * FROM prescriptions WHERE id = ?', p.tableId) : undefined;
            const sections = [...new Set(dispensingItems.map((i) => i.section))];
            const kotItems: KotItem[] = dispensingItems.map((i) => ({ name: i.name, qty: i.qty, size: i.size, section: i.section }));
            kot = {
              id: genId(), sale_id: saleId, table_id: p.tableId ?? null, table_name: table ? `${table.rx_no} · ${table.patient_name}` : null,
              section: sections.join(' + '), items_json: JSON.stringify(kotItems), status: 'pending',
              created_at: now, updated_at: now, ready_at: null, served_at: null,
            };
            this.run(
              'INSERT INTO kot(id, sale_id, table_id, table_name, section, items_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
              kot.id, kot.sale_id, kot.table_id, kot.table_name, kot.section, kot.items_json, kot.status, now, now,
            );
            this.queue('kot', kot.id);
          }
        }

        // The paid prescription goes to the Dispensing Queue. It becomes Dispensed when the pharmacist marks the ticket collected.
        if (p.tableId) this.setTableStatus(p.tableId, 'dispensing', now);
        if (p.heldOrderId) {
          const held = this.one<HeldOrderRow>('SELECT * FROM held_orders WHERE id = ?', p.heldOrderId);
          if (held) {
            this.run('DELETE FROM held_orders WHERE id = ?', p.heldOrderId);
            if (held.table_id && held.table_id !== p.tableId) {
              const others = this.one<{ c: number }>('SELECT COUNT(*) AS c FROM held_orders WHERE table_id = ?', held.table_id)!.c;
              if (others === 0) this.setTableStatus(held.table_id, 'pending', now);
            }
          }
        }

        audit(this.db, this.actor(), 'sale.create', 'sales', saleId, `${receiptNo} ${formatNaira(math.total)}${discountAuthorizedBy ? ` (discount approved by ${discountAuthorizedBy})` : ''}`);
        return {
          sale, items, payments, patient: newPatient, kot, change,
          cashbackEarned: 0, cashbackRedeemed: 0, discountAuthorizedBy,
        };
      })();

      if (result.kot) {
        // Share the new dispensing ticket with other devices on the same Wi-Fi network.
        this.ctx.lanChat().publishKot(result.kot);
        this.ctx.emit('kot:changed', { id: result.kot.id });
      }
      this.ctx.emit('data:changed', { entity: 'sales' });
      return result;
    },

    'sales.list': (p: { from?: string; to?: string; status?: string }): SaleWithMeta[] => {
      const role = this.session!.role;
      if (role === 'admin' || role === 'manager' || role === 'dev') return this.salesList(p ?? {});
      // Cashiers only see their own sales. Other roles cannot list sales.
      if (role === 'cashier') return this.salesList({ ...(p ?? {}), userId: this.session!.id });
      throw new Error('Your role does not allow this action.');
    },

    'sales.get': (p: { id: string }): SaleDetail => {
      const sale = this.one<SaleWithMeta>(
        `SELECT s.*, COALESCE(u.name, '—') AS cashier_name, c.name AS patient_name
         FROM sales s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN patients c ON c.id = s.patient_id
         WHERE s.id = ?`, p.id,
      );
      if (!sale) throw new Error('Sale not found.');
      const role = this.session!.role;
      const canOpen = role === 'admin' || role === 'manager' || role === 'dev' || (role === 'cashier' && sale.user_id === this.session!.id);
      if (!canOpen) throw new Error('Your role does not allow this action.');
      const items = this.rows<SaleItemRow>('SELECT * FROM sale_items WHERE sale_id = ? AND deleted_at IS NULL', p.id);
      const payments = this.rows<SalePaymentRow>('SELECT * FROM sale_payments WHERE sale_id = ? AND deleted_at IS NULL', p.id);
      const patient = sale.patient_id ? this.one<PatientRow>('SELECT * FROM patients WHERE id = ?', sale.patient_id) ?? null : null;
      const table = sale.table_id ? this.one<PrescriptionRow>('SELECT * FROM prescriptions WHERE id = ?', sale.table_id) : undefined;
      return { sale, items, payments, patient, tableName: table ? `${table.rx_no} · ${table.patient_name}` : null };
    },

    'sales.voidSale': (p: { id: string; reason: string; pin: string }): SaleRow => this.reverseSale(p.id, p.reason, p.pin, 'voided'),

    'sales.refund': (p: { id: string; reason: string; pin: string }): SaleRow => this.reverseSale(p.id, p.reason, p.pin, 'refunded'),

    // ---- Held orders -------------------------------------------------------

    'held.list': (): HeldOrderRow[] =>
      this.rows<HeldOrderRow>('SELECT * FROM held_orders ORDER BY created_at DESC'),

    'held.save': (p: HeldOrderInput): HeldOrderRow => {
      const now = nowIso();
      const user = this.session!;
      const id = p.id ?? genId();
      if (p.id) {
        this.run('UPDATE held_orders SET label = ?, order_type = ?, table_id = ?, patient_id = ?, cart_json = ?, note = ? WHERE id = ?',
          p.label, p.orderType, p.tableId, p.patientId, p.cartJson, p.note ?? '', id);
      } else {
        this.run('INSERT INTO held_orders(id, label, order_type, table_id, patient_id, cart_json, note, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          id, p.label || `Hold ${new Date().toLocaleTimeString()}`, p.orderType, p.tableId, p.patientId, p.cartJson, p.note ?? '', user.id, now);
        if (p.tableId) this.setTableStatus(p.tableId, 'dispensing', now);
      }
      return this.one<HeldOrderRow>('SELECT * FROM held_orders WHERE id = ?', id)!;
    },

    'held.delete': (p: { id: string }): true => {
      const held = this.one<HeldOrderRow>('SELECT * FROM held_orders WHERE id = ?', p.id);
      if (held) {
        this.run('DELETE FROM held_orders WHERE id = ?', p.id);
        if (held.table_id) {
          const others = this.one<{ c: number }>('SELECT COUNT(*) AS c FROM held_orders WHERE table_id = ?', held.table_id)!.c;
          if (others === 0) this.setTableStatus(held.table_id, 'pending');
        }
      }
      return true;
    },

    // ---- Dispensing (DISPENSE) -----------------------------------------------------

    'kot.list': (): KotRow[] =>
      this.rows<KotRow>(
        `SELECT k.*, COALESCE(u.name, '') AS cashier_name
         FROM kot k
         LEFT JOIN sales s ON s.id = k.sale_id
         LEFT JOIN users u ON u.id = s.user_id
         WHERE k.status != 'cancelled'
         ORDER BY CASE k.status WHEN 'pending' THEN 0 WHEN 'preparing' THEN 1 WHEN 'ready' THEN 2 ELSE 3 END, k.created_at`,
      ),

    'kot.setStatus': (p: { id: string; status: KotRow['status'] }): KotRow => {
      if (!['pending', 'preparing', 'ready', 'served'].includes(p.status)) throw new Error('Unknown dispensing status.');
      const now = nowIso();
      const kot = this.one<KotRow>('SELECT * FROM kot WHERE id = ?', p.id);
      if (!kot) throw new Error('Dispensing ticket not found.');
      this.run(
        'UPDATE kot SET status = ?, updated_at = ?, ready_at = COALESCE(ready_at, ?), served_at = CASE WHEN ? = \'served\' THEN ? ELSE served_at END WHERE id = ?',
        p.status, now, p.status === 'ready' ? now : null, p.status, now, p.id,
      );
      this.queue('kot', p.id);
      // Pharmacy flow: collected ticket closes its prescription. Leave 'dispensing' through serving only.
      if (p.status === 'served' && kot.table_id) {
        this.run(
          "UPDATE prescriptions SET status = 'dispensed', dispensed_by = ?, dispensed_at = ?, updated_at = ? WHERE id = ? AND status != 'cancelled'",
          this.session?.name ?? '', now, now, kot.table_id,
        );
        this.queue('prescriptions', kot.table_id);
      }
      const updated = this.one<KotRow>('SELECT * FROM kot WHERE id = ?', p.id)!;
      // Share the new ticket status (preparing, ready, served) with the cashier device at once.
      this.ctx.lanChat().publishKot(updated);
      this.ctx.emit('kot:changed', { id: p.id });
      return updated;
    },

    'kot.cancel': (p: { id: string; pin: string }): KotRow => {
      const mgr = this.findManager(p.pin);
      if (!mgr) throw new Error('Manager authorization failed. Check the PIN.');
      const now = nowIso();
      const kotRow = this.one<KotRow>('SELECT * FROM kot WHERE id = ?', p.id);
      this.run("UPDATE kot SET status = 'cancelled', updated_at = ? WHERE id = ?", now, p.id);
      this.queue('kot', p.id);
      // A cancelled dispensing ticket sends its prescription back to Pending so it can be dispensed again.
      if (kotRow?.table_id) {
        this.run("UPDATE prescriptions SET status = 'pending', updated_at = ? WHERE id = ? AND status = 'dispensing'", now, kotRow.table_id);
        this.queue('prescriptions', kotRow.table_id);
      }
      audit(this.db, this.actor(), 'kot.cancel', 'kot', p.id, `approved by ${mgr.name}`);
      const cancelled = this.one<KotRow>('SELECT * FROM kot WHERE id = ?', p.id)!;
      this.ctx.lanChat().publishKot(cancelled);
      this.ctx.emit('kot:changed', { id: p.id });
      return cancelled;
    },

    // ---- Team chat (same Wi-Fi network) -------------------------------------

    'chat.list': (): ChatListResult => {
      const messages = this.rows<ChatMessageRow>('SELECT * FROM chat_messages ORDER BY created_at DESC LIMIT 200').reverse();
      return { messages, peers: this.ctx.lanChat().peers() };
    },

    'lan.info': () => {
      try { return this.ctx.lanChat().info(); } catch { return { port: 0, addresses: [] }; }
    },

    'chat.send': (p: { body: string }): ChatMessageRow => {
      const user = this.session!;
      const body = String(p?.body ?? '').trim();
      if (!body) throw new Error('Type a message first.');
      if (body.length > 1000) throw new Error('Message is too long. Keep it under 1000 characters.');
      const row: ChatMessageRow = {
        id: genId(), from_user_id: user.id, from_name: user.name, from_role: user.role,
        body, device_id: this.settings().device_id, created_at: nowIso(), updated_at: nowIso(),
      };
      this.run(
        'INSERT INTO chat_messages(id, from_user_id, from_name, from_role, body, device_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        row.id, row.from_user_id, row.from_name, row.from_role, row.body, row.device_id, row.created_at, row.updated_at,
      );
      // Queue for cloud sync, so chat also reaches devices that are not on this Wi-Fi network.
      this.queue('chat_messages', row.id);
      this.ctx.lanChat().publish(row);
      this.ctx.emit('chat:changed', { id: row.id });
      return row;
    },

    // ---- Inventory ---------------------------------------------------------

    'inventory.list': () => {
      // Cost and stock value are hidden from roles that cannot see reports (dispensing, storekeeper, cashier).
      const showCost = this.session ? can(this.session.role, 'reports.view') : false;
      const items = this.rows<InventoryItemRow>('SELECT * FROM inventory_items WHERE deleted_at IS NULL ORDER BY area, name')
        .map((i) => (showCost ? i : { ...i, cost: 0 }));
      const movements = this.rows<StockMovementRow & { item_name: string; user_name: string }>(
        `SELECT m.*, COALESCE(i.name, 'Deleted item') AS item_name,
                COALESCE(u.name, NULLIF(m.used_by, ''), '—') AS user_name
         FROM stock_movements m
         LEFT JOIN inventory_items i ON i.id = m.item_id
         LEFT JOIN users u ON u.id = m.user_id
         WHERE m.deleted_at IS NULL ORDER BY m.created_at DESC LIMIT 300`,
      );
      // Which products take this stock item on sale: a direct link or a recipe ingredient.
      const links = this.rows<{ itemId: string; productId: string; productName: string }>(
        `SELECT item_id AS itemId, product_id AS productId, product_name AS productName FROM (
           SELECT stock_item_id AS item_id, id AS product_id, name AS product_name FROM products
           WHERE deleted_at IS NULL AND stock_item_id IS NOT NULL AND stock_item_id != ''
           UNION
           SELECT r.item_id AS item_id, p.id AS product_id, p.name AS product_name
           FROM recipes r JOIN products p ON p.id = r.product_id
           WHERE r.deleted_at IS NULL AND p.deleted_at IS NULL
         ) ORDER BY productName`,
      );
      return { items, movements, links };
    },

    /** Stock left for each product linked to stock by a direct link or a recipe. */
    'inventory.availability': (): ProductStock[] => this.productStock(),

    'inventory.saveItem': (p: InventoryItemInput): InventoryItemRow => {
      const name = p.name.trim();
      if (!name) throw new Error('Item name is required.');
      if (!Number.isFinite(p.qty) || p.qty < 0) throw new Error('Quantity must be zero or more.');
      const area = normalizeArea(p.area);
      const now = nowIso();
      const user = this.session!;
      return this.db.transaction(() => {
        if (p.id) {
          const existing = this.one<InventoryItemRow>('SELECT * FROM inventory_items WHERE id = ?', p.id);
          if (!existing) throw new Error('Stock item not found.');
          this.run(
            'UPDATE inventory_items SET name = ?, unit = ?, area = ?, cost = ?, low_stock = ?, expiry_date = ?, batch_no = ?, supplier = ?, updated_at = ? WHERE id = ?',
            name, p.unit || 'pcs', area, round2(p.cost || 0), round2(p.lowStock || 0), p.expiryDate || null, (p.batchNo ?? '').trim(), (p.supplier ?? '').trim(), now, p.id,
          );
          const delta = round2(p.qty - existing.qty);
          if (delta !== 0) {
            this.run('UPDATE inventory_items SET qty = ? WHERE id = ?', round2(p.qty), p.id);
            this.movement(p.id, 'adjust', delta, `Edited quantity (was ${existing.qty})`, null, user.id, now, false, area, user.name);
          }
          this.queue('inventory_items', p.id);
          this.lanQueue.items.add(p.id);
          audit(this.db, this.actor(), 'inventory.saveItem', 'inventory_items', p.id, `${name} (${area})`);
          return this.one<InventoryItemRow>('SELECT * FROM inventory_items WHERE id = ?', p.id)!;
        }
        const id = genId();
        this.run(
          'INSERT INTO inventory_items(id, name, unit, qty, area, cost, low_stock, expiry_date, batch_no, supplier, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          id, name, p.unit || 'pcs', round2(p.qty), area, round2(p.cost || 0), round2(p.lowStock || 0), p.expiryDate || null, (p.batchNo ?? '').trim(), (p.supplier ?? '').trim(), now, now,
        );
        this.queue('inventory_items', id);
        this.lanQueue.items.add(id);
        if (p.qty > 0) this.movement(id, 'in', round2(p.qty), 'Opening stock', null, user.id, now, false, area, user.name);
        audit(this.db, this.actor(), 'inventory.saveItem', 'inventory_items', id, `New item ${name} (${area})`);
        return this.one<InventoryItemRow>('SELECT * FROM inventory_items WHERE id = ?', id)!;
      })();
    },

    'inventory.deleteItem': (p: { id: string }): true => {
      const usedRecipe = this.one<{ c: number }>('SELECT COUNT(*) AS c FROM recipes WHERE item_id = ? AND deleted_at IS NULL', p.id)!.c;
      const usedProduct = this.one<{ c: number }>('SELECT COUNT(*) AS c FROM products WHERE stock_item_id = ? AND deleted_at IS NULL', p.id)!.c;
      if (usedRecipe + usedProduct > 0) throw new Error('This item is used by a product or recipe. Remove that link first.');
      this.run('UPDATE inventory_items SET deleted_at = ?, updated_at = ? WHERE id = ?', nowIso(), nowIso(), p.id);
      this.queue('inventory_items', p.id);
      this.lanQueue.items.add(p.id);
      return true;
    },

    'inventory.adjust': (p: { itemId: string; type: 'in' | 'out' | 'adjust' | 'waste'; qty: number; reason: string; area?: string; usedBy?: string }): InventoryItemRow => {
      if (!['in', 'out', 'adjust', 'waste'].includes(p.type)) throw new Error('Unknown stock action.');
      if (!Number.isFinite(p.qty) || p.qty < 0) throw new Error('Enter a valid quantity.');
      const user = this.session!;
      return this.db.transaction(() => {
        const item = this.one<InventoryItemRow>('SELECT * FROM inventory_items WHERE id = ? AND deleted_at IS NULL', p.itemId);
        if (!item) throw new Error('Stock item not found.');
        const now = nowIso();
        const area = normalizeArea(p.area, item.area || 'Dispensing');
        const usedBy = (p.usedBy ?? '').trim() || user.name;
        const reason = p.reason.trim() || (p.type === 'in' ? 'Stock in' : p.type === 'waste' ? 'Waste' : p.type === 'out' ? `Used in ${area}` : 'Manual adjustment');
        if (p.type === 'in') {
          const signed = round2(p.qty);
          if (signed <= 0) throw new Error('Enter a quantity greater than zero.');
          this.run('UPDATE inventory_items SET qty = ?, updated_at = ? WHERE id = ?', round2(item.qty + signed), now, p.itemId);
          this.movement(p.itemId, 'in', signed, reason, null, user.id, now, false, area, usedBy);
        } else if (p.type === 'adjust') {
          // Set the exact quantity (0 is allowed, for example after a stock count).
          const delta = round2(p.qty - item.qty);
          this.run('UPDATE inventory_items SET qty = ?, updated_at = ? WHERE id = ?', round2(p.qty), now, p.itemId);
          this.movement(p.itemId, 'adjust', delta, `${reason} (was ${item.qty})`, null, user.id, now, false, area, usedBy);
        } else {
          if (p.qty <= 0) throw new Error('Enter a quantity greater than zero.');
          if (p.qty > item.qty + 0.0001) throw new Error(`Only ${item.qty} ${item.unit} of ${item.name} is in stock.`);
          const signed = -round2(p.qty);
          this.run('UPDATE inventory_items SET qty = ?, updated_at = ? WHERE id = ?', round2(item.qty + signed), now, p.itemId);
          this.movement(p.itemId, p.type, signed, reason, null, user.id, now, false, area, usedBy);
        }
        this.queue('inventory_items', p.itemId);
        audit(this.db, this.actor(), `inventory.${p.type}`, 'inventory_items', p.itemId, `${p.qty} ${item.unit} of ${item.name} — ${area} — ${reason}`);
        this.ctx.emit('data:changed', { entity: 'inventory' });
        return this.one<InventoryItemRow>('SELECT * FROM inventory_items WHERE id = ?', p.itemId)!;
      })();
    },

    /** Any staff member records an item used or taken from stock (dispensing or outside service). */
    'inventory.use': (p: { itemId: string; qty: number; area?: string; reason?: string; usedBy?: string }): InventoryItemRow => {
      if (!Number.isFinite(p.qty) || p.qty <= 0) throw new Error('Enter a quantity greater than zero.');
      const user = this.session!;
      return this.db.transaction(() => {
        const item = this.one<InventoryItemRow>('SELECT * FROM inventory_items WHERE id = ? AND deleted_at IS NULL', p.itemId);
        if (!item) throw new Error('Choose a stock item from the list.');
        if (p.qty > item.qty + 0.0001) throw new Error(`Only ${item.qty} ${item.unit} of ${item.name} is in stock.`);
        const now = nowIso();
        const area = normalizeArea(p.area, item.area || 'Dispensing');
        if (!areasForRole(user.role).includes(area)) {
          throw new Error(`Your role can only record items used in: ${areasForRole(user.role).join(', ')}.`);
        }
        const usedBy = (p.usedBy ?? '').trim() || user.name;
        const reason = (p.reason ?? '').trim() || `Used in ${area}`;
        const nextQty = round2(item.qty - p.qty);
        this.run('UPDATE inventory_items SET qty = ?, updated_at = ? WHERE id = ?', nextQty, now, p.itemId);
        this.movement(p.itemId, 'out', -round2(p.qty), reason, null, user.id, now, false, area, usedBy);
        this.queue('inventory_items', p.itemId);
        audit(this.db, this.actor(), 'inventory.use', 'inventory_items', p.itemId, `${p.qty} ${item.unit} of ${item.name} used in ${area} by ${usedBy} — ${reason}`);
        this.ctx.emit('data:changed', { entity: 'inventory' });
        return this.one<InventoryItemRow>('SELECT * FROM inventory_items WHERE id = ?', p.itemId)!;
      })();
    },

    // ---- Expenses ----------------------------------------------------------

    'expenses.list': (p: { from?: string; to?: string }): ExpenseRow[] => {
      const from = p?.from || '1970-01-01';
      const to = p?.to || '2999-12-31';
      return this.rows<ExpenseRow>('SELECT * FROM expenses WHERE deleted_at IS NULL AND date BETWEEN ? AND ? ORDER BY date DESC, created_at DESC', from, to);
    },

    'expenses.save': (p: ExpenseInput): ExpenseRow => {
      if (!p.category.trim()) throw new Error('Choose an expense category.');
      if (!Number.isFinite(p.amount) || p.amount <= 0) throw new Error('Amount must be greater than zero.');
      const date = p.date || localDateKey();
      const now = nowIso();
      const id = p.id ?? genId();
      if (p.id) {
        this.run('UPDATE expenses SET category = ?, description = ?, amount = ?, method = ?, date = ?, updated_at = ? WHERE id = ?',
          p.category.trim(), p.description.trim(), round2(p.amount), p.method || 'cash', date, now, id);
      } else {
        this.run('INSERT INTO expenses(id, category, description, amount, method, date, user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          id, p.category.trim(), p.description.trim(), round2(p.amount), p.method || 'cash', date, this.session?.id ?? null, now, now);
      }
      this.queue('expenses', id);
      return this.one<ExpenseRow>('SELECT * FROM expenses WHERE id = ?', id)!;
    },

    'expenses.delete': (p: { id: string }): true => {
      this.run('UPDATE expenses SET deleted_at = ?, updated_at = ? WHERE id = ?', nowIso(), nowIso(), p.id);
      this.queue('expenses', p.id);
      return true;
    },

    // ---- Reports -----------------------------------------------------------

    'reports.run': (p: { report: ReportKind; from: string; to: string }): ReportResult => {
      if (!p.from || !p.to) throw new Error('Choose a start and end date.');
      return this.runReport(p.report, p.from, p.to);
    },

    // ---- Staff + devices ---------------------------------------------------

    'staff.list': () => ({
      staff: this.rows<StaffRow>(
        "SELECT id, name, role, username, active, phone, last_login_at, created_at, updated_at FROM users WHERE deleted_at IS NULL AND role != 'dev' ORDER BY name",
      ),
      devices: this.rows<DeviceRow>('SELECT * FROM devices WHERE deleted_at IS NULL ORDER BY last_sync_at DESC'),
    }),

    'staff.save': (p: StaffInput): StaffRow => {
      const user = this.session!;
      const name = p.name.trim();
      const username = p.username.trim().toLowerCase();
      if (!name) throw new Error('Staff name is required.');
      if (!/^[a-z0-9._-]{3,}$/.test(username)) throw new Error('Username must be 3+ characters (letters, numbers, . _ -).');
      if (!ASSIGNABLE_ROLES.includes(p.role)) throw new Error('Choose a valid role.');
      if (p.pin !== undefined && p.pin !== '' && !/^\d{4,6}$/.test(p.pin)) throw new Error('PIN must be 4 to 6 digits.');

      return this.db.transaction(() => {
        const now = nowIso();
        if (p.id) {
          const existing = this.one<StaffRow>('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL', p.id);
          if (!existing) throw new Error('Staff member not found.');
          const clash = this.one<{ id: string }>('SELECT id FROM users WHERE lower(username) = ? AND id != ? AND deleted_at IS NULL', username, p.id);
          if (clash) throw new Error('That username is already taken.');
          if (existing.role === 'admin' && (p.role !== 'admin' || !p.active)) {
            const admins = this.one<{ c: number }>("SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND active = 1 AND deleted_at IS NULL")!.c;
            if (admins <= 1) throw new Error('You cannot remove the last active administrator.');
          }
          this.run('UPDATE users SET name = ?, username = ?, role = ?, phone = ?, active = ?, updated_at = ? WHERE id = ?',
            name, username, p.role, p.phone.trim(), p.active ? 1 : 0, now, p.id);
          if (p.pin) this.run('UPDATE users SET pin_hash = ? WHERE id = ?', hashPin(p.pin), p.id);
          this.queue('users', p.id);
          audit(this.db, this.actor(), 'staff.update', 'users', p.id, `${name} (${p.role})`);
          return this.one<StaffRow>('SELECT id, name, role, username, active, phone, last_login_at, created_at, updated_at FROM users WHERE id = ?', p.id)!;
        }
        if (!p.pin || !/^\d{4,6}$/.test(p.pin)) throw new Error('Set a 4 to 6 digit PIN for the new staff member.');
        const clash = this.one<{ id: string }>('SELECT id FROM users WHERE lower(username) = ? AND deleted_at IS NULL', username);
        if (clash) throw new Error('That username is already taken.');
        const id = genId();
        this.run('INSERT INTO users(id, name, role, username, pin_hash, active, phone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          id, name, p.role, username, hashPin(p.pin), p.active ? 1 : 0, p.phone.trim(), now, now);
        this.queue('users', id);
        audit(this.db, this.actor(), 'staff.create', 'users', id, `${name} (${p.role}) by ${user.name}`);
        return this.one<StaffRow>('SELECT id, name, role, username, active, phone, last_login_at, created_at, updated_at FROM users WHERE id = ?', id)!;
      })();
    },

    'staff.delete': (p: { id: string }): true => {
      if (p.id === this.session?.id) throw new Error('You cannot deactivate your own account.');
      const existing = this.one<StaffRow>('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL', p.id);
      if (!existing) throw new Error('Staff member not found.');
      if (existing.role === 'dev') throw new Error('The developer account cannot be removed here.');
      if (existing.role === 'admin') {
        const admins = this.one<{ c: number }>("SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND active = 1 AND deleted_at IS NULL")!.c;
        if (admins <= 1) throw new Error('You cannot remove the last active administrator.');
      }
      const now = nowIso();
      this.run('UPDATE users SET deleted_at = ?, active = 0, updated_at = ? WHERE id = ?', now, now, p.id);
      this.queue('users', p.id);
      audit(this.db, this.actor(), 'staff.delete', 'users', p.id, existing.name);
      return true;
    },

    'staff.setPin': (p: { id: string; pin: string }): true => {
      if (!/^\d{4,6}$/.test(p.pin)) throw new Error('PIN must be 4 to 6 digits.');
      this.run('UPDATE users SET pin_hash = ?, updated_at = ? WHERE id = ?', hashPin(p.pin), nowIso(), p.id);
      this.queue('users', p.id);
      audit(this.db, this.actor(), 'staff.setPin', 'users', p.id);
      return true;
    },

    // ---- Shifts ------------------------------------------------------------

    'shifts.current': (): ShiftRow | null =>
      this.one<ShiftRow>("SELECT * FROM shifts WHERE user_id = ? AND status = 'open' ORDER BY opened_at DESC LIMIT 1", this.session!.id) ?? null,

    'shifts.open': (p: { openingFloat: number }): ShiftRow => {
      const user = this.session!;
      const open = this.one<ShiftRow>("SELECT * FROM shifts WHERE user_id = ? AND status = 'open' LIMIT 1", user.id);
      if (open) throw new Error('You already have an open shift. Close it first.');
      if (!Number.isFinite(p.openingFloat) || p.openingFloat < 0) throw new Error('Enter a valid opening float.');
      const id = genId();
      this.run('INSERT INTO shifts(id, user_id, opened_at, opening_float, status) VALUES (?, ?, ?, ?, ?)', id, user.id, nowIso(), round2(p.openingFloat), 'open');
      audit(this.db, this.actor(), 'shift.open', 'shifts', id, `float ${formatNaira(p.openingFloat)}`);
      return this.one<ShiftRow>('SELECT * FROM shifts WHERE id = ?', id)!;
    },

    'shifts.close': (p: { countedCash: number; note?: string }): ShiftCloseResult => {
      const user = this.session!;
      const shift = this.one<ShiftRow>("SELECT * FROM shifts WHERE user_id = ? AND status = 'open' ORDER BY opened_at DESC LIMIT 1", user.id);
      if (!shift) throw new Error('There is no open shift to close.');
      if (!Number.isFinite(p.countedCash) || p.countedCash < 0) throw new Error('Enter the counted cash.');
      const now = nowIso();
      const sums = this.one<{ cash: number | null; noncash: number | null }>(
        `SELECT SUM(CASE WHEN sp.method = 'cash' THEN sp.amount ELSE 0 END) AS cash,
                SUM(CASE WHEN sp.method != 'cash' THEN sp.amount ELSE 0 END) AS noncash
         FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
         WHERE s.user_id = ? AND s.status = 'completed' AND s.created_at >= ?`,
        user.id, shift.opened_at,
      );
      const cashSales = round2(sums?.cash ?? 0);
      const nonCashSales = round2(sums?.noncash ?? 0);
      const exp = this.one<{ total: number | null }>(
        "SELECT SUM(amount) AS total FROM expenses WHERE user_id = ? AND method = 'cash' AND deleted_at IS NULL AND created_at >= ?",
        user.id, shift.opened_at,
      );
      const cashExpenses = round2(exp?.total ?? 0);
      const expectedCash = round2(shift.opening_float + cashSales - cashExpenses);
      const countedCash = round2(p.countedCash);
      this.run("UPDATE shifts SET closed_at = ?, counted_cash = ?, expected_cash = ?, note = ?, status = 'closed' WHERE id = ?",
        now, countedCash, expectedCash, p.note?.trim() || null, shift.id);
      audit(this.db, this.actor(), 'shift.close', 'shifts', shift.id, `expected ${formatNaira(expectedCash)} counted ${formatNaira(countedCash)}`);
      return {
        shift: { ...shift, closed_at: now, counted_cash: countedCash, expected_cash: expectedCash, note: p.note?.trim() || null, status: 'closed' },
        cashSales, nonCashSales, cashExpenses, expectedCash, difference: round2(countedCash - expectedCash),
      };
    },

    // ---- Staff shifts + attendance ------------------------------------------

    'shifts.board': (p: { from: string; to: string }): ShiftBoard => {
      const today = todayKey();
      const from = p?.from || todayKey(-6);
      const to = p?.to || today;
      const dateOk = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(new Date(`${d}T00:00:00`).getTime());
      if (!dateOk(from) || !dateOk(to)) throw new Error('Choose a start and end date.');
      if (from > to) throw new Error('The start date must be before the end date.');
      const [fromIso, toIso] = dayRange(from, to);
      const shiftSelect = `SELECT sh.*, COALESCE(u.name, '—') AS staff_name, COALESCE(u.role, '—') AS staff_role
        FROM staff_shifts sh LEFT JOIN users u ON u.id = sh.user_id`;
      const clockSelect = `SELECT c.*, COALESCE(u.name, '—') AS staff_name, COALESCE(u.role, '—') AS staff_role,
        sh.shift_date AS shift_date, sh.start_time AS start_time, sh.end_time AS end_time, COALESCE(sh.position, '') AS position
        FROM clock_records c LEFT JOIN users u ON u.id = c.user_id LEFT JOIN staff_shifts sh ON sh.id = c.shift_id`;
      const shifts = this.rows<StaffShiftWithMeta>(
        `${shiftSelect} WHERE sh.deleted_at IS NULL AND sh.shift_date BETWEEN ? AND ? ORDER BY sh.shift_date DESC, sh.start_time ASC, u.name`,
        from, to,
      );
      const records = this.rows<ClockRecordWithMeta>(
        `${clockSelect} WHERE c.deleted_at IS NULL AND (c.clock_in_at BETWEEN ? AND ? OR c.clock_out_at IS NULL) ORDER BY c.clock_in_at DESC LIMIT 1000`,
        fromIso, toIso,
      );
      const onDuty = this.rows<ClockRecordWithMeta>(
        `${clockSelect} WHERE c.deleted_at IS NULL AND c.clock_out_at IS NULL ORDER BY c.clock_in_at`,
      );
      // Staff without the shift assign right see only their own shifts and clock records.
      const session = this.session!;
      const seeAll = can(session.role, 'shifts.assign');
      const mine = <T extends { user_id: string }>(row: T) => seeAll || row.user_id === session.id;
      return {
        shifts: shifts.filter(mine), records: records.filter(mine), onDuty: onDuty.filter(mine),
        today, presets: this.shiftPresets(), adminNetwork: this.adminNetwork(),
      };
    },

    'shifts.save': (p: { id?: string; userId: string; date: string; startTime: string; endTime: string; position?: string; note?: string }): StaffShiftRow => {
      const actor = this.session!;
      const staff = this.one<{ id: string; name: string; role: Role; active: number }>(
        'SELECT id, name, role, active FROM users WHERE id = ? AND deleted_at IS NULL', String(p?.userId ?? ''),
      );
      if (!staff) throw new Error('Choose a staff member.');
      if (staff.role === 'dev') throw new Error('The developer account cannot get an assigned shift.');
      if (!staff.active) throw new Error('This staff account is disabled.');
      const date = String(p?.date ?? '').trim();
      const dateObj = new Date(`${date}T00:00:00`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(dateObj.getTime()) || localDateKey(dateObj) !== date) {
        throw new Error('Choose a valid shift date.');
      }
      const startTime = String(p?.startTime ?? '').trim();
      const endTime = String(p?.endTime ?? '').trim();
      const timeOk = /^([01]\d|2[0-3]):[0-5]\d$/;
      if (!timeOk.test(startTime) || !timeOk.test(endTime)) throw new Error('Enter a start time and an end time.');
      if (endTime <= startTime) throw new Error('The end time must be after the start time.');
      const position = String(p?.position ?? '').trim().slice(0, 60);
      const note = String(p?.note ?? '').trim().slice(0, 300);
      const now = nowIso();
      const id = p.id ?? genId();
      return this.db.transaction((): StaffShiftRow => {
        if (p.id) {
          const existing = this.one<StaffShiftRow>('SELECT * FROM staff_shifts WHERE id = ? AND deleted_at IS NULL', id);
          if (!existing) throw new Error('Shift not found.');
          const linked = this.one<{ c: number }>('SELECT COUNT(*) AS c FROM clock_records WHERE shift_id = ? AND deleted_at IS NULL', id)!.c;
          if (linked > 0 && (existing.user_id !== staff.id || existing.shift_date !== date)) {
            throw new Error('This shift already has clock records. Only the time, station and note can change.');
          }
        }
        const clash = this.one<StaffShiftRow>(
          `SELECT * FROM staff_shifts WHERE user_id = ? AND shift_date = ? AND status = 'scheduled' AND deleted_at IS NULL AND id != ?
             AND start_time < ? AND end_time > ? LIMIT 1`,
          staff.id, date, id, endTime, startTime,
        );
        if (clash) throw new Error(`${staff.name} already has a shift from ${clash.start_time} to ${clash.end_time} on this date.`);
        if (p.id) {
          this.run(
            'UPDATE staff_shifts SET user_id = ?, shift_date = ?, start_time = ?, end_time = ?, position = ?, note = ?, updated_at = ? WHERE id = ?',
            staff.id, date, startTime, endTime, position, note, now, id,
          );
        } else {
          this.run(
            `INSERT INTO staff_shifts(id, user_id, shift_date, start_time, end_time, position, note, status, assigned_by, assigned_by_name, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?)`,
            id, staff.id, date, startTime, endTime, position, note, actor.id, actor.name, now, now,
          );
        }
        this.queue('staff_shifts', id);
        audit(this.db, this.actor(), p.id ? 'shift.update' : 'shift.assign', 'staff_shifts', id,
          `${staff.name} ${date} ${startTime}-${endTime}${position ? ` (${position})` : ''}`);
        return this.lanShift(this.one<StaffShiftRow>('SELECT * FROM staff_shifts WHERE id = ?', id)!);
      })();
    },

    'shifts.assignMany': (p: { userId: string; dates: string[]; startTime: string; endTime: string; position?: string; note?: string }): ShiftAssignResult => {
      const actor = this.session!;
      const staff = this.one<{ id: string; name: string; role: Role; active: number }>(
        'SELECT id, name, role, active FROM users WHERE id = ? AND deleted_at IS NULL', String(p?.userId ?? ''),
      );
      if (!staff) throw new Error('Choose a staff member.');
      if (staff.role === 'dev') throw new Error('The developer account cannot get an assigned shift.');
      if (!staff.active) throw new Error('This staff account is disabled.');
      const startTime = String(p?.startTime ?? '').trim();
      const endTime = String(p?.endTime ?? '').trim();
      const timeOk = /^([01]\d|2[0-3]):[0-5]\d$/;
      if (!timeOk.test(startTime) || !timeOk.test(endTime)) throw new Error('Enter a start time and an end time.');
      if (endTime <= startTime) throw new Error('The end time must be after the start time.');
      const rawDates = Array.isArray(p?.dates) ? p.dates : [];
      const dates = [...new Set(rawDates.map((d) => String(d ?? '').trim()))].sort();
      if (dates.length === 0) throw new Error('Choose at least one date for the shift.');
      if (dates.length > 400) throw new Error('You can assign at most 400 dates at once.');
      for (const date of dates) {
        const obj = new Date(`${date}T00:00:00`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(obj.getTime()) || localDateKey(obj) !== date) {
          throw new Error(`The date ${date} is not valid.`);
        }
      }
      const position = String(p?.position ?? '').trim().slice(0, 60);
      const note = String(p?.note ?? '').trim().slice(0, 300);
      const now = nowIso();
      const result = this.db.transaction((): ShiftAssignResult => {
        const created: StaffShiftRow[] = [];
        const skipped: Array<{ date: string; reason: string }> = [];
        for (const date of dates) {
          const clash = this.one<StaffShiftRow>(
            `SELECT * FROM staff_shifts WHERE user_id = ? AND shift_date = ? AND status = 'scheduled' AND deleted_at IS NULL
               AND start_time < ? AND end_time > ? LIMIT 1`,
            staff.id, date, endTime, startTime,
          );
          if (clash) {
            const same = clash.start_time === startTime && clash.end_time === endTime;
            skipped.push({ date, reason: same ? 'This shift is already assigned.' : `Already has a shift from ${clash.start_time} to ${clash.end_time}.` });
            continue;
          }
          const id = genId();
          this.run(
            `INSERT INTO staff_shifts(id, user_id, shift_date, start_time, end_time, position, note, status, assigned_by, assigned_by_name, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?)`,
            id, staff.id, date, startTime, endTime, position, note, actor.id, actor.name, now, now,
          );
          this.queue('staff_shifts', id);
          created.push(this.one<StaffShiftRow>('SELECT * FROM staff_shifts WHERE id = ?', id)!);
        }
        audit(this.db, this.actor(), 'shift.assign', 'staff_shifts', null,
          `${staff.name} · ${created.length} shift${created.length === 1 ? '' : 's'} ${startTime}-${endTime}${position ? ` (${position})` : ''}${skipped.length ? ` · ${skipped.length} skipped` : ''}`);
        return { created: created.length, shifts: created, skipped };
      })();
      for (const shift of result.shifts) this.lanShift(shift);
      return result;
    },

    'shifts.savePresets': (p: { presets: ShiftPreset[] }): ShiftPreset[] => {
      const timeOk = /^([01]\d|2[0-3]):[0-5]\d$/;
      const raw = Array.isArray(p?.presets) ? p.presets : [];
      if (raw.length === 0) throw new Error('Keep at least one shift time.');
      if (raw.length > 8) throw new Error('You can set at most 8 shift times.');
      const out: ShiftPreset[] = [];
      const names = new Set<string>();
      const ids = new Set<string>();
      for (const item of raw) {
        const name = String(item?.name ?? '').trim().slice(0, 30);
        const startTime = String(item?.startTime ?? '').trim();
        const endTime = String(item?.endTime ?? '').trim();
        if (!name) throw new Error('Give every shift time a name.');
        if (names.has(name.toLowerCase())) throw new Error(`The shift time name "${name}" is used twice.`);
        if (!timeOk.test(startTime) || !timeOk.test(endTime)) throw new Error(`Set a start time and an end time for ${name}.`);
        if (endTime <= startTime) throw new Error(`The end time for ${name} must be after the start time.`);
        let id = String(item?.id ?? '').trim().slice(0, 40) || genId();
        if (ids.has(id)) id = genId();
        names.add(name.toLowerCase());
        ids.add(id);
        out.push({ id, name, startTime, endTime });
      }
      saveSettings(this.db, { shift_presets: JSON.stringify(out) });
      this.publishSettings(['shift_presets']);
      audit(this.db, this.actor(), 'shift.presets', 'settings', null, out.map((s) => `${s.name} ${s.startTime}-${s.endTime}`).join(', '));
      return out;
    },

    'shifts.cancel': (p: { id: string }): true => {
      const shift = this.one<StaffShiftRow>('SELECT * FROM staff_shifts WHERE id = ? AND deleted_at IS NULL', p.id);
      if (!shift) throw new Error('Shift not found.');
      if (shift.status === 'cancelled') throw new Error('This shift is already cancelled.');
      const open = this.one<{ id: string }>(
        'SELECT id FROM clock_records WHERE shift_id = ? AND clock_out_at IS NULL AND deleted_at IS NULL LIMIT 1', p.id,
      );
      if (open) throw new Error('This staff member is on duty for this shift. They must clock out first.');
      const now = nowIso();
      this.run("UPDATE staff_shifts SET status = 'cancelled', deleted_at = ?, updated_at = ? WHERE id = ?", now, now, p.id);
      this.queue('staff_shifts', p.id);
      const name = this.one<{ name: string }>('SELECT name FROM users WHERE id = ?', shift.user_id)?.name ?? '—';
      audit(this.db, this.actor(), 'shift.cancel', 'staff_shifts', p.id, `${name} ${shift.shift_date} ${shift.start_time}-${shift.end_time}`);
      const cancelled = this.one<StaffShiftRow>('SELECT * FROM staff_shifts WHERE id = ?', p.id);
      if (cancelled) this.lanShift(cancelled);
      return true;
    },

    'attendance.clockIn': (p: { note?: string }): { record: ClockRecordRow; shift: StaffShiftRow | null } => {
      const user = this.session!;
      this.assertAdminNetwork('clock in');
      const open = this.openClockRecord(user.id);
      if (open) {
        const since = new Date(open.clock_in_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        throw new Error(`You are already clocked in since ${since}. Clock out first.`);
      }
      const today = todayKey();
      const shifts = this.rows<StaffShiftRow>(
        "SELECT * FROM staff_shifts WHERE user_id = ? AND shift_date = ? AND status = 'scheduled' AND deleted_at IS NULL ORDER BY start_time",
        user.id, today,
      );
      const d = new Date();
      const mins = d.getHours() * 60 + d.getMinutes();
      const toMins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
      const shift = shifts.find((s) => mins >= toMins(s.start_time) && mins <= toMins(s.end_time)) ?? shifts[0] ?? null;
      const isOwner = user.role === 'admin' || user.role === 'manager' || user.role === 'dev';
      if (!shift && !isOwner) throw new Error('You have no shift assigned for today. Ask your manager or administrator to assign a shift.');
      const now = nowIso();
      const id = genId();
      const note = String(p?.note ?? '').trim().slice(0, 200);
      this.run(
        'INSERT INTO clock_records(id, user_id, shift_id, clock_in_at, clock_in_note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id, user.id, shift?.id ?? null, now, note, now, now,
      );
      this.queue('clock_records', id);
      audit(this.db, this.actor(), 'attendance.clockIn', 'clock_records', id,
        `${user.name}${shift ? ` · ${shift.position || 'Shift'} ${shift.start_time}-${shift.end_time}` : ' · no assigned shift'}`);
      const record = this.one<ClockRecordRow>('SELECT * FROM clock_records WHERE id = ?', id)!;
      this.lanClock(record);
      return { record, shift };
    },

    'attendance.clockOut': (p: { note?: string }): { record: ClockRecordRow; minutes: number } => {
      const user = this.session!;
      this.assertAdminNetwork('clock out');
      const open = this.openClockRecord(user.id);
      if (!open) throw new Error('You are not clocked in.');
      const now = nowIso();
      const note = String(p?.note ?? '').trim().slice(0, 200);
      this.run('UPDATE clock_records SET clock_out_at = ?, clock_out_note = ?, updated_at = ? WHERE id = ?', now, note, now, open.id);
      this.queue('clock_records', open.id);
      const minutes = Math.max(0, Math.round((Date.parse(now) - Date.parse(open.clock_in_at)) / 60_000));
      audit(this.db, this.actor(), 'attendance.clockOut', 'clock_records', open.id, `${user.name} · ${minutes} min`);
      const record = this.one<ClockRecordRow>('SELECT * FROM clock_records WHERE id = ?', open.id)!;
      this.lanClock(record);
      return { record, minutes };
    },

    // ---- Sync --------------------------------------------------------------

    'sync.status': () => this.ctx.sync().status(),

    'sync.now': async () => await this.ctx.sync().syncNow(),

    'sync.test': async (): Promise<{ ok: boolean; message: string }> => {
      const url = (process.env.VRX_SUPABASE_URL || '').trim().replace(/\/$/, '');
      const key = (process.env.VRX_SUPABASE_ANON_KEY || '').trim();
      if (!url || !key) return { ok: false, message: 'Set VRX_SUPABASE_URL and VRX_SUPABASE_ANON_KEY in apps/desktop/.env, then restart the app.' };
      if (!/^https?:\/\//.test(url)) return { ok: false, message: 'The URL must start with https://' };
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 6000);
        const res = await fetch(`${url.replace(/\/$/, '')}/auth/v1/health`, { headers: { apikey: key }, signal: ctrl.signal });
        clearTimeout(timer);
        return res.ok ? { ok: true, message: 'Connected to Supabase.' } : { ok: false, message: `Server replied with HTTP ${res.status}.` };
      } catch (e) {
        return { ok: false, message: e instanceof Error ? `Could not reach the server: ${e.message}` : 'Could not reach the server.' };
      }
    },

    'audit.list': (p: { limit?: number }): import('../shared/types').AuditRow[] =>
      this.rows("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?", Math.min(Math.max(p?.limit ?? 200, 1), 1000)),

    // ---- Backup ------------------------------------------------------------

    'backup.create': (): BackupInfo => this.createBackup(),

    'backup.export': async (): Promise<BackupInfo | null> => {
      const info = this.createBackup();
      const target = await this.ctx.pickSavePath(info.name);
      if (!target) return null;
      const { copyFileSync, statSync } = await import('node:fs');
      copyFileSync(info.path, target);
      const st = statSync(target);
      audit(this.db, this.actor(), 'backup.export', 'database', null, target);
      return { ...info, path: target, size: st.size, mtime: st.mtime.toISOString() };
    },

    'backup.restorePick': async (): Promise<{ restored: boolean; message: string }> => {
      const path = await this.ctx.pickOpenPath();
      if (!path) return { restored: false, message: 'No file chosen.' };
      return await this.restoreBackup(path);
    },

    'backup.restorePath': async (p: { path: string }): Promise<{ restored: boolean; message: string }> => this.restoreBackup(p.path),

    'backup.list': (): BackupInfo[] => this.listBackups(),

    // ---- Offline data transfer file (JSON) ---------------------------------

    'transfer.export': async (): Promise<{ path: string; rows: number; prescriptions: number; bytes: number } | null> => {
      const bundle = buildTransferBundle(this.db, 'desktop');
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
      const target = await this.ctx.pickSaveJsonPath(`vitarx-pharmacy-data-${stamp}.json`);
      if (!target) return null;
      const { writeFileSync, statSync } = await import('node:fs');
      writeFileSync(target, JSON.stringify(bundle), 'utf8');
      let rows = 0;
      let prescriptions = 0;
      for (const list of Object.values(bundle.prescriptions)) {
        if (list && list.length > 0) { prescriptions++; rows += list.length; }
      }
      const st = statSync(target);
      audit(this.db, this.actor(), 'transfer.export', 'data', null, `${rows} rows -> ${target}`);
      return { path: target, rows, prescriptions, bytes: st.size };
    },

    'transfer.importPick': async (): Promise<{ cancelled: boolean; message: string; prescriptions: number; rows: number; changed: number }> => {
      const path = await this.ctx.pickOpenJsonPath();
      if (!path) return { cancelled: true, message: 'No file chosen.', prescriptions: 0, rows: 0, changed: 0 };
      const { readFileSync } = await import('node:fs');
      const text = readFileSync(path, 'utf8');
      const bundle = parseTransferBundle(text);
      const res = importTransferBundle(this.db, bundle);
      audit(this.db, this.actor(), 'transfer.import', 'data', null, `${res.changed} changed of ${res.rows} rows from ${path}`);
      this.ctx.emit('data:changed', { entity: 'transfer' });
      return {
        cancelled: false,
        message: `Imported ${res.changed} changed rows from ${res.rows} rows in the file. The data is saved and will sync to connected devices.`,
        prescriptions: res.prescriptions,
        rows: res.rows,
        changed: res.changed,
      };
    },

    // ---- License -----------------------------------------------------------

    'update.status': (): UpdateStatus => {
      if (!this.ctx.updates) throw new Error('Update service is not ready yet.');
      return this.ctx.updates().status();
    },
    'update.check': async (): Promise<UpdateStatus> => {
      if (!this.ctx.updates) throw new Error('Update service is not ready yet.');
      return await this.ctx.updates().check();
    },
    'update.download': async (): Promise<UpdateStatus> => {
      if (!this.ctx.updates) throw new Error('Update service is not ready yet.');
      return await this.ctx.updates().download();
    },
    'update.install': async (): Promise<{ ok: boolean; message: string }> => {
      if (!this.ctx.updates) throw new Error('Update service is not ready yet.');
      const actor = this.actor();
      audit(this.db, actor, 'update.install', 'app', null, `v${this.ctx.updates().status().latestVersion ?? ''}`);
      return await this.ctx.updates().install();
    },
    'license.status': () => this.ctx.getLicense().status(),

    'license.activate': (p: { code: string }): import('@vitarx/core/license').LicenseStatus => {
      const status = this.ctx.getLicense().activate(p.code, this.actor(), 'code');
      audit(this.db, this.actor(), 'license.activate.code', 'licenses', null, `expires ${status.expiresAt}`);
      return status;
    },

    'license.plans': async () => await this.ctx.getLicense().plans(),

    'license.startPayment': async (p: { months: number }) => {
      const res = await this.ctx.getLicense().startPayment(p.months);
      audit(this.db, this.actor(), 'license.payment.start', 'license_payments', null, `${p.months} month(s), ${res.currency} ${res.amount}, ref ${res.tx_ref}`);
      return res;
    },

    'license.verifyPayment': async (p: { tx_ref: string }) => {
      const res = await this.ctx.getLicense().verifyPayment(p.tx_ref, this.actor());
      if (res.paid) audit(this.db, this.actor(), 'license.payment.verify', 'license_payments', null, `ref ${p.tx_ref}, until ${res.status?.expiresAt ?? '—'}`);
      return res;
    },

    'license.savePlans': async (p: { plans: import('../shared/types').LicensePlan[] }) => {
      if (this.session?.role !== 'dev') throw new Error('Only the developer account can change subscription prices.');
      const saved = await this.ctx.getLicense().savePlans(p.plans);
      audit(this.db, this.actor(), 'license.plans.save', 'license_plans', null, saved.map((x) => `${x.months}m=${x.price_ngn}`).join(', '));
      return saved;
    },

    // Developer only: add, edit and remove pharmacy subscriptions in the cloud.
    'license.subscriptions': async () => {
      if (this.session?.role !== 'dev') throw new Error('Only the developer account can manage subscriptions.');
      return await this.ctx.getLicense().subscriptions();
    },

    'license.saveSubscription': async (p: import('../shared/types').SubscriptionInput) => {
      if (this.session?.role !== 'dev') throw new Error('Only the developer account can manage subscriptions.');
      const row = await this.ctx.getLicense().saveSubscription(p);
      audit(this.db, this.actor(), p.id ? 'license.subscription.update' : 'license.subscription.create', 'subscriptions', row.id, `${row.name}, until ${row.expires_at ?? '—'}`);
      return row;
    },

    'license.deleteSubscription': async (p: { id: string }) => {
      if (this.session?.role !== 'dev') throw new Error('Only the developer account can manage subscriptions.');
      const res = await this.ctx.getLicense().deleteSubscription(p.id);
      audit(this.db, this.actor(), 'license.subscription.delete', 'subscriptions', p.id, res.message);
      return res;
    },

    // ---- Settings ----------------------------------------------------------

    'settings.get': (): SettingsType => this.visibleSettings(),

    // ---- Developer tools (never logged in the audit trail) ------------------

    'dev.sql': (p: { sql: string }): { rows?: unknown[]; changes?: number } => {
      if (this.session?.role !== 'dev') throw new Error('Only the developer account can use this tool.');
      const sql = String(p?.sql ?? '').trim();
      if (!sql) throw new Error('Enter a SQL statement.');
      const stmt = this.db.prepare(sql);
      if (/^(select|pragma|with|explain)/i.test(sql)) {
        return { rows: stmt.all() as unknown[] };
      }
      const res = stmt.run();
      return { changes: Number(res.changes) };
    },

    'settings.save': (p: Record<string, unknown>): SettingsType => {
      const allowed = new Set(Object.keys(getSettings(this.db)));
      const patch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(p)) {
        if (!allowed.has(k) || k === 'device_id' || k === 'trial_seeded') continue;
        // Cloud connection values come from the .env file; ignore any attempt to save them in settings.
        if (['sync_url', 'sync_anon_key', 'sync_enabled', 'tenant_id'].includes(k)) continue;
        patch[k] = v;
      }
      if ('vat_rate' in patch) {
        const n = Number(patch.vat_rate);
        if (!Number.isFinite(n) || n < 0 || n > 50) throw new Error('VAT rate must be between 0 and 50.');
        patch.vat_rate = n;
      }
      if ('cashback_rate' in patch) {
        const n = Number(patch.cashback_rate);
        if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error('Cashback rate must be between 0 and 100.');
        patch.cashback_rate = n;
      }
      if ('cashback_min_redeem' in patch) {
        const n = Number(patch.cashback_min_redeem);
        if (!Number.isFinite(n) || n < 0) throw new Error('Minimum redemption cannot be negative.');
        patch.cashback_min_redeem = n;
      }
      if ('theme' in patch && !['light', 'dark', 'auto'].includes(String(patch.theme))) throw new Error('Theme must be light, dark or auto.');
      if ('manager_pin' in patch) {
        const raw = String(patch.manager_pin ?? '').trim();
        patch.manager_pin = raw ? hashPin(raw) : '';
      }
      const updated = saveSettings(this.db, patch);
      this.publishSettings(Object.keys(patch));
      this.ctx.emit('data:changed', { entity: 'settings' });
      audit(this.db, this.actor(), 'settings.save', 'settings', null, Object.keys(patch).join(', '));
      if ('license_public_key' in patch || 'sync_enabled' in patch) this.ctx.emit('license:changed', this.ctx.getLicense().status());
      return this.visibleSettings();
    },
  };

  // -------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------

  private queue(table: string, id: string): void {
    outbox(this.db, table, id);
  }

  /** Share changed settings with desktop peers on the Wi-Fi network. Best effort. */
  private publishSettings(keys: string[]): void {
    const idList = keys.filter((k) => isSyncedSettingKey(k));
    if (idList.length === 0) return;
    try {
      const rows = this.rows<{ id: string; value: string; updated_at: string }>(
        `SELECT id, value, updated_at FROM settings WHERE id IN (${idList.map(() => '?').join(',')})`,
        ...idList,
      );
      this.ctx.lanChat().publishSettings(rows);
    } catch { /* LAN sharing is best effort */ }
  }

  private setTableStatus(id: string, status: PrescriptionRow['status'], now = nowIso()): void {
    this.run('UPDATE prescriptions SET status = ?, updated_at = ? WHERE id = ?', status, now, id);
    this.queue('prescriptions', id);
  }

  private saveRecipe(productId: string, items: Array<{ itemId: string; qty: number }>): void {
    const now = nowIso();
    const old = this.rows<RecipeRow>('SELECT * FROM recipes WHERE product_id = ? AND deleted_at IS NULL', productId);
    for (const r of old) {
      this.run('UPDATE recipes SET deleted_at = ?, updated_at = ? WHERE id = ?', now, now, r.id);
      this.queue('recipes', r.id);
    }
    for (const it of items) {
      if (!it.itemId || !Number.isFinite(it.qty) || it.qty <= 0) continue;
      const id = genId();
      this.run('INSERT INTO recipes(id, product_id, item_id, qty, updated_at) VALUES (?, ?, ?, ?, ?)', id, productId, it.itemId, it.qty, now);
      this.queue('recipes', id);
    }
  }

  /** Apply a signed quantity change to stock and write a movement row. */
  private moveStock(itemId: string, signedQty: number, type: string, reason: string, ref: string | null, userId: string | null, now: string): void {
    const item = this.one<InventoryItemRow>('SELECT * FROM inventory_items WHERE id = ? AND deleted_at IS NULL', itemId);
    if (!item) return;
    this.run('UPDATE inventory_items SET qty = ?, updated_at = ? WHERE id = ?', round2(item.qty + signedQty), now, itemId);
    this.queue('inventory_items', itemId);
    this.lanQueue.items.add(itemId);
    const userName = userId ? this.one<{ name: string }>('SELECT name FROM users WHERE id = ?', userId)?.name ?? '' : '';
    const area = item.area || 'Dispensing';
    if (type === 'sale' || type === 'refund') {
      this.movement(itemId, type, signedQty, reason, ref, userId, now, false, area, '');
    } else {
      this.movement(itemId, type, signedQty, reason, ref, userId, now, false, area, userName);
    }
  }

  private movement(itemId: string, type: string, qty: number, reason: string, ref: string | null, userId: string | null, now: string, queueItem = true, area = '', usedBy = ''): void {
    const id = genId();
    this.run('INSERT INTO stock_movements(id, item_id, type, qty, reason, ref, user_id, area, used_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, itemId, type, round2(qty), reason, ref, userId, area, usedBy, now, now);
    this.queue('stock_movements', id);
    this.lanQueue.movements.add(id);
    this.lanQueue.items.add(itemId);
    if (queueItem) this.queue('inventory_items', itemId);
  }

  /** Share a shift change with desktop peers on the Wi-Fi network. Best effort. */
  private lanShift(row: StaffShiftRow): StaffShiftRow {
    try { this.ctx.lanChat().publishShift(row); } catch { /* LAN sharing is best effort */ }
    return row;
  }

  /** Share a clock record with desktop peers on the Wi-Fi network. Best effort. */
  private lanClock(row: ClockRecordRow): ClockRecordRow {
    try { this.ctx.lanChat().publishClockRecord(row); } catch { /* LAN sharing is best effort */ }
    return row;
  }

  /** Send every stock row changed by the finished action to the other devices on the LAN. */
  private flushLanInventory(): void {
    if (this.lanQueue.items.size === 0 && this.lanQueue.movements.size === 0) return;
    try {
      const lan = this.ctx.lanChat();
      for (const id of this.lanQueue.items) {
        const row = this.one<InventoryItemRow>('SELECT * FROM inventory_items WHERE id = ?', id);
        if (row) lan.publishInventoryItem(row);
      }
      for (const id of this.lanQueue.movements) {
        const row = this.one<StockMovementRow>('SELECT * FROM stock_movements WHERE id = ?', id);
        if (row) lan.publishInventoryMovement(row);
      }
    } catch { /* LAN sharing is best effort; local data is already saved */ }
  }

  /**
   * Stock left for every product that is linked to stock. A direct link gives one unit per
   * sale; a recipe gives whole portions until its limiting ingredient runs out.
   */
  private productStock(): ProductStock[] {
    const items = new Map(this.rows<InventoryItemRow>('SELECT * FROM inventory_items WHERE deleted_at IS NULL').map((i) => [i.id, i]));
    const products = this.rows<{ id: string; stock_item_id: string | null }>('SELECT id, stock_item_id FROM products WHERE deleted_at IS NULL');
    const recipes = this.rows<RecipeRow>('SELECT * FROM recipes WHERE deleted_at IS NULL');
    const byProduct = new Map<string, RecipeRow[]>();
    for (const r of recipes) {
      const list = byProduct.get(r.product_id) ?? [];
      list.push(r);
      byProduct.set(r.product_id, list);
    }
    const out: ProductStock[] = [];
    for (const p of products) {
      let left = Infinity;
      let itemName = '';
      let unit = '';
      const direct = p.stock_item_id ? items.get(p.stock_item_id) : undefined;
      if (direct && direct.qty < left) {
        left = direct.qty;
        itemName = direct.name;
        unit = direct.unit;
      }
      for (const r of byProduct.get(p.id) ?? []) {
        const it = items.get(r.item_id);
        if (!it || r.qty <= 0) continue;
        const portions = Math.floor((it.qty + 1e-9) / r.qty);
        if (portions < left) {
          left = portions;
          itemName = it.name;
          unit = it.unit;
        }
      }
      if (Number.isFinite(left)) out.push({ productId: p.id, left: Math.max(0, round2(left)), itemName, unit });
    }
    return out;
  }

  /** Low-stock items in the areas a role uses (for dashboard alerts). */
  private lowStockAlerts(role: string): InventoryItemRow[] {
    return this.rows<InventoryItemRow>('SELECT * FROM inventory_items WHERE deleted_at IS NULL AND qty <= low_stock ORDER BY qty')
      .filter((i) => roleUsesArea(role, i.area));
  }

  private salesList(p: { from?: string; to?: string; status?: string; userId?: string; excludeDev?: boolean }): SaleWithMeta[] {
    const [from, to] = dayRange(p.from, p.to);
    const where = ['s.deleted_at IS NULL', 's.created_at BETWEEN ? AND ?'];
    const params: unknown[] = [from, to];
    if (p.status && p.status !== 'all') {
      where.push('s.status = ?');
      params.push(p.status);
    }
    if (p.userId) {
      where.push('s.user_id = ?');
      params.push(p.userId);
    }
    if (p.excludeDev) {
      where.push("(s.user_id IS NULL OR s.user_id NOT IN (SELECT id FROM users WHERE role = 'dev'))");
    }
    return this.rows<SaleWithMeta>(
      `SELECT s.*, COALESCE(u.name, '—') AS cashier_name, c.name AS patient_name
       FROM sales s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN patients c ON c.id = s.patient_id
       WHERE ${where.join(' AND ')} ORDER BY s.created_at DESC LIMIT 500`,
      ...params,
    );
  }

  private topPatients(): TopPatient[] {
    return this.rows<TopPatient>(
      `SELECT c.*, SUM(s.total) AS totalSpent, COUNT(s.id) AS visits
       FROM patients c JOIN sales s ON s.patient_id = c.id AND s.status = 'completed' AND s.deleted_at IS NULL
       WHERE c.deleted_at IS NULL GROUP BY c.id ORDER BY totalSpent DESC LIMIT 10`,
    );
  }

  /** Cashier dashboard: only this cashier's own sales, own shift and floor information. */
  private cashierDashboard(): DashboardSummary {
    const userId = this.session!.id;
    const [from, to] = dayRange(todayKey(), todayKey());
    const t = this.one<{ total: number | null; orders: number; cb: number | null }>(
      "SELECT SUM(total) AS total, COUNT(*) AS orders, SUM(cashback_earned) AS cb FROM sales WHERE status = 'completed' AND user_id = ? AND created_at BETWEEN ? AND ?",
      userId, from, to,
    );
    const pays = this.one<{ cash: number | null; noncash: number | null }>(
      `SELECT SUM(CASE WHEN sp.method = 'cash' THEN sp.amount ELSE 0 END) AS cash,
              SUM(CASE WHEN sp.method != 'cash' THEN sp.amount ELSE 0 END) AS noncash
       FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
       WHERE s.user_id = ? AND s.status = 'completed' AND s.created_at BETWEEN ? AND ?`,
      userId, from, to,
    );
    const week: Array<{ date: string; total: number }> = [];
    for (let i = 6; i >= 0; i--) {
      const key = todayKey(-i);
      const [f, e] = dayRange(key, key);
      const row = this.one<{ total: number | null }>(
        "SELECT SUM(total) AS total FROM sales WHERE status = 'completed' AND user_id = ? AND created_at BETWEEN ? AND ?",
        userId, f, e,
      );
      week.push({ date: key, total: round2(row?.total ?? 0) });
    }
    const recentSales = this.rows<SaleWithMeta>(
      `SELECT s.*, COALESCE(u.name, '—') AS cashier_name, c.name AS patient_name
       FROM sales s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN patients c ON c.id = s.patient_id
       WHERE s.deleted_at IS NULL AND s.user_id = ? ORDER BY s.created_at DESC LIMIT 6`,
      userId,
    );
    const shift = this.one<ShiftRow>("SELECT * FROM shifts WHERE user_id = ? AND status = 'open' ORDER BY opened_at DESC LIMIT 1", userId) ?? null;
    const heldCount = this.one<{ c: number }>('SELECT COUNT(*) AS c FROM held_orders WHERE user_id = ?', userId)!.c;
    const readyKot = this.one<{ c: number }>("SELECT COUNT(*) AS c FROM kot WHERE status = 'ready'")!.c;
    return {
      kind: 'cashier',
      today: {
        total: round2(t?.total ?? 0),
        orders: t?.orders ?? 0,
        cashbackIssued: round2(t?.cb ?? 0),
        avgTicket: t && t.orders > 0 ? round2((t.total ?? 0) / t.orders) : 0,
        cashSales: round2(pays?.cash ?? 0),
        nonCashSales: round2(pays?.noncash ?? 0),
      },
      week,
      recentSales,
      shift,
      heldCount,
      readyKot,
      prescriptions: this.tableCounts(),
      lowStockAlerts: this.lowStockAlerts('cashier'),
      myAttendance: this.myAttendance(),
    };
  }

  /** Storekeeper / dispensing dashboard: floor and dispensing state only. No money information. */
  private staffDashboard(): DashboardSummary {
    return {
      kind: 'staff',
      prescriptions: this.tableCounts(),
      kot: this.kotCounts(),
      lowStockAlerts: this.lowStockAlerts(this.session!.role),
      myAttendance: this.myAttendance(),
    };
  }

  /** Live dispensing queue counts. Cancelled tickets never count. */
  private kotCounts(): { pending: number; preparing: number; ready: number } {
    const kot = this.one<{ pending: number | null; preparing: number | null; ready: number | null }>(
      `SELECT SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
              SUM(CASE WHEN status = 'preparing' THEN 1 ELSE 0 END) AS preparing,
              SUM(CASE WHEN status = 'ready' THEN 1 ELSE 0 END) AS ready
       FROM kot`,
    );
    return { pending: kot?.pending ?? 0, preparing: kot?.preparing ?? 0, ready: kot?.ready ?? 0 };
  }

  // -------------------------------------------------------------------------
  // Staff shifts + clock in / out helpers
  // -------------------------------------------------------------------------

  private openClockRecord(userId: string): ClockRecordRow | null {
    return this.one<ClockRecordRow>(
      'SELECT * FROM clock_records WHERE user_id = ? AND clock_out_at IS NULL AND deleted_at IS NULL ORDER BY clock_in_at DESC LIMIT 1',
      userId,
    ) ?? null;
  }

  /** Saved shift time presets (Morning, Afternoon, Evening…). */
  private shiftPresets(): ShiftPreset[] {
    return parseShiftPresets(getSettings(this.db).shift_presets);
  }

  /**
   * True when this device is on the same Wi-Fi network as the admin dashboard.
   * An admin, manager or developer at this device is the admin dashboard itself.
   * Other roles need a desktop with an admin, manager or developer signed in on the same network.
   */
  private adminNetwork(): AdminNetworkStatus {
    const s = this.session;
    if (!s) return { online: false, deviceName: null };
    if (s.role === 'admin' || s.role === 'manager' || s.role === 'dev') {
      return { online: true, deviceName: getSettings(this.db).device_name || 'This admin dashboard' };
    }
    let peers: ChatPeer[] = [];
    try { peers = this.ctx.lanChat().peers(); } catch { peers = []; }
    const admin = peers.find((p) => p.role === 'admin' || p.role === 'manager' || p.role === 'dev');
    return admin
      ? { online: true, deviceName: admin.deviceName || admin.userName || 'Admin dashboard' }
      : { online: false, deviceName: null };
  }

  private assertAdminNetwork(action: string): void {
    if (this.adminNetwork().online) return;
    throw new Error(`You must be on the same Wi-Fi network as the admin dashboard to ${action}. Connect to the pharmacy Wi-Fi and try again.`);
  }

  /** Own assigned shifts and clock records for the signed-in staff member. */
  private myAttendance(): MyAttendance {
    const userId = this.session!.id;
    const today = todayKey();
    const todayShifts = this.rows<StaffShiftRow>(
      "SELECT * FROM staff_shifts WHERE user_id = ? AND shift_date = ? AND status = 'scheduled' AND deleted_at IS NULL ORDER BY start_time",
      userId, today,
    );
    const upcoming = this.rows<StaffShiftRow>(
      "SELECT * FROM staff_shifts WHERE user_id = ? AND shift_date >= ? AND status = 'scheduled' AND deleted_at IS NULL ORDER BY shift_date, start_time LIMIT 200",
      userId, today,
    );
    const current = this.openClockRecord(userId);
    const [from, to] = dayRange(today, today);
    const todayRecords = this.rows<ClockRecordRow>(
      'SELECT * FROM clock_records WHERE user_id = ? AND deleted_at IS NULL AND clock_in_at BETWEEN ? AND ? ORDER BY clock_in_at DESC',
      userId, from, to,
    );
    if (current && !todayRecords.some((r) => r.id === current.id)) todayRecords.unshift(current);
    const net = this.adminNetwork();
    return { today, todayShifts, upcoming, current, todayRecords, onAdminNetwork: net.online, adminDeviceName: net.deviceName };
  }

  private businessAttendance(): BusinessAttendance {
    const today = todayKey();
    const [from, to] = dayRange(today, today);
    const shiftSelect = `SELECT sh.*, COALESCE(u.name, '—') AS staff_name, COALESCE(u.role, '—') AS staff_role
      FROM staff_shifts sh LEFT JOIN users u ON u.id = sh.user_id`;
    const clockSelect = `SELECT c.*, COALESCE(u.name, '—') AS staff_name, COALESCE(u.role, '—') AS staff_role,
      sh.shift_date AS shift_date, sh.start_time AS start_time, sh.end_time AS end_time, COALESCE(sh.position, '') AS position
      FROM clock_records c LEFT JOIN users u ON u.id = c.user_id LEFT JOIN staff_shifts sh ON sh.id = c.shift_id`;
    const todayShifts = this.rows<StaffShiftWithMeta>(
      `${shiftSelect} WHERE sh.deleted_at IS NULL AND sh.status = 'scheduled' AND sh.shift_date = ? ORDER BY sh.start_time, u.name`, today,
    );
    const todayRecords = this.rows<ClockRecordWithMeta>(
      `${clockSelect} WHERE c.deleted_at IS NULL AND (c.clock_in_at BETWEEN ? AND ? OR c.clock_out_at IS NULL) ORDER BY c.clock_in_at DESC LIMIT 200`,
      from, to,
    );
    const onDuty = this.rows<ClockRecordWithMeta>(
      `${clockSelect} WHERE c.deleted_at IS NULL AND c.clock_out_at IS NULL ORDER BY c.clock_in_at`,
    );
    const nextShifts = this.rows<StaffShiftWithMeta>(
      `${shiftSelect} WHERE sh.deleted_at IS NULL AND sh.status = 'scheduled' AND sh.shift_date > ? AND sh.shift_date <= ? ORDER BY sh.shift_date, sh.start_time LIMIT 20`,
      today, todayKey(7),
    );
    return { today, todayShifts, onDuty, todayRecords, nextShifts };
  }

  private tableCounts(): { pending: number; dispensing: number; dispensed: number; cancelled: number } {
    const row = this.one<{ pending: number | null; dispensing: number | null; dispensed: number | null; cancelled: number | null }>(
      `SELECT COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending,
              COALESCE(SUM(CASE WHEN status = 'dispensing' THEN 1 ELSE 0 END), 0) AS dispensing,
              COALESCE(SUM(CASE WHEN status = 'dispensed' THEN 1 ELSE 0 END), 0) AS dispensed,
              COALESCE(SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END), 0) AS cancelled
       FROM prescriptions WHERE deleted_at IS NULL`,
    );
    return { pending: row?.pending ?? 0, dispensing: row?.dispensing ?? 0, dispensed: row?.dispensed ?? 0, cancelled: row?.cancelled ?? 0 };
  }

  private reverseSale(id: string, reason: string, pin: string, next: 'voided' | 'refunded'): SaleRow {
    if (!reason.trim()) throw new Error('Enter a reason.');
    if (!this.checkManagerPin(pin)) throw new Error('Manager authorization failed. Check the PIN.');
    const user = this.session!;
    const result = this.db.transaction((): SaleRow => {
      const now = nowIso();
      const sale = this.one<SaleRow>('SELECT * FROM sales WHERE id = ? AND deleted_at IS NULL', id);
      if (!sale) throw new Error('Sale not found.');
      if (sale.status !== 'completed') throw new Error(`This sale is already ${sale.status}.`);
      const items = this.rows<SaleItemRow>('SELECT * FROM sale_items WHERE sale_id = ? AND deleted_at IS NULL', id);

      // Restore stock for linked items and recipe ingredients.
      for (const it of items) {
        const prod = this.one<ProductRow>('SELECT * FROM products WHERE id = ?', it.product_id);
        if (prod?.stock_item_id) this.moveStock(prod.stock_item_id, it.qty, 'refund', `${next} ${sale.receipt_no}`, sale.id, user.id, now);
        const recipes = this.rows<RecipeRow>('SELECT * FROM recipes WHERE product_id = ? AND deleted_at IS NULL', it.product_id);
        for (const r of recipes) this.moveStock(r.item_id, round2(r.qty * it.qty), 'refund', `${next} ${sale.receipt_no}`, sale.id, user.id, now);
      }

      const note = `${sale.note ? sale.note + ' ' : ''}[${next} by ${this.session!.name}: ${reason.trim()}]`;
      this.run('UPDATE sales SET status = ?, note = ?, updated_at = ? WHERE id = ?', next, note, now, id);
      this.queue('sales', id);
      const openKots = this.rows<{ id: string }>("SELECT id FROM kot WHERE sale_id = ? AND status NOT IN ('served','cancelled')", id);
      for (const k of openKots) {
        this.run("UPDATE kot SET status = 'cancelled', updated_at = ? WHERE id = ?", now, k.id);
        this.queue('kot', k.id);
      }
      audit(this.db, this.actor(), next === 'voided' ? 'sale.void' : 'sale.refund', 'sales', id, `${sale.receipt_no}: ${reason.trim()} (manager PIN approved)`);
      return { ...sale, status: next, note, updated_at: now };
    })();
    this.ctx.emit('data:changed', { entity: 'sales' });
    return result;
  }

  // -------------------------------------------------------------------------
  // Reports
  // -------------------------------------------------------------------------

  private runReport(kind: ReportKind, fromDate: string, toDate: string): ReportResult {
    const [from, to] = dayRange(fromDate, toDate);
    const money = (rows: Array<Array<string | number>>, idx: number) =>
      rows.reduce((a, r) => a + Number(r[idx] ?? 0), 0);

    // Completed, not deleted sales in the chosen period. Developer sales never count in reports.
    const DONE = "s.status = 'completed' AND s.deleted_at IS NULL AND s.created_at BETWEEN ? AND ?";
    const NOT_DEV = "(s.user_id NOT IN (SELECT id FROM users WHERE role = 'dev'))";
    const dt = (iso: string): string => {
      const d = new Date(iso);
      const p = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    };
    const orderLabel = (t: string): string => ({ walk_in: 'Walk-in', prescription: 'Prescription', delivery: 'Delivery' } as Record<string, string>)[t] ?? t.replace(/_/g, ' ');
    const roleLabel = (r: string): string => ({ admin: 'Administrator', manager: 'Manager', cashier: 'Cashier', storekeeper: 'Storekeeper', pharmacist: 'Pharmacist' } as Record<string, string>)[r] ?? '—';

    switch (kind) {
      case 'transactions': {
        const data = this.rows<{
          created_at: string; receipt_no: string; order_type: string; table_name: string; patient_name: string;
          staff_name: string; staff_role: string; items: string; payments: string;
          subtotal: number; discount: number; vat: number; cashback_earned: number; total: number;
        }>(
          `SELECT s.created_at, s.receipt_no, s.order_type, COALESCE(t.rx_no || ' · ' || t.patient_name, '—') AS table_name,
                  COALESCE(c.name, 'Walk-in') AS patient_name, COALESCE(u.name, '—') AS staff_name, COALESCE(u.role, '—') AS staff_role,
                  (SELECT COALESCE(GROUP_CONCAT(si.qty || ' x ' || si.name || CASE WHEN si.size IS NOT NULL AND si.size != '' THEN ' (' || si.size || ')' ELSE '' END, ', '), '')
                   FROM sale_items si WHERE si.sale_id = s.id AND si.deleted_at IS NULL) AS items,
                  (SELECT COALESCE(GROUP_CONCAT(UPPER(sp.method) || ' ' || printf('%.2f', sp.amount), ', '), '')
                   FROM sale_payments sp WHERE sp.sale_id = s.id AND sp.deleted_at IS NULL) AS payments,
                  s.subtotal, s.discount, s.vat, s.cashback_earned, s.total
           FROM sales s
           LEFT JOIN users u ON u.id = s.user_id
           LEFT JOIN patients c ON c.id = s.patient_id
           LEFT JOIN prescriptions t ON t.id = s.table_id
           WHERE ${DONE} AND ${NOT_DEV}
           ORDER BY s.created_at DESC LIMIT 5000`, from, to);
        const rows = data.map((r) => [
          dt(r.created_at), r.receipt_no, orderLabel(r.order_type), r.table_name, r.patient_name, r.staff_name, roleLabel(r.staff_role),
          r.items || '—', r.payments || '—', round2(r.subtotal), round2(r.discount), round2(r.vat), round2(r.cashback_earned), round2(r.total),
        ]);
        const orders = rows.length;
        const total = round2(money(rows, 13));
        const discount = round2(money(rows, 10));
        const vat = round2(money(rows, 11));
        const cb = round2(money(rows, 12));
        return {
          title: 'Transaction Details',
          columns: ['Date & Time', 'Receipt No', 'Order Type', 'Prescription', 'Patient', 'Staff', 'Staff Role', 'Items', 'Payments', 'Subtotal', 'Discount', 'VAT', 'Cashback', 'Total'],
          rows,
          totals: [null, null, null, null, null, null, null, null, null, round2(money(rows, 9)), discount, vat, cb, total],
          summary: [
            { label: 'Total revenue', value: formatNaira(total) },
            { label: 'Orders', value: String(orders) },
            { label: 'Average order value', value: formatNaira(orders > 0 ? round2(total / orders) : 0) },
            { label: 'Total discounts', value: formatNaira(discount) },
            { label: 'VAT collected', value: formatNaira(vat) },
            { label: 'Cashback issued', value: formatNaira(cb) },
          ],
        };
      }
      case 'order_items': {
        const data = this.rows<{
          created_at: string; receipt_no: string; order_type: string; table_name: string; patient_name: string;
          staff_name: string; staff_role: string; category: string; item_name: string; size: string;
          qty: number; unit_price: number; total: number; cost: number;
        }>(
          `SELECT s.created_at, s.receipt_no, s.order_type, COALESCE(t.rx_no || ' · ' || t.patient_name, '—') AS table_name, COALESCE(c.name, 'Walk-in') AS patient_name,
                  COALESCE(u.name, '—') AS staff_name, COALESCE(u.role, '—') AS staff_role,
                  COALESCE(pc.name, 'Uncategorised') AS category, si.name AS item_name, COALESCE(si.size, '—') AS size,
                  si.qty, si.unit_price, si.total, si.cost
           FROM sale_items si
           JOIN sales s ON s.id = si.sale_id
           LEFT JOIN users u ON u.id = s.user_id
           LEFT JOIN patients c ON c.id = s.patient_id
           LEFT JOIN prescriptions t ON t.id = s.table_id
           LEFT JOIN products p ON p.id = si.product_id
           LEFT JOIN categories pc ON pc.id = p.category_id
           WHERE ${DONE} AND ${NOT_DEV} AND si.deleted_at IS NULL
           ORDER BY s.created_at DESC, si.name ASC LIMIT 10000`, from, to);
        const rows = data.map((r) => {
          const cost = round2(r.qty * r.cost);
          return [
            dt(r.created_at), r.receipt_no, orderLabel(r.order_type), r.table_name, r.patient_name, r.staff_name, roleLabel(r.staff_role),
            r.category, r.item_name, r.size, round2(r.qty), round2(r.unit_price), round2(r.total), cost, round2(r.total - cost),
          ];
        });
        const qty = round2(money(rows, 10));
        const revenue = round2(money(rows, 12));
        const cost = round2(money(rows, 13));
        const profit = round2(money(rows, 14));
        return {
          title: 'Order Item Details',
          columns: ['Date & Time', 'Receipt No', 'Order Type', 'Prescription', 'Patient', 'Staff', 'Staff Role', 'Category', 'Item', 'Size', 'Qty', 'Unit Price', 'Line Total', 'Cost', 'Line Profit'],
          rows,
          totals: [null, null, null, null, null, null, null, null, null, null, qty, null, revenue, cost, profit],
          summary: [
            { label: 'Items sold', value: String(qty) },
            { label: 'Revenue', value: formatNaira(revenue) },
            { label: 'Cost of goods', value: formatNaira(cost) },
            { label: 'Gross profit', value: formatNaira(profit) },
            { label: 'Rows', value: String(rows.length) },
          ],
        };
      }
      case 'sales_summary': {
        const data = this.rows<{ d: string; orders: number; subtotal: number; discount: number; vat: number; delivery: number; cb: number; total: number }>(
          `SELECT date(s.created_at,'localtime') AS d, COUNT(*) AS orders, SUM(s.subtotal) AS subtotal, SUM(s.discount) AS discount,
                  SUM(s.vat) AS vat, SUM(s.delivery_fee) AS delivery, SUM(s.cashback_earned) AS cb, SUM(s.total) AS total
           FROM sales s WHERE ${DONE} AND ${NOT_DEV} GROUP BY d ORDER BY d DESC`, from, to);
        const rows = data.map((r) => [r.d, r.orders, round2(r.subtotal), round2(r.discount), round2(r.vat), round2(r.delivery), round2(r.cb), round2(r.total)]);
        const total = round2(money(rows, 7));
        const orders = rows.reduce((a, r) => a + Number(r[1]), 0);
        return {
          title: 'Daily Sales Report', columns: ['Date', 'Orders', 'Subtotal', 'Discount', 'VAT', 'Delivery', 'Cashback', 'Total'], rows,
          totals: ['TOTAL', orders, round2(money(rows, 2)), round2(money(rows, 3)), round2(money(rows, 4)), round2(money(rows, 5)), round2(money(rows, 6)), total],
          summary: [
            { label: 'Total revenue', value: formatNaira(total) },
            { label: 'Orders', value: String(orders) },
            { label: 'Average order value', value: formatNaira(orders > 0 ? round2(total / orders) : 0) },
            { label: 'Total discounts', value: formatNaira(money(rows, 3)) },
            { label: 'VAT collected', value: formatNaira(money(rows, 4)) },
            { label: 'Cashback issued', value: formatNaira(money(rows, 6)) },
          ],
        };
      }
      case 'best_sellers': {
        const data = this.rows<{ name: string; category: string; qty: number; revenue: number }>(
          `SELECT si.name AS name, COALESCE(c.name, 'Uncategorised') AS category, SUM(si.qty) AS qty, SUM(si.total) AS revenue
           FROM sale_items si JOIN sales s ON s.id = si.sale_id
           LEFT JOIN products p ON p.id = si.product_id LEFT JOIN categories c ON c.id = p.category_id
           WHERE ${DONE} AND ${NOT_DEV} AND si.deleted_at IS NULL
           GROUP BY si.name ORDER BY qty DESC, revenue DESC LIMIT 25`, from, to);
        const rows = data.map((r) => [r.name, r.category, round2(r.qty), round2(r.revenue)]);
        return {
          title: 'Best-Selling Items', columns: ['Item', 'Category', 'Qty Sold', 'Revenue'], rows,
          summary: [
            { label: 'Items listed', value: String(rows.length) },
            { label: 'Qty sold', value: String(round2(money(rows, 2))) },
            { label: 'Revenue', value: formatNaira(money(rows, 3)) },
          ],
        };
      }
      case 'least_sellers': {
        const data = this.rows<{ name: string; category: string; qty: number; revenue: number }>(
          `SELECT p.name AS name, COALESCE(c.name, 'Uncategorised') AS category,
                  COALESCE((SELECT SUM(si.qty) FROM sale_items si JOIN sales s ON s.id = si.sale_id
                            WHERE si.product_id = p.id AND si.deleted_at IS NULL AND ${DONE} AND ${NOT_DEV}), 0) AS qty,
                  COALESCE((SELECT SUM(si.total) FROM sale_items si JOIN sales s ON s.id = si.sale_id
                            WHERE si.product_id = p.id AND si.deleted_at IS NULL AND ${DONE} AND ${NOT_DEV}), 0) AS revenue
           FROM products p LEFT JOIN categories c ON c.id = p.category_id
           WHERE p.deleted_at IS NULL ORDER BY qty ASC, p.name LIMIT 25`, from, to, from, to);
        const rows = data.map((r) => [r.name, r.category, round2(r.qty), round2(r.revenue)]);
        return {
          title: 'Least-Selling Items', columns: ['Item', 'Category', 'Qty Sold', 'Revenue'], rows,
          summary: [{ label: 'Items listed', value: String(rows.length) }, { label: 'Revenue', value: formatNaira(money(rows, 3)) }],
        };
      }
      case 'by_payment': {
        const data = this.rows<{ method: string; orders: number; amount: number }>(
          `SELECT sp.method AS method, COUNT(DISTINCT s.id) AS orders, SUM(sp.amount) AS amount
           FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
           WHERE ${DONE} AND ${NOT_DEV} AND sp.deleted_at IS NULL GROUP BY sp.method ORDER BY amount DESC`, from, to);
        const total = round2(data.reduce((a, r) => a + Number(r.amount ?? 0), 0));
        const rows = data.map((r) => [r.method.toUpperCase(), r.orders, round2(r.amount), total > 0 ? `${((Number(r.amount) / total) * 100).toFixed(1)}%` : '—']);
        return {
          title: 'Sales by Payment Method', columns: ['Method', 'Orders', 'Amount', 'Share'], rows,
          totals: ['TOTAL', null, total, total > 0 ? '100.0%' : '—'],
          summary: [{ label: 'Total collected', value: formatNaira(total) }, { label: 'Payment methods', value: String(rows.length) }],
        };
      }
      case 'by_cashier': {
        const data = this.rows<{ name: string; role: string; orders: number; total: number; cb: number }>(
          `SELECT COALESCE(u.name, 'Unknown') AS name, COALESCE(u.role, '—') AS role, COUNT(s.id) AS orders, SUM(s.total) AS total, SUM(s.cashback_earned) AS cb
           FROM sales s LEFT JOIN users u ON u.id = s.user_id
           WHERE ${DONE} AND (u.role IS NULL OR u.role <> 'dev') GROUP BY s.user_id ORDER BY total DESC`, from, to);
        const rows = data.map((r) => [r.name, roleLabel(r.role), r.orders, round2(r.total), round2(r.cb), r.orders > 0 ? round2(Number(r.total) / Number(r.orders)) : 0]);
        return {
          title: 'Sales by Staff', columns: ['Staff', 'Role', 'Orders', 'Total Sales', 'Cashback Issued', 'Average Sale'], rows,
          totals: ['TOTAL', null, rows.reduce((a, r) => a + Number(r[2]), 0), round2(money(rows, 3)), round2(money(rows, 4)), null],
          summary: [
            { label: 'Total revenue', value: formatNaira(money(rows, 3)) },
            { label: 'Staff listed', value: String(rows.length) },
            { label: 'Orders', value: String(rows.reduce((a, r) => a + Number(r[2]), 0)) },
          ],
        };
      }
      case 'by_category': {
        const data = this.rows<{ category: string; qty: number; revenue: number }>(
          `SELECT COALESCE(c.name, 'Uncategorised') AS category, SUM(si.qty) AS qty, SUM(si.total) AS revenue
           FROM sale_items si JOIN sales s ON s.id = si.sale_id
           LEFT JOIN products p ON p.id = si.product_id LEFT JOIN categories c ON c.id = p.category_id
           WHERE ${DONE} AND ${NOT_DEV} AND si.deleted_at IS NULL GROUP BY c.id ORDER BY revenue DESC`, from, to);
        const rows = data.map((r) => [r.category, round2(r.qty), round2(r.revenue)]);
        return {
          title: 'Sales by Category', columns: ['Category', 'Qty', 'Revenue'], rows,
          totals: ['TOTAL', round2(money(rows, 1)), round2(money(rows, 2))],
          summary: [{ label: 'Total revenue', value: formatNaira(money(rows, 2)) }],
        };
      }
      case 'cashback_issued': {
        const data = this.rows<{ name: string; phone: string; amount: number; balance_after: number; created_at: string; staff: string }>(
          `SELECT c.name, c.phone, l.amount, l.balance_after, l.created_at, COALESCE(u.name, '—') AS staff
           FROM cashback_ledger l JOIN patients c ON c.id = l.patient_id
           LEFT JOIN users u ON u.id = l.user_id
           WHERE l.type = 'earn' AND l.deleted_at IS NULL AND l.created_at BETWEEN ? AND ?
             AND (l.user_id IS NULL OR l.user_id NOT IN (SELECT id FROM users WHERE role = 'dev'))
             AND (l.sale_id IS NULL OR l.sale_id NOT IN (SELECT id FROM sales WHERE user_id IN (SELECT id FROM users WHERE role = 'dev')))
           ORDER BY l.created_at DESC LIMIT 500`, from, to);
        const rows = data.map((r) => [dt(r.created_at), r.name, r.phone, round2(r.amount), round2(r.balance_after), r.staff]);
        return {
          title: 'Cashback Issued', columns: ['Date', 'Patient', 'Phone', 'Cashback', 'Balance After', 'Staff'], rows,
          totals: [null, null, null, round2(money(rows, 3)), null, null],
          summary: [{ label: 'Total cashback issued', value: formatNaira(money(rows, 3)) }, { label: 'Entries', value: String(rows.length) }],
        };
      }
      case 'cashback_ledger': {
        const data = this.rows<{ name: string | null; type: string; amount: number; balance_after: number; reason: string | null; created_at: string; staff: string }>(
          `SELECT c.name, l.type, l.amount, l.balance_after, l.reason, l.created_at, COALESCE(u.name, '—') AS staff
           FROM cashback_ledger l LEFT JOIN patients c ON c.id = l.patient_id
           LEFT JOIN users u ON u.id = l.user_id
           WHERE l.deleted_at IS NULL AND l.created_at BETWEEN ? AND ?
             AND (l.user_id IS NULL OR l.user_id NOT IN (SELECT id FROM users WHERE role = 'dev'))
             AND (l.sale_id IS NULL OR l.sale_id NOT IN (SELECT id FROM sales WHERE user_id IN (SELECT id FROM users WHERE role = 'dev')))
           ORDER BY l.created_at DESC LIMIT 500`, from, to);
        const rows = data.map((r) => [dt(r.created_at), r.name ?? '—', r.type, round2(r.amount), round2(r.balance_after), r.staff, r.reason ?? '']);
        return {
          title: 'Cashback Ledger', columns: ['Date', 'Patient', 'Type', 'Amount', 'Balance After', 'Staff', 'Reason'], rows,
          summary: [{ label: 'Entries', value: String(rows.length) }],
        };
      }
      case 'cashback_liability': {
        const data = this.rows<PatientRow>('SELECT * FROM patients WHERE deleted_at IS NULL AND cashback_balance != 0 ORDER BY cashback_balance DESC');
        const rows = data.map((c) => [c.name, c.phone, c.code, round2(c.cashback_balance)]);
        return {
          title: 'Outstanding Cashback Liability', columns: ['Patient', 'Phone', 'Code', 'Wallet Balance'], rows,
          summary: [{ label: 'Total liability', value: formatNaira(money(rows, 3)) }, { label: 'Patients with balance', value: String(rows.length) }],
        };
      }
      case 'inventory': {
        const data = this.rows<InventoryItemRow>('SELECT * FROM inventory_items WHERE deleted_at IS NULL ORDER BY name');
        const rows = data.map((i) => [i.name, i.unit, round2(i.qty), round2(i.cost), round2(i.qty * i.cost), i.low_stock, i.expiry_date ?? '—', i.qty <= i.low_stock ? 'LOW' : 'OK']);
        return {
          title: 'Stock & Inventory Report', columns: ['Item', 'Unit', 'Qty', 'Unit Cost', 'Value', 'Low Stock Level', 'Expiry', 'Status'], rows,
          summary: [{ label: 'Stock valuation', value: formatNaira(money(rows, 4)) }, { label: 'Items', value: String(rows.length) }],
        };
      }
      case 'expenses': {
        const data = this.rows<ExpenseRow & { staff: string }>(
          `SELECT e.*, COALESCE(u.name, '—') AS staff FROM expenses e LEFT JOIN users u ON u.id = e.user_id
           WHERE e.deleted_at IS NULL AND e.date BETWEEN ? AND ?
             AND (e.user_id IS NULL OR e.user_id NOT IN (SELECT id FROM users WHERE role = 'dev'))
           ORDER BY e.date DESC, e.created_at DESC`, fromDate, toDate);
        const rows = data.map((e) => [e.date, e.category, e.description, e.method.toUpperCase(), e.staff, round2(e.amount)]);
        return {
          title: 'Expenses Report', columns: ['Date', 'Category', 'Description', 'Method', 'Recorded By', 'Amount'], rows,
          totals: [null, null, null, null, null, round2(money(rows, 5))],
          summary: [{ label: 'Total expenses', value: formatNaira(money(rows, 5)) }, { label: 'Entries', value: String(rows.length) }],
        };
      }
      case 'top_patients': {
        const data = this.rows<{ name: string; phone: string; code: string; visits: number; spent: number; balance: number }>(
          `SELECT c.name, c.phone, c.code, COUNT(s.id) AS visits, SUM(s.total) AS spent, c.cashback_balance AS balance
           FROM patients c JOIN sales s ON s.patient_id = c.id
           WHERE c.deleted_at IS NULL AND ${DONE} AND ${NOT_DEV}
           GROUP BY c.id ORDER BY spent DESC LIMIT 25`, from, to);
        const rows = data.map((r) => [r.name, r.phone, r.code, r.visits, round2(r.spent), round2(r.balance)]);
        return { title: 'Top Patients', columns: ['Patient', 'Phone', 'Code', 'Visits', 'Total Spent', 'Wallet Balance'], rows, summary: [{ label: 'Total spent', value: formatNaira(money(rows, 4)) }] };
      }
      case 'profit_loss': {
        const rev = this.one<{ net: number | null; vat: number | null; cb: number | null }>(
          `SELECT SUM(s.subtotal - s.discount) AS net, SUM(s.vat) AS vat, SUM(s.cashback_earned) AS cb FROM sales s WHERE ${DONE} AND ${NOT_DEV}`, from, to);
        const cogs = this.one<{ cogs: number | null }>(
          `SELECT SUM(si.qty * si.cost) AS cogs FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE ${DONE} AND ${NOT_DEV} AND si.deleted_at IS NULL`, from, to);
        const exp = this.one<{ total: number | null }>(
          "SELECT SUM(e.amount) AS total FROM expenses e WHERE e.deleted_at IS NULL AND e.date BETWEEN ? AND ? AND (e.user_id IS NULL OR e.user_id NOT IN (SELECT id FROM users WHERE role = 'dev'))",
          fromDate, toDate);
        const netSales = round2(rev?.net ?? 0);
        const vat = round2(rev?.vat ?? 0);
        const cb = round2(rev?.cb ?? 0);
        const cogsV = round2(cogs?.cogs ?? 0);
        const expenses = round2(exp?.total ?? 0);
        const gross = round2(netSales - cogsV);
        const netProfit = round2(gross - expenses);
        const rows: Array<Array<string | number>> = [
          ['Net sales (before VAT)', netSales], ['Cost of goods sold', cogsV], ['Gross profit', gross],
          ['Operating expenses', expenses], ['Net profit', netProfit], ['VAT collected (not revenue)', vat], ['Cashback issued (liability)', cb],
        ];
        return {
          title: 'Profit & Loss', columns: ['Line', 'Amount'], rows,
          summary: [{ label: 'Net profit', value: formatNaira(netProfit) }, { label: 'Gross margin', value: netSales > 0 ? `${((gross / netSales) * 100).toFixed(1)}%` : '—' }],
        };
      }
      default:
        throw new Error('Unknown report.');
    }
  }

  // -------------------------------------------------------------------------
  // Backup / restore
  // -------------------------------------------------------------------------

  private createBackup(): BackupInfo {
    const { existsSync, mkdirSync, statSync } = require('node:fs') as typeof import('node:fs');
    const { join } = require('node:path') as typeof import('node:path');
    mkdirSync(this.ctx.backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').replace(/\..*$/, '');
    let name = `vitarx-${stamp}.db`;
    let target = join(this.ctx.backupDir, name);
    let n = 1;
    while (existsSync(target)) {
      name = `vitarx-${stamp}-${n++}.db`;
      target = join(this.ctx.backupDir, name);
    }
    this.db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
    const st = statSync(target);
    audit(this.db, this.actor(), 'backup.create', 'database', null, target);
    return { name, path: target, size: st.size, mtime: st.mtime.toISOString() };
  }

  private listBackups(): BackupInfo[] {
    const fs = require('node:fs') as typeof import('node:fs');
    const { join } = require('node:path') as typeof import('node:path');
    if (!fs.existsSync(this.ctx.backupDir)) return [];
    return fs
      .readdirSync(this.ctx.backupDir)
      .filter((f) => f.endsWith('.db'))
      .map((f) => {
        const p = join(this.ctx.backupDir, f);
        const st = fs.statSync(p);
        return { name: f, path: p, size: st.size, mtime: st.mtime.toISOString() };
      })
      .sort((a, b) => b.mtime.localeCompare(a.mtime));
  }

  private async restoreBackup(path: string): Promise<{ restored: boolean; message: string }> {
    const fs = require('node:fs') as typeof import('node:fs');
    if (!path || !fs.existsSync(path)) return { restored: false, message: 'Backup file was not found.' };
    try {
      // Validate the backup before touching the live database.
      const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
      const probe = new DatabaseSync(path, { readOnly: true });
      const hasSales = probe.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sales'").get();
      probe.close();
      if (!hasSales) return { restored: false, message: 'This file is not a VitaRx backup.' };

      this.createBackup(); // safety copy of the current database
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      this.db.close();
      fs.copyFileSync(path, this.ctx.dbPath);
      const reopened = openDb(this.ctx.dbPath);
      this.ctx.replaceDb(reopened);
      audit(reopened, this.actor(), 'backup.restore', 'database', null, path);
      this.ctx.emit('data:changed', { entity: 'restore' });
      return { restored: true, message: 'Database restored. The app now uses the backup data.' };
    } catch (e) {
      return { restored: false, message: e instanceof Error ? `Restore failed: ${e.message}` : 'Restore failed.' };
    }
  }
}
