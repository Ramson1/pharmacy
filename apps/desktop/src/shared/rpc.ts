import type { SyncStatus, UpdateStatus } from '@vitarx/core';
import type { LicenseStatus } from '@vitarx/core/license';
import type {
  AuditRow, BackupInfo, Bootstrap, CartLineInput, CashbackLedgerRow as _unused, CategoryRow, ChatListResult, ChatMessageRow, CheckoutPayload,
  CheckoutResult, ClockRecordRow, PatientDetail, PatientInput, PatientRow, DashboardSummary, DeviceRow, ExpenseInput, ExpenseRow,
  HeldOrderInput, HeldOrderRow, InventoryItemInput, InventoryItemRow, InventoryListResult, KotRow, KotStatus, LanMobileInfo, LicensePlan, LoginProfile,
  PaymentStart, PaymentVerifyResult, ProductInput, ProductRow, ProductStock, RecipeRow, ReportKind, ReportResult, SaleDetail, SaleRow,
  SaleWithMeta,   SessionUser, ShiftAssignResult, ShiftBoard, ShiftCloseResult, ShiftPreset, ShiftRow, StaffInput, StaffRow, StaffShiftRow, StockMovementRow, SubscriptionInput, SubscriptionRow, PrescriptionRow, TopPatient,
} from './types';

export type { CartLineInput };

interface Method<P, R> {
  params: P;
  result: R;
}

/** The full IPC contract. Add a method here first, then implement it in main and renderer. */
export interface RpcContract {
  'app.bootstrap': Method<undefined, Bootstrap>;

  'auth.profiles': Method<undefined, LoginProfile[]>;
  'auth.login': Method<{ userId: string; pin: string }, SessionUser>;
  'auth.devLogin': Method<{ password: string }, SessionUser>;
  'auth.session': Method<undefined, SessionUser | null>;
  'auth.logout': Method<undefined, null>;
  'auth.authorize': Method<{ pin: string }, { userId: string; name: string } | null>;
  'auth.changePin': Method<{ currentPin: string; newPin: string }, true>;

  'dashboard.summary': Method<undefined, DashboardSummary>;

  'catalog.list': Method<undefined, { categories: CategoryRow[]; products: ProductRow[] }>;
  'catalog.saveCategory': Method<{ id?: string; name: string; color: string; sort: number }, CategoryRow>;
  'catalog.deleteCategory': Method<{ id: string }, true>;
  'catalog.saveProduct': Method<ProductInput, ProductRow>;
  'catalog.deleteProduct': Method<{ id: string }, true>;
  'catalog.getRecipe': Method<{ productId: string }, RecipeRow[]>;
  'catalog.setRecipe': Method<{ productId: string; items: Array<{ itemId: string; qty: number }> }, true>;

  'patients.list': Method<{ query?: string }, PatientRow[]>;
  'patients.get': Method<{ id: string }, PatientDetail>;
  'patients.save': Method<PatientInput, PatientRow>;
  'patients.delete': Method<{ id: string }, true>;
  'patients.adjustCashback': Method<{ id: string; amount: number; reason: string }, PatientRow>;
  'patients.top': Method<undefined, TopPatient[]>;

  'prescriptions.list': Method<undefined, PrescriptionRow[]>;
  'prescriptions.save': Method<{ id?: string; rxNo: string; patientId?: string | null; patientName: string; doctorName: string; status: PrescriptionRow['status']; note?: string; diagnosis?: string; priority?: string; refills?: number; prescriptionDate?: string }, PrescriptionRow>;
  'prescriptions.delete': Method<{ id: string }, true>;
  'prescriptions.setStatus': Method<{ id: string; status: PrescriptionRow['status'] }, PrescriptionRow>;
  'prescriptions.transfer': Method<{ fromId: string; toId: string }, true>;

  'sales.checkout': Method<CheckoutPayload, CheckoutResult>;
  'sales.quote': Method<Omit<CheckoutPayload, 'payments'>, { subtotal: number; discount: number; vat: number; deliveryFee: number; total: number; cashbackEarned: number; cashbackRedeemed: number; redeemApplied: number; notes: string[] }>;
  'sales.list': Method<{ from?: string; to?: string; status?: string }, SaleWithMeta[]>;
  'sales.get': Method<{ id: string }, SaleDetail>;
  'sales.voidSale': Method<{ id: string; reason: string; pin: string }, SaleRow>;
  'sales.refund': Method<{ id: string; reason: string; pin: string }, SaleRow>;

  'held.list': Method<undefined, HeldOrderRow[]>;
  'held.save': Method<HeldOrderInput, HeldOrderRow>;
  'held.delete': Method<{ id: string }, true>;

  'kot.list': Method<undefined, KotRow[]>;
  'kot.setStatus': Method<{ id: string; status: KotStatus }, KotRow>;
  'kot.cancel': Method<{ id: string; pin: string }, KotRow>;

  'chat.list': Method<undefined, ChatListResult>;
  'chat.send': Method<{ body: string }, ChatMessageRow>;
  /** Wi-Fi address for staff phones on the same network. Public so the login screen can show it. */
  'lan.info': Method<undefined, LanMobileInfo>;

  'inventory.list': Method<undefined, InventoryListResult>;
  /** Stock left for every product linked to stock by a direct link or a recipe. */
  'inventory.availability': Method<undefined, ProductStock[]>;
  'inventory.saveItem': Method<InventoryItemInput, InventoryItemRow>;
  'inventory.deleteItem': Method<{ id: string }, true>;
  'inventory.adjust': Method<{ itemId: string; type: 'in' | 'out' | 'adjust' | 'waste'; qty: number; reason: string; area?: string; usedBy?: string }, InventoryItemRow>;
  /** Any staff member records an item they used or took from stock. The staff name is saved. */
  'inventory.use': Method<{ itemId: string; qty: number; area?: string; reason?: string; usedBy?: string }, InventoryItemRow>;

  'expenses.list': Method<{ from?: string; to?: string }, ExpenseRow[]>;
  'expenses.save': Method<ExpenseInput, ExpenseRow>;
  'expenses.delete': Method<{ id: string }, true>;

  'reports.run': Method<{ report: ReportKind; from: string; to: string }, ReportResult>;

  'staff.list': Method<undefined, { staff: StaffRow[]; devices: DeviceRow[] }>;
  'staff.save': Method<StaffInput, StaffRow>;
  'staff.delete': Method<{ id: string }, true>;
  'staff.setPin': Method<{ id: string; pin: string }, true>;

  'shifts.current': Method<undefined, ShiftRow | null>;
  'shifts.open': Method<{ openingFloat: number }, ShiftRow>;
  'shifts.close': Method<{ countedCash: number; note?: string }, ShiftCloseResult>;

  'shifts.board': Method<{ from: string; to: string }, ShiftBoard>;
  'shifts.save': Method<{ id?: string; userId: string; date: string; startTime: string; endTime: string; position?: string; note?: string }, StaffShiftRow>;
  'shifts.assignMany': Method<{ userId: string; dates: string[]; startTime: string; endTime: string; position?: string; note?: string }, ShiftAssignResult>;
  'shifts.savePresets': Method<{ presets: ShiftPreset[] }, ShiftPreset[]>;
  'shifts.cancel': Method<{ id: string }, true>;
  'attendance.clockIn': Method<{ note?: string }, { record: ClockRecordRow; shift: StaffShiftRow | null }>;
  'attendance.clockOut': Method<{ note?: string }, { record: ClockRecordRow; minutes: number }>;

  'sync.status': Method<undefined, SyncStatus>;
  'sync.now': Method<undefined, SyncStatus>;
  'sync.test': Method<undefined, { ok: boolean; message: string }>;

  'audit.list': Method<{ limit?: number }, AuditRow[]>;

  'backup.create': Method<undefined, BackupInfo>;
  'backup.export': Method<undefined, BackupInfo | null>;
  'backup.restorePick': Method<undefined, { restored: boolean; message: string }>;
  'backup.restorePath': Method<{ path: string }, { restored: boolean; message: string }>;
  'backup.list': Method<undefined, BackupInfo[]>;

  'transfer.export': Method<undefined, { path: string; rows: number; prescriptions: number; bytes: number } | null>;
  'transfer.importPick': Method<undefined, { cancelled: boolean; message: string; prescriptions: number; rows: number; changed: number }>;

  'dev.sql': Method<{ sql: string }, { rows?: unknown[]; changes?: number }>;

  'license.status': Method<undefined, LicenseStatus>;
  'license.activate': Method<{ code: string }, LicenseStatus>;
  'license.plans': Method<undefined, LicensePlan[]>;
  'license.startPayment': Method<{ months: number }, PaymentStart>;
  'license.verifyPayment': Method<{ tx_ref: string }, PaymentVerifyResult>;
  'license.savePlans': Method<{ plans: LicensePlan[] }, LicensePlan[]>;
  'license.subscriptions': Method<undefined, SubscriptionRow[]>;
  'license.saveSubscription': Method<SubscriptionInput, SubscriptionRow>;
  'license.deleteSubscription': Method<{ id: string }, { removed: boolean; message: string }>;

  'update.status': Method<undefined, UpdateStatus>;
  'update.check': Method<undefined, UpdateStatus>;
  'update.download': Method<undefined, UpdateStatus>;
  'update.install': Method<undefined, { ok: boolean; message: string }>;

  'settings.get': Method<undefined, import('@vitarx/core').Settings>;
  'settings.save': Method<Record<string, unknown>, import('@vitarx/core').Settings>;
}

export type RpcMethod = keyof RpcContract;
export type RpcParams<M extends RpcMethod> = RpcContract[M]['params'];
export type RpcResult<M extends RpcMethod> = RpcContract[M]['result'];

export type RpcResponse<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

export const RPC_METHODS: RpcMethod[] = [
  'app.bootstrap', 'auth.profiles', 'auth.login', 'auth.devLogin', 'auth.session', 'auth.logout', 'auth.authorize', 'auth.changePin',
  'dashboard.summary', 'catalog.list', 'catalog.saveCategory', 'catalog.deleteCategory', 'catalog.saveProduct',
  'catalog.deleteProduct', 'catalog.getRecipe', 'catalog.setRecipe', 'patients.list', 'patients.get',
  'patients.save', 'patients.delete', 'patients.adjustCashback', 'patients.top', 'prescriptions.list', 'prescriptions.save',
  'prescriptions.delete', 'prescriptions.setStatus', 'prescriptions.transfer', 'sales.checkout', 'sales.quote', 'sales.list', 'sales.get',
  'sales.voidSale', 'sales.refund', 'held.list', 'held.save', 'held.delete', 'kot.list', 'kot.setStatus',
  'kot.cancel', 'chat.list', 'chat.send', 'lan.info', 'inventory.list', 'inventory.availability', 'inventory.saveItem', 'inventory.deleteItem', 'inventory.adjust', 'inventory.use', 'expenses.list',
  'expenses.save', 'expenses.delete', 'reports.run', 'staff.list', 'staff.save', 'staff.delete', 'staff.setPin',
  'shifts.current', 'shifts.open', 'shifts.close', 'shifts.board', 'shifts.save', 'shifts.assignMany', 'shifts.savePresets', 'shifts.cancel', 'attendance.clockIn', 'attendance.clockOut',
  'sync.status', 'sync.now', 'sync.test', 'audit.list',
  'backup.create', 'backup.export', 'backup.restorePick', 'backup.restorePath', 'backup.list', 'transfer.export', 'transfer.importPick', 'dev.sql', 'license.status',
  'license.activate', 'license.plans', 'license.startPayment', 'license.verifyPayment', 'license.savePlans',
  'license.subscriptions', 'license.saveSubscription', 'license.deleteSubscription',
  'update.status', 'update.check', 'update.download', 'update.install',
  'settings.get', 'settings.save',
];
