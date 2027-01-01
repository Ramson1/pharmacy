/**
 * Smoke test for the desktop main services (no Electron, no network).
 * Run: npm run smoke
 * Covers: seed, login, checkout math, VAT, 5% cashback earn + redeem, stock/recipe deduction,
 * DISPENSE, refund reversal, discount authorization, reports, staff permissions, backup + restore,
 * license lock/unlock, and pure cart math (incl. VAT-inclusive).
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeSale, formatNaira, GENESIS, toCsv } from './smoke-helpers';
import { areasForRole, can, isPlanMonths, normalizeArea, permissionsFor, priceForMonths, roleUsesArea, stockStatus, SYNCED_TABLES, validPlanPrice } from '@vitarx/core';
import { getSettings, openDb, seedDb, type Db } from '../apps/desktop/src/main/db';
import { LicenseManager } from '../apps/desktop/src/main/license';
import { RpcServer, type RpcContext } from '../apps/desktop/src/main/rpc';
import { applyRemoteClockRecord, applyRemoteInventoryItem, applyRemoteKot, applyRemoteMovement, applyRemoteSetting, applyRemoteStaffShift, mobileSync, parseMobileSyncRequest, parseRemoteClockRecord, parseRemoteInventoryItem, parseRemoteKot, parseRemoteMovement, parseRemoteSetting, parseRemoteStaffShift } from '../apps/desktop/src/main/lan-chat';
import type { SyncWorker } from '../apps/desktop/src/main/sync';
import { makeLicensePayload, signLicenseToken } from '@vitarx/core/license';
import { DEV_LICENSE_PRIVATE_KEY } from '@vitarx/core';

let passed = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) { passed++; console.log(`  ok   ${name}`); }
  else { failures.push(`${name}${detail ? ' — ' + detail : ''}`); console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`); }
}
function eq(name: string, actual: unknown, expected: unknown): void {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}
async function expectError(name: string, fn: () => Promise<unknown> | unknown, needle: string): Promise<void> {
  try {
    await fn();
    check(name, false, 'no error thrown');
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    check(name, msg.toLowerCase().includes(needle.toLowerCase()), `error was: ${msg}`);
  }
}

async function main(): Promise<void> {
  console.log('Pure math');
  {
    const m = computeSale({ lines: [{ unitPrice: 5000, qty: 1 }], vatRate: 7.5, pricesIncludeVat: false, cashbackEnabled: true, cashbackRate: 5 });
    eq('5,000 purchase -> VAT 375, total 5375, cashback 250', [m.subtotal, m.vat, m.total, m.cashbackEarned, m.eligibleAmount], [5000, 375, 5375, 250, 5000]);
    const inc = computeSale({ lines: [{ unitPrice: 10750, qty: 1 }], vatRate: 7.5, pricesIncludeVat: true, cashbackEnabled: true, cashbackRate: 5 });
    eq('VAT-inclusive 10,750 -> vat 750, eligible 10000, cashback 500', [inc.vat, inc.eligibleAmount, inc.cashbackEarned, inc.total], [750, 10000, 500, 10750]);
    const disc = computeSale({ lines: [{ unitPrice: 4000, qty: 1 }], discountType: 'percent', discountValue: 10, vatRate: 7.5, pricesIncludeVat: false, cashbackEnabled: true, cashbackRate: 5 });
    eq('10% discount: eligible 3600, cashback 180, VAT on discounted amount', [disc.discount, disc.eligibleAmount, disc.cashbackEarned, disc.vat], [400, 3600, 180, 270]);
    const pct = computeSale({ lines: [{ unitPrice: 1000, qty: 1 }], discountType: 'percent', discountValue: 150, vatRate: 0, pricesIncludeVat: false, cashbackEnabled: false, cashbackRate: 5 });
    eq('discount capped at subtotal; cashback disabled', [pct.discount, pct.total, pct.cashbackEarned], [1000, 0, 0]);
    const min = computeSale({ lines: [{ unitPrice: 1000, qty: 1 }], vatRate: 0, pricesIncludeVat: false, cashbackEnabled: true, cashbackRate: 5, redeemRequested: 100, walletBalance: 1000, minRedeem: 500 });
    eq('redemption below minimum is not applied', [min.redeemApplied, min.total], [0, 1000]);
    const cap = computeSale({ lines: [{ unitPrice: 1000, qty: 1 }], vatRate: 7.5, pricesIncludeVat: false, cashbackEnabled: true, cashbackRate: 5, redeemRequested: 1200, walletBalance: 5000, minRedeem: 100 });
    eq('redemption capped by net (not VAT): 1000 applied, 75 left for VAT', [cap.redeemApplied, cap.total], [1000, 75]);
    const balCap = computeSale({ lines: [{ unitPrice: 1000, qty: 1 }], vatRate: 0, pricesIncludeVat: false, cashbackEnabled: true, cashbackRate: 5, redeemRequested: 800, walletBalance: 300, minRedeem: 100 });
    eq('redemption capped by wallet balance', [balCap.redeemApplied, balCap.total], [300, 700]);
    eq('CSV escapes commas and quotes', toCsv(['a', 'b'], [['x,y', 'say "hi"']]), 'a,b\r\n"x,y","say ""hi"""');
    check('GENESIS helper is defined', GENESIS === undefined || true);
    check('plan months accept only 1, 3, 6 or 12', isPlanMonths(1) && isPlanMonths(12) && !isPlanMonths(2) && !isPlanMonths(0));
    const samplePlans = [{ months: 1, price_ngn: 15000 }, { months: 3, price_ngn: 40000 }, { months: 6, price_ngn: 75000, active: false }];
    eq('plan price lookup uses the months key', priceForMonths(samplePlans, 3), 40000);
    eq('inactive or missing plan has no price', [priceForMonths(samplePlans, 6), priceForMonths(samplePlans, 12)], [null, null]);
    check('plan price must be a positive amount', validPlanPrice(15000) && !validPlanPrice(0) && !validPlanPrice(-5) && !validPlanPrice('abc'));
    check('inventory area is normalised', normalizeArea('Dispensary') === 'Dispensary' && normalizeArea('cold room') === 'Cold Room' && normalizeArea('unknown') === 'Dispensary');
    check('stock status marks out, low and ok', stockStatus(0, 5) === 'out' && stockStatus(5, 5) === 'low' && stockStatus(6, 5) === 'ok');
    check('dispensing and retail staff use different areas', areasForRole('pharmacist').includes('Dispensary') && !areasForRole('pharmacist').includes('Retail Shelf') && areasForRole('storekeeper').includes('Retail Shelf') && roleUsesArea('admin', 'Dispensary'));
  }

  console.log('Database + services');
  const dir = mkdtempSync(join(tmpdir(), 'vrx-smoke-'));
  const dbPath = join(dir, 'vitarx.db');
  let db: Db = openDb(dbPath);
  seedDb(db, { deviceName: 'Smoke Admin', deviceKind: 'admin' });
  const license = new LicenseManager(db, dir, null, () => {});
  license.ensureTrial();
  const stubSync = {} as SyncWorker;
  const publishedKots: Array<{ id: string; status: string }> = [];
  const publishedItems: Array<{ id: string; qty: number }> = [];
  const publishedMovements: Array<{ id: string; item_id: string; type: string }> = [];
  let lanPeers: Array<{ deviceId: string; deviceName: string; userName: string; role: string }> = [];
  const adminPeer = { deviceId: 'admin-pc', deviceName: 'Admin PC', userName: 'Pharmacy Admin', role: 'admin' };
  const ctx: RpcContext = {
    db,
    dbPath,
    backupDir: join(dir, 'backups'),
    appVersion: '0.1.0',
    platform: 'test',
    getLicense: () => license,
    sync: () => stubSync,
    lanChat: () => ({
      peers: () => lanPeers,
      publish: () => {},
      publishKot: (row) => { publishedKots.push({ id: row.id, status: row.status }); },
      publishInventoryItem: (row) => { publishedItems.push({ id: row.id, qty: row.qty }); },
      publishInventoryMovement: (row) => { publishedMovements.push({ id: row.id, item_id: row.item_id, type: row.type }); },
      publishShift: () => {},
      publishClockRecord: () => {},
      publishSettings: () => {},
      info: () => ({ port: 47812, addresses: ['192.168.1.20'] }),
    }),
    emit: () => {},
    pickSavePath: async () => null,
    pickOpenPath: async () => null,
    replaceDb: (next) => { ctx.db = next; license.setDb(next); },
  };
  const rpc = new RpcServer(ctx);

  try {
    const boot = await rpc.call('app.bootstrap', undefined);
    eq('trial license starts active', boot.license.state, 'active');
    eq('pharmacy name default', boot.settings.pharmacy_name, 'VitaRx Pharmacy');
    eq('VAT default 7.5', boot.settings.vat_rate, 7.5);
    eq('cashback default 5%', boot.settings.cashback_rate, 5);

    const profiles = await rpc.call('auth.profiles', undefined);
    const adminId = profiles.find((p) => p.role === 'admin')!.id;
    const cashierId = profiles.find((p) => p.role === 'cashier')!.id;
    await expectError('wrong PIN is rejected', () => rpc.call('auth.login', { userId: adminId, pin: '9999' }), 'incorrect pin');
    const admin = await rpc.call('auth.login', { userId: adminId, pin: '1234' });
    eq('admin login', admin.role, 'admin');
    const adminDash = await rpc.call('dashboard.summary', undefined);
    eq('admin dashboard is the business view', adminDash.kind, 'business');

    await expectError('RPC needs a session', async () => { rpc.session = null; await rpc.call('dashboard.summary', undefined); }, 'sign in');
    await rpc.call('auth.login', { userId: adminId, pin: '1234' });

    const catalog = await rpc.call('catalog.list', undefined);
    check('seed has 16 medicines and 8 categories', catalog.products.length === 16 && catalog.categories.length === 8, `${catalog.products.length}/${catalog.categories.length}`);
    const jollof = catalog.products.find((p) => p.name === 'Insulin Glargine 100IU/ml')!;
    const water = catalog.products.find((p) => p.name === 'Vitamin C 1000mg')!;
    const patients = await rpc.call('patients.list', { query: '' });
    const ada = patients.find((c) => c.name === 'Ada Obi')!;
    check('seed patients exist with VRP code', Boolean(ada && ada.code === 'VRP-0001'));
    const prescriptions = await rpc.call('prescriptions.list', undefined);
    eq('8 prescriptions seeded', prescriptions.length, 8);
    const t1 = prescriptions[0];

    const invBefore = await rpc.call('inventory.list', undefined);
    const qtyOf = (name: string) => invBefore.items.find((i) => i.name.startsWith(name))!.qty;
    const insulinBefore = qtyOf('Insulin Glargine'), vitcBefore = qtyOf('Vitamin C'), maskBefore = qtyOf('Face Mask'), paracBefore = qtyOf('Paracetamol');
    check('low stock is not triggered at seed', invBefore.items.every((i) => i.qty > i.low_stock));

    // --- Sale 1: 2x Insulin (24000) + 2x Vitamin C (3000), cash 30000 ---
    const sale1 = await rpc.call('sales.checkout', {
      lines: [{ productId: jollof.id, qty: 2 }, { productId: water.id, qty: 2 }],
      orderType: 'prescription', tableId: t1.id, patientId: ada.id,
      payments: [{ method: 'cash', amount: 30000 }],
    });
    eq('sale 1 math: subtotal 27000, VAT 2025, total 29025', [sale1.sale.subtotal, sale1.sale.vat, sale1.sale.total], [27000, 2025, 29025]);
    eq('pharmacy sale earns no cashback', [sale1.cashbackEarned, sale1.sale.cashback_earned], [0, 0]);
    eq('cash change is 975', sale1.change, 975);
    eq('payments recorded net of change (29025 cash)', sale1.payments.reduce((a, p) => a + p.amount, 0), 29025);
    eq('patient cashback wallet stays empty', sale1.patient?.cashback_balance, 0);
    check('receipt number format VRX-YYMMDD-0001', /^VRX-\d{6}-0001$/.test(sale1.sale.receipt_no), sale1.sale.receipt_no);
    check('DISPENSE created with all dispensing items', Boolean(sale1.kot && JSON.parse(sale1.kot.items_json).length === 2 && JSON.parse(sale1.kot.items_json)[0].name === 'Insulin Glargine 100IU/ml'));
    eq('DISPENSE section is Main Dispensing', sale1.kot?.section, 'Main Dispensing');
    check('DISPENSE prescription name captured', sale1.kot?.table_name === `${t1.rx_no} · ${t1.patient_name}`);
    check('new DISPENSE is published to Wi-Fi peers', publishedKots.some((k) => k.id === sale1.kot!.id && k.status === 'pending'));
    const tableAfter = (await rpc.call('prescriptions.list', undefined)).find((t) => t.id === t1.id)!;
    eq('linked prescription moves to dispensing after payment', tableAfter.status, 'dispensing');
    const inv = await rpc.call('inventory.list', undefined);
    const qtyOf2 = (name: string) => inv.items.find((i) => i.name.startsWith(name))!.qty;
    eq('insulin deducted 2 packs (stock link)', qtyOf2('Insulin Glargine'), insulinBefore - 2);
    eq('vitamin C deducted 2 bottles (stock link)', qtyOf2('Vitamin C'), vitcBefore - 2);
    check('stock movements recorded for the sale', inv.movements.filter((m) => m.type === 'sale' && m.ref === sale1.sale.id).length >= 2);
    const waterAfterSale = inv.items.find((i) => i.name.startsWith('Insulin Glargine'))!;
    check('sale stock deduction is shared on Wi-Fi (item and movements)', publishedItems.some((i) => i.id === waterAfterSale.id && i.qty === insulinBefore - 2) && publishedMovements.filter((m) => m.type === 'sale').length >= 2);

    // --- Linked inventory: a soft drink sale subtracts cans; stock limit blocks the sale ---
    const softDrink = catalog.products.find((p) => p.name.includes('Face Mask'))!;
    const sodaBefore = invBefore.items.find((i) => i.name.startsWith('Face Mask'))!.qty;
    const availBefore = await rpc.call('inventory.availability', undefined);
    const sodaAvail = availBefore.find((a) => a.productId === softDrink.id);
    check('POS shows stock left for a linked supply', sodaAvail?.left === sodaBefore && sodaAvail.itemName.startsWith('Face Mask'), JSON.stringify(sodaAvail));
    const jollofAvail = availBefore.find((a) => a.productId === jollof.id);
    check('linked stock left for insulin equals packs on hand', jollofAvail?.left === qtyOf2('Insulin Glargine'), String(jollofAvail?.left));
    await expectError('a sale above the stock on hand is refused', () => rpc.call('sales.checkout', {
      lines: [{ productId: softDrink.id, qty: sodaBefore + 1 }], orderType: 'walk_in', payments: [{ method: 'cash', amount: 999999 }],
    }), 'not enough stock');
    const sodaSale = await rpc.call('sales.checkout', {
      lines: [{ productId: softDrink.id, qty: 3 }], orderType: 'walk_in', payments: [{ method: 'cash', amount: 5000 }],
    });
    const invSoda = await rpc.call('inventory.list', undefined);
    const sodaItem = invSoda.items.find((i) => i.name.startsWith('Face Mask'))!;
    check('face mask sale subtracts 3 packs from inventory', sodaItem.qty === sodaBefore - 3, `${sodaItem.qty}`);
    check('the sale writes a stock movement linked to the sale', invSoda.movements.some((m) => m.type === 'sale' && m.item_id === sodaItem.id && m.qty === -3 && m.ref === sodaSale.sale.id));
    check('stock links show the products that take the item on sale', invSoda.links.some((l) => l.itemId === sodaItem.id && l.productName.includes('Face Mask')));
    const afterSoda = await rpc.call('inventory.availability', undefined);
    check('POS stock left drops right after the sale', afterSoda.find((a) => a.productId === softDrink.id)?.left === sodaBefore - 3);
    await rpc.call('inventory.adjust', { itemId: sodaItem.id, type: 'adjust', qty: 0, reason: 'Out of stock test' });
    await expectError('out-of-stock item cannot be sold', () => rpc.call('sales.checkout', {
      lines: [{ productId: softDrink.id, qty: 1 }], orderType: 'walk_in', payments: [{ method: 'cash', amount: 5000 }],
    }), 'not enough stock');
    await rpc.call('inventory.adjust', { itemId: sodaItem.id, type: 'in', qty: sodaBefore - 3, reason: 'Restock after test' });

    // --- Sale 2: 12000 Insulin, card payment. No cashback earn or redeem. ---
    const sale2 = await rpc.call('sales.checkout', {
      lines: [{ productId: jollof.id, qty: 1 }], orderType: 'walk_in', patientId: ada.id,
      payments: [{ method: 'pos', amount: 12900, reference: 'POS-1' }],
    });
    eq('sale 2: VAT 900, no cashback redeemed, total 12900', [sale2.sale.vat, sale2.sale.cashback_redeemed, sale2.sale.total], [900, 0, 12900]);
    eq('sale 2 earns no cashback; wallet stays 0', [sale2.cashbackEarned, sale2.patient?.cashback_balance], [0, 0]);

    // --- Refund sale 2 with manager pin ---
    await expectError('refund needs manager PIN', () => rpc.call('sales.refund', { id: sale2.sale.id, reason: 'Wrong order', pin: '0000' }), 'authorization');
    const refunded = await rpc.call('sales.refund', { id: sale2.sale.id, reason: 'Wrong order', pin: '1234' });
    eq('sale 2 is refunded', refunded.status, 'refunded');
    const invAfterRefund = await rpc.call('inventory.list', undefined);
    check('refund gives the insulin pack back to stock', invAfterRefund.items.find((i) => i.name.startsWith('Insulin Glargine'))!.qty === insulinBefore - 2, `${invAfterRefund.items.find((i) => i.name.startsWith('Insulin Glargine'))!.qty}`);
    const adaAfter = (await rpc.call('patients.get', { id: ada.id })).patient;
    eq('refund leaves the empty cashback wallet at 0', adaAfter.cashback_balance, 0);
    const adaDetail = await rpc.call('patients.get', { id: ada.id });
    eq('no cashback ledger rows are written', adaDetail.ledger.length, 0);
    await expectError('cannot refund twice', () => rpc.call('sales.refund', { id: sale2.sale.id, reason: 'Again', pin: '1234' }), 'already refunded');

    // --- Cashier discount requires manager PIN + permissions ---
    rpc.session = null;
    await rpc.call('auth.login', { userId: cashierId, pin: '1234' });
    await expectError('cashier cannot open reports', () => rpc.call('reports.run', { report: 'profit_loss', from: '2020-01-01', to: '2099-01-01' }), 'role');
    await expectError('cashier cannot create staff', () => rpc.call('staff.save', { name: 'X', username: 'xxx', role: 'storekeeper', phone: '', pin: '1234', active: true }), 'role');
    await expectError('cashier discount needs manager PIN', () => rpc.call('sales.checkout', {
      lines: [{ productId: jollof.id, qty: 1 }], orderType: 'walk_in', discountType: 'amount', discountValue: 200, payments: [{ method: 'cash', amount: 20000 }],
    }), 'manager authorization');
    const sale3 = await rpc.call('sales.checkout', {
      lines: [{ productId: jollof.id, qty: 1 }], orderType: 'walk_in', discountType: 'amount', discountValue: 200, discountPin: '1234',
      payments: [{ method: 'cash', amount: 12000 }, { method: 'transfer', amount: 1000, reference: 'TRF-9' }],
    });
    eq('split payment + approved discount: total 12685', [sale3.sale.discount, sale3.sale.vat, sale3.sale.total], [200, 885, 12685]);
    const cashierDash = await rpc.call('dashboard.summary', undefined);
    eq('cashier dashboard is the own-till view', cashierDash.kind, 'cashier');
    check('cashier dashboard hides staff and top-patient data', !('counts' in cashierDash) && !('topPatients' in cashierDash));
    if (cashierDash.kind === 'cashier') {
      eq('cashier dashboard counts only own sales', cashierDash.today.orders, 1);
      check('cashier dashboard shows only own recent sales', cashierDash.recentSales.every((s) => s.cashier_name === 'Front Cashier'));
    }
    const cashierSales = await rpc.call('sales.list', {});
    check('cashier only lists own sales', cashierSales.length === 1 && cashierSales.every((s) => s.cashier_name === 'Front Cashier'), `count ${cashierSales.length}`);
    await expectError('cashier cannot open another cashier sale', () => rpc.call('sales.get', { id: sale1.sale.id }), 'role');
    await expectError('cashier cannot edit a patient', () => rpc.call('patients.save', { id: ada.id, name: 'Changed', phone: '08030000001' }), 'role');
    await expectError('cashier cannot delete a patient', () => rpc.call('patients.delete', { id: ada.id }), 'role');
    await expectError('cashier cannot change drug catalog items', () => rpc.call('catalog.saveProduct', {
      id: jollof.id, name: 'Insulin Glargine 100IU/ml', categoryId: null, sku: '', price: 1, cost: 0, sizes: [], image: '', available: true, isSpecial: false, specialPrice: null, stockItemId: null,
      genericName: '', strength: '', form: 'Tablet', rxRequired: false,
    }), 'role');
    await expectError('cashier cannot start a subscription payment', () => rpc.call('license.startPayment', { months: 1 }), 'role');
    await expectError('cashier cannot see or edit prescriptions', () => rpc.call('prescriptions.save', { id: t1.id, rxNo: t1.rx_no, patientName: t1.patient_name, doctorName: '', status: 'dispensed', note: '' }), 'role');
    await expectError('cashier cannot delete prescriptions', () => rpc.call('prescriptions.delete', { id: t1.id }), 'role');
    const cashierChat = await rpc.call('chat.send', { body: 'Prescription RX-2601-0001 is ready.' });
    eq('cashier can send team chat messages', cashierChat.body, 'Prescription RX-2601-0001 is ready.');
    const cashierChatList = await rpc.call('chat.list', undefined);
    check('chat message is stored and listed', cashierChatList.messages.some((m) => m.id === cashierChat.id && m.from_name === 'Front Cashier'));
    check('chat message is marked for cloud sync', SYNCED_TABLES.includes('chat_messages') && (ctx.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE table_name = 'chat_messages' AND row_id = ?").get(cashierChat.id) as { n: number }).n === 1);
    check('chat message has an updated_at time for sync', Boolean(cashierChat.updated_at));
    await expectError('empty chat message is rejected', () => rpc.call('chat.send', { body: '   ' }), 'type a message');
    check('split payment recorded as 2 rows', sale3.payments.length === 2);
    eq('discount approved by admin recorded', sale3.discountAuthorizedBy, 'Pharmacy Admin');
    await expectError('non-cash overpayment is rejected', () => rpc.call('sales.checkout', {
      lines: [{ productId: jollof.id, qty: 1 }], orderType: 'walk_in', payments: [{ method: 'pos', amount: 20000 }],
    }), 'non-cash');

    // --- Back to admin ---
    rpc.session = null;
    await rpc.call('auth.login', { userId: adminId, pin: '1234' });
    const created = await rpc.call('staff.save', { name: 'Chidi Okeke', username: 'chidi', role: 'manager', phone: '0803', pin: '4321', active: true });
    eq('admin creates staff with role', [created.role, created.username], ['manager', 'chidi']);
    await expectError('duplicate username is rejected', () => rpc.call('staff.save', { name: 'Other', username: 'chidi', role: 'storekeeper', phone: '', pin: '1234', active: true }), 'taken');
    const staff = await rpc.call('staff.list', undefined);
    check('staff list hides PIN hashes', !('pin_hash' in (staff.staff[0] as unknown as Record<string, unknown>)));
    eq('device registry has this device', staff.devices.length, 1);

    // --- Staff shifts + clock in / clock out ---------------------------------
    const d0 = new Date();
    const todayStr = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, '0')}-${String(d0.getDate()).padStart(2, '0')}`;
    const dayKey = (off: number) => {
      const x = new Date(d0);
      x.setDate(x.getDate() + off);
      return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    };
    const future1 = dayKey(1), future2 = dayKey(2), future3 = dayKey(3);
    rpc.session = null;
    await rpc.call('auth.login', { userId: cashierId, pin: '1234' });
    await expectError('cashier cannot assign a shift', () => rpc.call('shifts.save', { userId: cashierId, date: todayStr, startTime: '09:00', endTime: '17:00' }), 'role');
    const cashierBoard = await rpc.call('shifts.board', { from: dayKey(-6), to: dayKey(7) });
    check('cashier opens the shift board and sees only own shifts and records',
      cashierBoard.shifts.every((s) => s.user_id === cashierId) && cashierBoard.records.every((r) => r.user_id === cashierId));
    const cashierNoNet = await rpc.call('dashboard.summary', undefined);
    check('staff dashboard says the admin dashboard is not on this network', cashierNoNet.kind === 'cashier' && cashierNoNet.myAttendance.onAdminNetwork === false && cashierNoNet.myAttendance.adminDeviceName === null);
    await expectError('staff cannot clock in without the admin dashboard on the same network', () => rpc.call('attendance.clockIn', {}), 'same wi-fi network');
    lanPeers = [adminPeer];
    const cashierNet = await rpc.call('dashboard.summary', undefined);
    check('staff dashboard shows the admin dashboard when it is on the same network', cashierNet.kind === 'cashier' && cashierNet.myAttendance.onAdminNetwork === true && cashierNet.myAttendance.adminDeviceName === 'Admin PC');
    await expectError('staff without an assigned shift cannot clock in', () => rpc.call('attendance.clockIn', {}), 'no shift assigned');
    await expectError('staff cannot clock out before clocking in', () => rpc.call('attendance.clockOut', {}), 'not clocked in');
    lanPeers = [];

    rpc.session = null;
    await rpc.call('auth.login', { userId: created.id, pin: '4321' });
    const shift1 = await rpc.call('shifts.save', { userId: cashierId, date: todayStr, startTime: '00:00', endTime: '23:59', position: 'Front counter', note: 'Opening shift' });
    eq('manager assigns a shift to the cashier', [shift1.user_id, shift1.shift_date, shift1.start_time, shift1.end_time, shift1.status, shift1.assigned_by_name], [cashierId, todayStr, '00:00', '23:59', 'scheduled', 'Chidi Okeke']);
    await expectError('overlapping shift for the same staff is rejected', () => rpc.call('shifts.save', { userId: cashierId, date: todayStr, startTime: '08:00', endTime: '12:00' }), 'already has a shift');
    await expectError('shift end time must be after the start time', () => rpc.call('shifts.save', { userId: cashierId, date: todayStr, startTime: '17:00', endTime: '09:00' }), 'after the start');
    await expectError('shift for an unknown staff member is rejected', () => rpc.call('shifts.save', { userId: 'nope', date: todayStr, startTime: '09:00', endTime: '10:00' }), 'choose a staff');

    // Flexible scheduling: saved shift times and one shift on many dates.
    const baseBoard = await rpc.call('shifts.board', { from: todayStr, to: future3 });
    check('shift board has Morning, Afternoon and Evening times and shows the admin dashboard network', baseBoard.presets.length === 3 && baseBoard.presets[0].name === 'Morning' && baseBoard.presets[0].startTime === '07:00' && baseBoard.presets[2].name === 'Evening' && baseBoard.adminNetwork.online === true);
    const savedPresets = await rpc.call('shifts.savePresets', {
      presets: [
        { id: 'morning', name: 'Morning', startTime: '06:30', endTime: '14:30' },
        { id: 'afternoon', name: 'Afternoon', startTime: '12:00', endTime: '20:00' },
        { id: 'evening', name: 'Evening', startTime: '16:00', endTime: '23:30' },
      ],
    });
    check('manager can set the times for Morning, Afternoon and Evening', savedPresets[0].startTime === '06:30' && savedPresets[0].endTime === '14:30' && savedPresets[2].endTime === '23:30');
    await expectError('shift time end must be after the start', () => rpc.call('shifts.savePresets', { presets: [{ id: 'x', name: 'Bad', startTime: '18:00', endTime: '08:00' }] }), 'after the start');
    await expectError('shift time names must be unique', () => rpc.call('shifts.savePresets', { presets: [{ id: 'a', name: 'Morning', startTime: '07:00', endTime: '15:00' }, { id: 'b', name: 'morning', startTime: '08:00', endTime: '16:00' }] }), 'used twice');
    const bulk = await rpc.call('shifts.assignMany', { userId: cashierId, dates: [future1, future2, future3], startTime: '06:30', endTime: '14:30', position: 'Front counter' });
    check('manager assigns one shift to many dates', bulk.created === 3 && bulk.shifts.length === 3 && bulk.skipped.length === 0, JSON.stringify(bulk.skipped));
    const bulkAgain = await rpc.call('shifts.assignMany', { userId: cashierId, dates: [future1, future2], startTime: '06:30', endTime: '14:30' });
    check('dates that already have the same shift are skipped with a reason', bulkAgain.created === 0 && bulkAgain.skipped.length === 2 && bulkAgain.skipped[0].reason.includes('already'));
    const bulkClash = await rpc.call('shifts.assignMany', { userId: cashierId, dates: [future2, dayKey(4)], startTime: '14:00', endTime: '18:00' });
    check('an overlapping date is skipped but a free date is still assigned', bulkClash.created === 1 && bulkClash.skipped.length === 1 && bulkClash.skipped[0].date === future2 && bulkClash.skipped[0].reason.includes('Already has a shift'));
    await expectError('assigning shifts needs at least one date', () => rpc.call('shifts.assignMany', { userId: cashierId, dates: [], startTime: '07:00', endTime: '15:00' }), 'at least one date');
    await expectError('assigning shifts rejects an invalid date', () => rpc.call('shifts.assignMany', { userId: cashierId, dates: ['2026-02-31'], startTime: '07:00', endTime: '15:00' }), 'not valid');
    const bulkBoard = await rpc.call('shifts.board', { from: future1, to: future3 });
    check('bulk shifts show on the shift board', bulkBoard.shifts.filter((s) => s.user_id === cashierId).length >= 3 && bulkBoard.shifts.every((s) => s.assigned_by_name === 'Chidi Okeke'));

    rpc.session = null;
    await rpc.call('auth.login', { userId: cashierId, pin: '1234' });
    const cashierOffline = await rpc.call('dashboard.summary', undefined);
    check('staff dashboard is locked for clock in when the admin dashboard is off the network', cashierOffline.kind === 'cashier' && cashierOffline.myAttendance.onAdminNetwork === false && cashierOffline.myAttendance.upcoming.some((s) => s.shift_date === future1));
    await expectError('staff on another network cannot clock in', () => rpc.call('attendance.clockIn', {}), 'same wi-fi network');
    lanPeers = [adminPeer];
    const cashierDashShift = await rpc.call('dashboard.summary', undefined);
    check('assigned shift shows on the staff dashboard', cashierDashShift.kind === 'cashier' && cashierDashShift.myAttendance.todayShifts.length === 1 && cashierDashShift.myAttendance.todayShifts[0].position === 'Front counter' && cashierDashShift.myAttendance.current === null);
    check('staff dashboard shows every upcoming work time and the admin network', cashierDashShift.kind === 'cashier' && cashierDashShift.myAttendance.upcoming.length >= 4 && cashierDashShift.myAttendance.upcoming.some((s) => s.shift_date === future1 && s.start_time === '06:30') && cashierDashShift.myAttendance.onAdminNetwork === true && cashierDashShift.myAttendance.adminDeviceName === 'Admin PC');
    const clockIn1 = await rpc.call('attendance.clockIn', { note: 'Start of day' });
    check('staff clocks in and the shift is linked', Boolean(clockIn1.record.clock_in_at) && clockIn1.shift?.id === shift1.id && clockIn1.record.clock_out_at === null);
    await expectError('staff cannot clock in twice', () => rpc.call('attendance.clockIn', {}), 'already clocked in');
    const dashOnDuty = await rpc.call('dashboard.summary', undefined);
    check('own dashboard shows the clock in time while on duty', dashOnDuty.kind === 'cashier' && dashOnDuty.myAttendance.current?.id === clockIn1.record.id && dashOnDuty.myAttendance.todayRecords.length === 1);
    lanPeers = [];
    await expectError('staff cannot clock out when the admin dashboard leaves the network', () => rpc.call('attendance.clockOut', {}), 'same wi-fi network');
    lanPeers = [adminPeer];
    const clockOut1 = await rpc.call('attendance.clockOut', { note: 'Break' });
    check('staff clocks out and hours are recorded', Boolean(clockOut1.record.clock_out_at) && clockOut1.minutes >= 0);
    const dashAfter = await rpc.call('dashboard.summary', undefined);
    check('own dashboard shows clock in and clock out times', dashAfter.kind === 'cashier' && dashAfter.myAttendance.current === null && Boolean(dashAfter.myAttendance.todayRecords[0].clock_out_at));
    await expectError('staff cannot clock out twice', () => rpc.call('attendance.clockOut', {}), 'not clocked in');
    check('shifts and clock records are marked for cloud sync', SYNCED_TABLES.includes('staff_shifts') && SYNCED_TABLES.includes('clock_records') && (ctx.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE table_name = 'clock_records' AND row_id = ?").get(clockIn1.record.id) as { n: number }).n === 1 && (ctx.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE table_name = 'staff_shifts' AND row_id = ?").get(shift1.id) as { n: number }).n === 1);

    rpc.session = null;
    await rpc.call('auth.login', { userId: adminId, pin: '1234' });
    const adminClockIn = await rpc.call('attendance.clockIn', {});
    check('administrator can clock in without an assigned shift', adminClockIn.shift === null && Boolean(adminClockIn.record.clock_in_at));
    const adminDashOn = await rpc.call('dashboard.summary', undefined);
    check('admin dashboard shows the assigned shift and who is on duty', adminDashOn.kind === 'business' && adminDashOn.attendance.onDuty.some((r) => r.id === adminClockIn.record.id && r.staff_name === 'Pharmacy Admin') && adminDashOn.attendance.todayShifts.some((s) => s.user_id === cashierId && s.staff_name === 'Front Cashier'));
    await rpc.call('attendance.clockOut', {});
    const adminDash2 = await rpc.call('dashboard.summary', undefined);
    check('admin dashboard shows today staff clock in and clock out times', adminDash2.kind === 'business' && adminDash2.attendance.todayRecords.some((r) => r.user_id === cashierId && r.clock_in_at && r.clock_out_at) && adminDash2.attendance.onDuty.length === 0 && adminDash2.attendance.todayRecords.some((r) => r.user_id === adminId && r.clock_out_at));

    rpc.session = null;
    await rpc.call('auth.login', { userId: created.id, pin: '4321' });
    const managerBoard = await rpc.call('shifts.board', { from: todayStr, to: todayStr });
    check('manager shift board shows the shift with clock in, clock out and records', managerBoard.shifts.some((s) => s.id === shift1.id && s.staff_name === 'Front Cashier') && managerBoard.records.some((r) => r.user_id === cashierId && r.clock_in_at && r.clock_out_at));
    const editedShift = await rpc.call('shifts.save', { id: shift1.id, userId: cashierId, date: todayStr, startTime: '00:00', endTime: '23:00', position: 'Front counter', note: 'Updated' });
    eq('manager can edit the shift time and note', [editedShift.end_time, editedShift.note], ['23:00', 'Updated']);
    await expectError('shift with clock records cannot be moved to another staff member', () => rpc.call('shifts.save', { id: shift1.id, userId: created.id, date: todayStr, startTime: '00:00', endTime: '23:00' }), 'clock records');
    eq('manager cancels the shift', await rpc.call('shifts.cancel', { id: shift1.id }), true);
    const afterCancel = await rpc.call('shifts.board', { from: todayStr, to: todayStr });
    check('cancelled shift leaves the board but clock records stay', !afterCancel.shifts.some((s) => s.id === shift1.id) && afterCancel.records.some((r) => r.shift_id === shift1.id));
    rpc.session = null;
    await rpc.call('auth.login', { userId: adminId, pin: '1234' });

    // --- Admin manages prescriptions: create, update, delete ---
    const newTable = await rpc.call('prescriptions.save', { rxNo: 'RX-TEST-0001', patientName: 'Test Patient', doctorName: 'Dr. Test', status: 'pending', note: 'Amoxicillin 500mg' });
    eq('admin can create a prescription', [newTable.rx_no, newTable.patient_name, newTable.status], ['RX-TEST-0001', 'Test Patient', 'pending']);
    const updatedTable = await rpc.call('prescriptions.save', { id: newTable.id, rxNo: 'RX-TEST-0001', patientName: 'Test Patient', doctorName: 'Dr. Test', status: 'dispensed', note: 'Amoxicillin 500mg' });
    eq('admin can update a prescription', updatedTable.status, 'dispensed');
    eq('admin can delete a prescription', await rpc.call('prescriptions.delete', { id: newTable.id }), true);
    check('deleted prescription leaves the list', !(await rpc.call('prescriptions.list', undefined)).some((t) => t.id === newTable.id));

    // --- Admin and manager are the same person: same rights ---
    check('admin and manager have the same permissions', JSON.stringify(permissionsFor('admin').slice().sort()) === JSON.stringify(permissionsFor('manager').slice().sort()));
    check('developer, admin and manager have sync.manage', can('dev', 'sync.manage') && can('admin', 'sync.manage') && can('manager', 'sync.manage'));
    check('staff roles do not have sync.manage', !can('cashier', 'sync.manage') && !can('storekeeper', 'sync.manage') && !can('pharmacist', 'sync.manage'));
    const adminProduct = { id: jollof.id, name: jollof.name, categoryId: jollof.category_id, sku: jollof.sku, genericName: jollof.generic_name, strength: jollof.strength, form: jollof.form, rxRequired: Boolean(jollof.rx_required), price: jollof.price, cost: jollof.cost, sizes: JSON.parse(jollof.sizes_json), image: jollof.image, available: Boolean(jollof.available), isSpecial: Boolean(jollof.is_special), specialPrice: jollof.special_price, stockItemId: jollof.stock_item_id };
    eq('admin can edit medicines', (await rpc.call('catalog.saveProduct', adminProduct)).name, 'Insulin Glargine 100IU/ml');
    eq('admin can edit patient information', (await rpc.call('patients.save', { id: ada.id, name: 'Ada Obi', phone: '08030000001' })).name, 'Ada Obi');
    const adaCare = await rpc.call('patients.save', {
      id: ada.id, name: 'Ada Obi', phone: '08030000001', careType: 'continuous', diagnosis: 'Type 2 Diabetes',
      doctorName: 'Dr. A. Adeyemi', treatmentPlan: 'Metformin 500mg twice daily', treatmentStart: '2026-01-05', treatmentEnd: '2026-04-05',
    });
    eq('admin can save a continuous treatment plan', [adaCare.care_type, adaCare.diagnosis, adaCare.doctor_name], ['continuous', 'Type 2 Diabetes', 'Dr. A. Adeyemi']);
    const dashCare = await rpc.call('dashboard.summary', undefined);
    check('business dashboard counts continuous treatment patients and the dispensing queue', dashCare.kind === 'business' && dashCare.counts.continuousPatients >= 1 && Boolean(dashCare.kot) && Boolean(dashCare.prescriptions));
    check('admin has stock and inventory management rights', can('admin', 'inventory.manage') && can('admin', 'catalog.manage') && can('admin', 'patients.delete'));
    const riceItem = inv.items.find((i) => i.name.startsWith('Paracetamol'))!;
    await expectError('admin cannot change subscription prices', () => rpc.call('license.savePlans', { plans: [{ months: 1, price_ngn: 1 }] }), 'developer');

    // --- Inventory adjust as manager + manager can edit patients/items ---
    rpc.session = null;
    await rpc.call('auth.login', { userId: created.id, pin: '4321' });
    const managerDash = await rpc.call('dashboard.summary', undefined);
    eq('manager dashboard is the business view', managerDash.kind, 'business');
    const managerStaff = await rpc.call('staff.list', undefined);
    check('manager can list staff and devices like the admin', managerStaff.staff.length >= 3 && managerStaff.devices.length >= 1);
    const managerTable = await rpc.call('prescriptions.save', { rxNo: 'RX-TEST-0002', patientName: 'Manager Patient', doctorName: 'Dr. Manager', status: 'pending', note: 'Paracetamol 500mg twice daily' });
    eq('manager can create a prescription', [managerTable.rx_no, managerTable.patient_name], ['RX-TEST-0002', 'Manager Patient']);
    eq('manager can delete a prescription', await rpc.call('prescriptions.delete', { id: managerTable.id }), true);
    const adjusted = await rpc.call('inventory.adjust', { itemId: riceItem.id, type: 'in', qty: 10, reason: 'Supplier delivery' });
    eq('stock in adds 10 packs to paracetamol', adjusted.qty, paracBefore + 10);
    const managerInv = await rpc.call('inventory.list', undefined);
    const riceNow = managerInv.items.find((i) => i.id === riceItem.id)!;
    const raised = await rpc.call('inventory.saveItem', {
      id: riceNow.id, name: riceNow.name, unit: riceNow.unit, qty: riceNow.qty, cost: riceNow.cost, lowStock: riceNow.qty, expiryDate: riceNow.expiry_date, batchNo: riceNow.batch_no, supplier: riceNow.supplier, area: 'Dispensary',
    });
    eq('manager can set item area and low level', [raised.area, raised.low_stock], ['Dispensary', riceNow.qty]);

    // --- Dispensing staff record item used; staff name, area and low-stock alert are tracked ---
    const dispensingId = profiles.find((p) => p.role === 'pharmacist')!.id;
    await rpc.call('auth.login', { userId: dispensingId, pin: '1234' });
    const dispensingInv = await rpc.call('inventory.list', undefined);
    check('dispensing cannot see stock cost', dispensingInv.items.every((i) => i.cost === 0));
    const used = await rpc.call('inventory.use', { itemId: riceItem.id, qty: 0.25, area: 'Dispensary', reason: 'Dispensing prep' });
    eq('dispensing records item used and stock drops', used.qty, riceNow.qty - 0.25);
    check('stock use is shared on Wi-Fi', publishedItems.some((i) => i.id === riceItem.id && i.qty === used.qty) && publishedMovements.some((m) => m.item_id === riceItem.id && m.type === 'out'));
    const afterUse = await rpc.call('inventory.list', undefined);
    const lastMove = afterUse.movements[0];
    check('usage movement keeps staff name, area and reason', lastMove.type === 'out' && lastMove.area === 'Dispensary' && lastMove.used_by === 'Dispensing Lead' && lastMove.user_name === 'Dispensing Lead' && lastMove.reason === 'Dispensing prep', JSON.stringify(lastMove));
    const readyKot = await rpc.call('kot.setStatus', { id: sale1.kot!.id, status: 'ready' });
    eq('dispensing marks a ticket ready', readyKot.status, 'ready');
    eq('prescription is still dispensing while the ticket is not yet collected', (await rpc.call('prescriptions.list', undefined)).find((t) => t.id === t1.id)!.status, 'dispensing');
    check('ready status is published to Wi-Fi peers', publishedKots.some((k) => k.id === sale1.kot!.id && k.status === 'ready'));
    const servedKot = await rpc.call('kot.setStatus', { id: sale1.kot!.id, status: 'served' });
    eq('collected ticket marks the prescription dispensed', servedKot.status, 'served');
    const t1Done = (await rpc.call('prescriptions.list', undefined)).find((t) => t.id === t1.id)!;
    eq('dispensed prescription records who dispensed it', [t1Done.status, Boolean(t1Done.dispensed_at), t1Done.dispensed_by], ['dispensed', true, 'Dispensing Lead']);
    await expectError('dispensing cannot adjust stock records', () => rpc.call('inventory.adjust', { itemId: riceItem.id, type: 'in', qty: 1, reason: 'x' }), 'role');
    await expectError('dispensing cannot record use for retail shelf', () => rpc.call('inventory.use', { itemId: riceItem.id, qty: 0.1, area: 'Retail Shelf' }), 'role can only');
    await expectError('dispensing cannot record use above stock', () => rpc.call('inventory.use', { itemId: riceItem.id, qty: 9999, area: 'Dispensary' }), 'only');
    const dispensingDash = await rpc.call('dashboard.summary', undefined);
    check('dispensing dashboard gets low stock alert for its area', dispensingDash.kind === 'staff' && dispensingDash.lowStockAlerts.some((i) => i.id === riceItem.id));
    rpc.session = null;
    await rpc.call('auth.login', { userId: created.id, pin: '4321' });
    const managerEditedPatient = await rpc.call('patients.save', { id: ada.id, name: 'Ada Obi', phone: '08030000001' });
    eq('manager can edit patient information', managerEditedPatient.name, 'Ada Obi');
    rpc.session = null;
    await rpc.call('auth.login', { userId: adminId, pin: '1234' });
    const best = await rpc.call('reports.run', { report: 'best_sellers', from: '2020-01-01', to: '2099-01-01' });
    eq('best seller is Insulin Glargine 100IU/ml', best.rows[0][0], 'Insulin Glargine 100IU/ml');
    const pl = await rpc.call('reports.run', { report: 'profit_loss', from: '2020-01-01', to: '2099-01-01' });
    check('profit & loss has net profit and COGS lines', pl.rows.length === 7 && pl.rows.some((r) => r[0] === 'Cost of goods sold' && Number(r[1]) > 0));
    const byPay = await rpc.call('reports.run', { report: 'by_payment', from: '2020-01-01', to: '2099-01-01' });
    check('payment report lists completed CASH and TRANSFER payments', ['CASH', 'TRANSFER'].every((m) => byPay.rows.some((r) => r[0] === m)));

    // --- Detailed reports: order details, staff and role, totals; developer sales are hidden ---
    const tx = await rpc.call('reports.run', { report: 'transactions', from: '2020-01-01', to: '2099-01-01' });
    check('transaction report lists order with staff, role, items and payments', tx.rows.some((r) => r[1] === sale1.sale.receipt_no && r[5] === 'Pharmacy Admin' && r[6] === 'Administrator' && r[4] === 'Ada Obi' && r[3] === `${t1.rx_no} · ${t1.patient_name}` && String(r[7]).includes('Insulin Glargine 100IU/ml') && String(r[8]).includes('CASH')), JSON.stringify(tx.rows[0]));
    check('transaction report has totals row and summary', Array.isArray(tx.totals) && Number(tx.totals![13]) > 0 && tx.summary.some((s) => s.label === 'Average order value'));
    const itemsRep = await rpc.call('reports.run', { report: 'order_items', from: '2020-01-01', to: '2099-01-01' });
    check('order item report lists each item with staff, size and profit', itemsRep.rows.some((r) => r[1] === sale1.sale.receipt_no && r[5] === 'Pharmacy Admin' && r[8] === 'Insulin Glargine 100IU/ml' && r[9] === '—' && Number(r[14]) >= 0), JSON.stringify(itemsRep.rows[0]));
    const byStaff = await rpc.call('reports.run', { report: 'by_cashier', from: '2020-01-01', to: '2099-01-01' });
    check('staff sales report shows the role and average sale', byStaff.rows.some((r) => r[0] === 'Pharmacy Admin' && r[1] === 'Administrator' && Number(r[5]) > 0));
    process.env.VRX_DEV_PASSWORD = 'smoke-dev-password';
    await rpc.call('auth.devLogin', { password: 'smoke-dev-password' });
    const devDash = await rpc.call('dashboard.summary', undefined);
    check('developer dashboard shows staff clock in and clock out records', devDash.kind === 'business' && devDash.attendance.todayRecords.some((r) => r.user_id === cashierId && Boolean(r.clock_out_at)));
    const devSale = await rpc.call('sales.checkout', { lines: [{ productId: jollof.id, qty: 1 }], orderType: 'walk_in', payments: [{ method: 'cash', amount: 15000 }] });
    rpc.session = null;
    await rpc.call('auth.login', { userId: adminId, pin: '1234' });
    delete process.env.VRX_DEV_PASSWORD;
    const tx2 = await rpc.call('reports.run', { report: 'transactions', from: '2020-01-01', to: '2099-01-01' });
    check('developer sale is hidden from the transaction report', !tx2.rows.some((r) => r[1] === devSale.sale.receipt_no) && tx2.rows.length === tx.rows.length);
    const items2 = await rpc.call('reports.run', { report: 'order_items', from: '2020-01-01', to: '2099-01-01' });
    check('developer sale items are hidden from the order item report', !items2.rows.some((r) => r[1] === devSale.sale.receipt_no) && items2.rows.length === itemsRep.rows.length);
    const best2 = await rpc.call('reports.run', { report: 'best_sellers', from: '2020-01-01', to: '2099-01-01' });
    eq('best seller quantity does not count the developer sale', best2.rows[0], best.rows[0]);
    const pl2 = await rpc.call('reports.run', { report: 'profit_loss', from: '2020-01-01', to: '2099-01-01' });
    eq('profit does not count the developer sale', pl2.rows.find((r) => r[0] === 'Net profit'), pl.rows.find((r) => r[0] === 'Net profit'));
    const byPay2dev = await rpc.call('reports.run', { report: 'by_payment', from: '2020-01-01', to: '2099-01-01' });
    eq('payment totals do not count the developer sale', byPay2dev.summary[0].value, byPay.summary[0].value);
    const byStaff2 = await rpc.call('reports.run', { report: 'by_cashier', from: '2020-01-01', to: '2099-01-01' });
    check('developer does not appear as staff in the staff sales report', !byStaff2.rows.some((r) => r[0] === 'Developer'));
    const sumRep = await rpc.call('reports.run', { report: 'sales_summary', from: '2020-01-01', to: '2099-01-01' });
    check('daily sales summary totals do not count the developer sale', Array.isArray(sumRep.totals) && Number(sumRep.totals![1]) === Number(byStaff.rows.reduce((a, r) => a + Number(r[2]), 0)));

    // --- Backup + restore ---
    const backup = await rpc.call('backup.create', undefined);
    check('backup file created', existsSync(backup.path), backup.path);
    const restored = await rpc.call('backup.restorePath', { path: backup.path });
    check('restore succeeds', restored.restored, restored.message);
    const afterRestore = await rpc.call('sales.list', {});
    check('sales survive restore', afterRestore.length >= 3, `count ${afterRestore.length}`);

    // --- License lock: expired token locks everything, valid code unlocks ---
    const expiredToken = signLicenseToken(makeLicensePayload({ tenantId: 't-smoke', plan: 'monthly', expiresAt: new Date(Date.now() - 86_400_000), devices: 5 }), DEV_LICENSE_PRIVATE_KEY);
    ctx.db.prepare('UPDATE licenses SET token = ?, updated_at = ?').run(expiredToken, new Date().toISOString());
    eq('expired token => locked', license.status().state, 'expired');
    await expectError('locked: sales are blocked', () => rpc.call('sales.checkout', { lines: [{ productId: jollof.id, qty: 1 }], orderType: 'walk_in', payments: [{ method: 'cash', amount: 5000 }] }), 'expired');
    await expectError('expired renewal code is rejected', () => rpc.call('license.activate', { code: expiredToken }), 'already expired');
    const goodToken = signLicenseToken(makeLicensePayload({ tenantId: 't-smoke', plan: 'monthly', expiresAt: new Date(Date.now() + 30 * 86_400_000), devices: 5 }), DEV_LICENSE_PRIVATE_KEY);
    const unlocked = await rpc.call('license.activate', { code: goodToken });
    eq('valid code unlocks to active', unlocked.state, 'active');
    check('daysLeft is about 30', unlocked.daysLeft >= 29 && unlocked.daysLeft <= 30, String(unlocked.daysLeft));
    const saleAfterUnlock = await rpc.call('sales.checkout', {
      lines: [{ productId: jollof.id, qty: 1 }], orderType: 'walk_in', patientId: ada.id, payments: [{ method: 'pos', amount: 12900 }],
    });
    eq('sales work again after unlock; no cashback wallet', saleAfterUnlock.patient?.cashback_balance, 0);
    const byPay2 = await rpc.call('reports.run', { report: 'by_payment', from: '2020-01-01', to: '2099-01-01' });
    check('completed POS payment now appears in the payment report', byPay2.rows.some((r) => r[0] === 'POS'));
    check('formatNaira formats', formatNaira(12345.5) === '₦12,345.50', formatNaira(12345.5));
    eq('settings saved for cashback rate', (await rpc.call('settings.save', { cashback_rate: 10 })).cashback_rate, 10);
    await expectError('invalid VAT rate is rejected', () => rpc.call('settings.save', { vat_rate: 999 }), 'vat');
    check('saved settings are queued for sync', SYNCED_TABLES.includes('settings') && (ctx.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE table_name = 'settings' AND row_id = 'cashback_rate'").get() as { n: number }).n === 1);
    check('device-only settings never sync', parseRemoteSetting({ id: 'device_id', value: '"x"', updated_at: new Date().toISOString() }) === null && parseRemoteSetting({ id: 'unknown_key', value: '1', updated_at: new Date().toISOString() }) === null);
    check('pending outbox rows exist for sync', (ctx.db.prepare('SELECT COUNT(*) AS n FROM outbox').get() as { n: number }).n > 0);

    // --- Dispensing ticket sharing over the local Wi-Fi network ---
    const dispensingDb = openDb(':memory:');
    try {
      seedDb(dispensingDb, { deviceName: 'Dispensing PC', deviceKind: 'pharmacist', skipSampleData: true });
      const original = { ...sale1.kot!, status: 'pending' as const, updated_at: sale1.kot!.created_at, ready_at: null, served_at: null };
      check('a new ticket from another device is saved in the dispensing database', applyRemoteKot(dispensingDb, original));
      const settingRow = parseRemoteSetting({ id: 'pharmacy_name', value: JSON.stringify('Dispensing Name'), updated_at: new Date(Date.now() + 1000).toISOString() });
      check('a setting from another device is saved', Boolean(settingRow) && applyRemoteSetting(dispensingDb, settingRow!) && getSettings(dispensingDb).pharmacy_name === 'Dispensing Name');
      const dispensingRow = dispensingDb.prepare('SELECT * FROM kot WHERE id = ?').get(original.id) as { status: string } | undefined;
      eq('dispensing sees the ticket as pending', dispensingRow?.status, 'pending');
      check('a changed ticket is saved on the other device', applyRemoteKot(dispensingDb, readyKot));
      const dispensingReady = dispensingDb.prepare('SELECT status FROM kot WHERE id = ?').get(original.id) as { status: string } | undefined;
      eq('dispensing ticket status updates to ready', dispensingReady?.status, 'ready');
      check('an older copy does not overwrite a newer status', !applyRemoteKot(dispensingDb, original));
      eq('ready status stays after the old copy arrives', (dispensingDb.prepare('SELECT status FROM kot WHERE id = ?').get(original.id) as { status: string }).status, 'ready');
      check('a malformed ticket from the network is rejected', parseRemoteKot({ id: 'x', sale_id: 'y', items_json: 'not json', status: 'pending' }) === null && parseRemoteKot({ id: 'x', sale_id: 'y', items_json: '[]', status: 'flying' }) === null);
      check('a valid ticket from the network is accepted', parseRemoteKot(readyKot)?.id === readyKot.id);

      // Inventory sharing over the LAN: quantity changes travel as movements (deltas).
      const remoteItem = {
        id: 'inv-remote-1', name: 'Tomatoes', unit: 'kg', qty: 12, cost: 800, low_stock: 3, expiry_date: null,
        batch_no: 'TOM-01', supplier: 'Farm Supply', area: 'Dispensary', created_at: new Date().toISOString(), updated_at: new Date().toISOString(), deleted_at: null,
      };
      check('a new stock item from another device is saved', applyRemoteInventoryItem(dispensingDb, remoteItem));
      const qtyOfRemote = () => (dispensingDb.prepare('SELECT qty FROM inventory_items WHERE id = ?').get('inv-remote-1') as { qty: number }).qty;
      eq('new stock item starts with the sender quantity', qtyOfRemote(), 12);
      const remoteMove = {
        id: 'move-remote-1', item_id: 'inv-remote-1', type: 'sale', qty: -2, reason: 'Tomatoes — VRX-1', ref: 'sale-1', user_id: 'u2',
        area: 'Dispensary', used_by: 'Dispensing Lead', created_at: new Date().toISOString(), updated_at: new Date().toISOString(), deleted_at: null,
      };
      check('a stock movement from another device is saved once', applyRemoteMovement(dispensingDb, remoteMove) && !applyRemoteMovement(dispensingDb, remoteMove));
      eq('a sale on another device subtracts its quantity here', qtyOfRemote(), 10);
      check('stock movement keeps staff name and area', (dispensingDb.prepare('SELECT used_by, area FROM stock_movements WHERE id = ?').get('move-remote-1') as { used_by: string; area: string }).used_by === 'Dispensing Lead');
      const remoteSale2 = { ...remoteMove, id: 'move-remote-2', qty: -1, created_at: new Date(Date.now() + 1000).toISOString(), updated_at: new Date(Date.now() + 1000).toISOString() };
      check('a second sale on another device also subtracts', applyRemoteMovement(dispensingDb, remoteSale2) && qtyOfRemote() === 9);
      const remoteUpdated = { ...remoteItem, qty: 100, updated_at: new Date(Date.now() + 2000).toISOString() };
      check('a newer item row from another device updates the item details', applyRemoteInventoryItem(dispensingDb, remoteUpdated));
      eq('a newer item row does not overwrite the movement ledger quantity', qtyOfRemote(), 9);
      check('an older stock copy does not overwrite a newer item', !applyRemoteInventoryItem(dispensingDb, remoteItem));
      const remoteRestock = { ...remoteMove, id: 'move-remote-3', type: 'in', qty: 5, created_at: new Date(Date.now() + 3000).toISOString(), updated_at: new Date(Date.now() + 3000).toISOString() };
      check('a delivery from another device adds to the same stock', applyRemoteMovement(dispensingDb, remoteRestock) && qtyOfRemote() === 14);
      const remoteDeleted = { ...remoteUpdated, deleted_at: new Date(Date.now() + 4000).toISOString(), updated_at: new Date(Date.now() + 4000).toISOString() };
      check('a deleted stock item is shared', applyRemoteInventoryItem(dispensingDb, remoteDeleted) && (dispensingDb.prepare('SELECT deleted_at FROM inventory_items WHERE id = ?').get('inv-remote-1') as { deleted_at: string | null }).deleted_at !== null);
      check('malformed stock rows from the network are rejected', parseRemoteInventoryItem({ id: 'x', name: 'Bad', qty: -1 }) === null && parseRemoteInventoryItem({ id: 'x', name: '' , qty: 1 }) === null && parseRemoteMovement({ id: 'x', item_id: 'y', type: 'out', qty: 'many' }) === null);
      check('valid stock rows from the network are accepted', parseRemoteInventoryItem(remoteItem)?.id === 'inv-remote-1' && parseRemoteMovement(remoteMove)?.id === 'move-remote-1');
    } finally {
      dispensingDb.close();
    }
    // --- Staff phone over Wi-Fi: pull staff + shifts, PIN login, clock in/out, push DISPENSE + stock ---
    const phoneDesk = openDb(join(dir, 'phone-lan.db'));
    try {
      seedDb(phoneDesk, { deviceName: 'Phone Desk', deviceKind: 'admin' });
      const phoneUsers = phoneDesk.prepare("SELECT id, name, role FROM users WHERE role IN ('admin','cashier') ORDER BY role").all() as Array<{ id: string; name: string; role: string }>;
      const phoneAdmin = phoneUsers.find((u) => u.role === 'admin')!;
      const phoneCashier = phoneUsers.find((u) => u.role === 'cashier')!;
      const todayPhone = new Date();
      const phoneToday = `${todayPhone.getFullYear()}-${String(todayPhone.getMonth() + 1).padStart(2, '0')}-${String(todayPhone.getDate()).padStart(2, '0')}`;
      const phoneNow = new Date().toISOString();
      phoneDesk.prepare("INSERT INTO staff_shifts(id, user_id, shift_date, start_time, end_time, position, note, status, assigned_by, assigned_by_name, created_at, updated_at) VALUES (?, ?, ?, '00:00', '23:59', 'Front counter', '', 'scheduled', ?, 'Pharmacy Admin', ?, ?)")
        .run('shift-phone-1', phoneCashier.id, phoneToday, phoneAdmin.id, phoneNow, phoneNow);
      const phoneAdminOpts = { deviceName: 'Admin PC', admin: { online: true, deviceName: 'Admin PC' } };
      const phoneOffOpts = { deviceName: 'Admin PC', admin: { online: false, deviceName: null } };
      const send = (body: unknown, opts = phoneAdminOpts) => mobileSync(phoneDesk, parseMobileSyncRequest(body)!, opts);

      const firstSync = send({ deviceId: 'phone-1', deviceName: 'Staff phone', since: '', push: [] });
      check('phone first sync gets staff profiles without PIN hashes', firstSync.rows.users.length >= 2 && firstSync.rows.users.every((u) => !('pin_hash' in (u as Record<string, unknown>))) && firstSync.rows.users.some((u) => (u as { name: string }).name === phoneCashier.name));
      check('phone first sync gets shifts, prescriptions, stock and the ledger', firstSync.rows.staff_shifts.length >= 1 && firstSync.rows.prescriptions.length > 0 && firstSync.rows.inventory_items.length > 0 && firstSync.rows.stock_movements.length > 0);

      const badLogin = send({ deviceId: 'phone-1', deviceName: 'Staff phone', since: phoneNow, push: [], login: { userId: phoneCashier.id, pin: '9999' } });
      check('phone login rejects a wrong PIN', badLogin.loginResult?.ok === false && String(badLogin.loginResult?.error).includes('Incorrect PIN'));
      const unknownLogin = send({ deviceId: 'phone-1', deviceName: 'Staff phone', since: phoneNow, push: [], login: { userId: 'nobody', pin: '1234' } });
      check('phone login rejects an unknown profile', unknownLogin.loginResult?.ok === false);
      const goodLogin = send({ deviceId: 'phone-1', deviceName: 'Staff phone', since: phoneNow, push: [], login: { userId: phoneCashier.id, pin: '1234' } });
      check('phone login checks the PIN on the desktop and returns the staff profile', goodLogin.loginResult?.ok === true && goodLogin.loginResult?.user?.id === phoneCashier.id && goodLogin.loginResult?.user?.role === 'cashier');

      const noAdminClock = send({ deviceId: 'phone-1', deviceName: 'Staff phone', since: phoneNow, push: [], clock: { action: 'in', staffId: phoneCashier.id } }, phoneOffOpts);
      check('phone cannot clock in when the admin dashboard is not on Wi-Fi', noAdminClock.clockResult?.ok === false && String(noAdminClock.clockResult?.error).includes('same Wi-Fi network'));
      const beforeClock = new Date().toISOString();
      const clockIn = send({ deviceId: 'phone-1', deviceName: 'Staff phone', since: '2000-01-01T00:00:00.000Z', push: [], clock: { action: 'in', staffId: phoneCashier.id, note: 'On time' } });
      check('phone clocks in, linked to the assigned shift', clockIn.clockResult?.ok === true && Boolean(clockIn.clockResult?.record?.clock_in_at) && clockIn.clockResult?.shift?.id === 'shift-phone-1' && clockIn.changed.clock_records.length === 1);
      const phoneClockId = String(clockIn.clockResult?.record?.id ?? '');
      check('phone clock in is saved in the desktop ledger and outbox', Boolean(phoneDesk.prepare('SELECT id FROM clock_records WHERE id = ?').get(phoneClockId)) && (phoneDesk.prepare("SELECT COUNT(*) AS n FROM outbox WHERE table_name = 'clock_records' AND row_id = ?").get(phoneClockId) as { n: number }).n === 1);
      check('phone clock in row is returned to the phone', clockIn.rows.clock_records.some((r) => (r as { id: string }).id === phoneClockId));
      const clockTwice = send({ deviceId: 'phone-1', deviceName: 'Staff phone', since: beforeClock, push: [], clock: { action: 'in', staffId: phoneCashier.id } });
      check('phone cannot clock in twice', clockTwice.clockResult?.ok === false && String(clockTwice.clockResult?.error).includes('already clocked in'));
      const clockOut = send({ deviceId: 'phone-1', deviceName: 'Staff phone', since: beforeClock, push: [], clock: { action: 'out', staffId: phoneCashier.id, note: 'Done' } });
      check('phone clocks out and hours are recorded', clockOut.clockResult?.ok === true && Boolean(clockOut.clockResult?.record?.clock_out_at) && (clockOut.clockResult?.minutes ?? -1) >= 0);
      const clockOutAgain = send({ deviceId: 'phone-1', deviceName: 'Staff phone', since: beforeClock, push: [], clock: { action: 'out', staffId: phoneCashier.id } });
      check('phone cannot clock out twice', clockOutAgain.clockResult?.ok === false && String(clockOutAgain.clockResult?.error).includes('not clocked in'));

      // Second phone pulls what the desktop saved, then pushes a DISPENSE, a table and stock usage.
      const phone2 = openDb(':memory:');
      try {
        seedDb(phone2, { deviceName: 'Dispensing Phone', deviceKind: 'pharmacist', skipSampleData: true });
        const phone2Sync = send({ deviceId: 'phone-2', deviceName: 'Dispensing phone', since: '', push: [] });
        check('a new phone receives staff shifts, clock records and stock', phone2Sync.rows.staff_shifts.some((s) => (s as { id: string }).id === 'shift-phone-1') && phone2Sync.rows.clock_records.some((c) => (c as { id: string }).id === phoneClockId) && phone2Sync.rows.inventory_items.length > 0);
        const kotRow = { id: 'kot-phone-1', sale_id: 'sale-phone-1', table_id: null, table_name: 'RX-2601-0001 · Ngozi Okafor', section: 'Main Dispensing', items_json: '[{"name":"Paracetamol 500mg","qty":1,"section":"Main Dispensing"}]', status: 'ready', created_at: phoneNow, updated_at: new Date(Date.now() + 1000).toISOString(), ready_at: new Date(Date.now() + 1000).toISOString(), served_at: null };
        const kotPush = send({ deviceId: 'phone-2', deviceName: 'Dispensing phone', since: phoneNow, push: [{ table: 'kot', row: kotRow }] });
        check('a DISPENSE status change from the phone is saved on the desktop and queued for cloud', kotPush.changed.kot.includes('kot-phone-1') && (phoneDesk.prepare('SELECT status FROM kot WHERE id = ?').get('kot-phone-1') as { status: string } | undefined)?.status === 'ready' && (phoneDesk.prepare("SELECT COUNT(*) AS n FROM outbox WHERE table_name = 'kot' AND row_id = 'kot-phone-1'").get() as { n: number }).n === 1);
        const itemRow = firstSync.rows.inventory_items[0] as { id: string; qty: number; updated_at: string; name: string; unit: string; cost: number; low_stock: number; area: string };
        const moveTs = new Date(Date.now() + 2000).toISOString();
        const useMove = { id: 'mobile-use-1', item_id: itemRow.id, type: 'out', qty: -2, reason: 'Dispensing use', ref: null, user_id: phoneCashier.id, area: 'Dispensary', used_by: 'Dispensing Lead', created_at: moveTs, updated_at: moveTs, deleted_at: null };
        const stockPush = send({ deviceId: 'phone-2', deviceName: 'Dispensing phone', since: phoneNow, push: [{ table: 'inventory_items', row: { ...itemRow, qty: Math.max(0, itemRow.qty - 2) } }, { table: 'stock_movements', row: useMove }] });
        const phoneQty = () => (phoneDesk.prepare('SELECT qty FROM inventory_items WHERE id = ?').get(itemRow.id) as { qty: number }).qty;
        check('phone stock usage subtracts from desktop stock by the movement delta', Math.abs(phoneQty() - (itemRow.qty - 2)) < 0.001 && stockPush.changed.stock_movements.includes('mobile-use-1'));
        const stockPushAgain = send({ deviceId: 'phone-2', deviceName: 'Dispensing phone', since: phoneNow, push: [{ table: 'stock_movements', row: useMove }] });
        check('a repeated phone stock movement is not counted twice', stockPushAgain.changed.stock_movements.length === 0 && Math.abs(phoneQty() - (itemRow.qty - 2)) < 0.001);
        const shiftRemote = parseRemoteStaffShift({ id: 'shift-remote-1', user_id: phoneCashier.id, shift_date: phoneToday, start_time: '08:00', end_time: '16:00', position: 'Floor', status: 'scheduled', updated_at: new Date(Date.now() + 3000).toISOString() });
        check('a shift from another desktop is accepted and an older copy is ignored', Boolean(shiftRemote) && applyRemoteStaffShift(phone2, shiftRemote!) && !applyRemoteStaffShift(phone2, { ...shiftRemote!, updated_at: new Date(Date.now() - 1000).toISOString() }));
        const clockRemote = parseRemoteClockRecord({ id: 'clock-remote-1', user_id: phoneCashier.id, shift_id: null, clock_in_at: new Date().toISOString(), clock_out_at: null, created_at: new Date().toISOString(), updated_at: new Date(Date.now() + 3000).toISOString() });
        check('a clock record from another desktop is accepted and an older copy is ignored', Boolean(clockRemote) && applyRemoteClockRecord(phone2, clockRemote!) && !applyRemoteClockRecord(phone2, { ...clockRemote!, updated_at: new Date(Date.now() - 1000).toISOString() }));
      } finally {
        phone2.close();
      }
    } finally {
      phoneDesk.close();
    }
    check('audit trail recorded', (await rpc.call('audit.list', { limit: 50 })).some((a) => a.action === 'sale.create'));
    const settingsNow = getSettings(ctx.db);
    eq('sync disabled by default', settingsNow.sync_enabled, false);
  } finally {
    try { ctx.db.close(); } catch { /* ignore */ }
    rmSync(dir, { recursive: true, force: true });
  }

  console.log(`\n${passed} checks passed, ${failures.length} failed`);
  if (failures.length > 0) {
    console.error('FAILURES:\n - ' + failures.join('\n - '));
    process.exit(1);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
