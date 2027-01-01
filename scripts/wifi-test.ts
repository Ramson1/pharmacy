/**
 * Wi-Fi test: three desktop apps running at the same time, each with its own database,
 * and five staff phones talking to them over the same HTTP protocol the mobile app uses.
 * Run: npx tsx scripts/wifi-test.ts
 *
 * It checks: port fallback (47832 and up), ping, staff sign in, permission checks,
 * phone push + pull sync, many phones at the same time, and desktop-to-desktop discovery.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getSettings, openDb, seedDb, type Db } from '../apps/desktop/src/main/db';
import { LicenseManager } from '../apps/desktop/src/main/license';
import { RpcServer, type RpcContext } from '../apps/desktop/src/main/rpc';
import { LanChat } from '../apps/desktop/src/main/lan-chat';
import type { SyncWorker } from '../apps/desktop/src/main/sync';

let passed = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) { passed++; console.log(`  ok   ${name}`); }
  else { failures.push(`${name}${detail ? ' — ' + detail : ''}`); console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`); }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function httpJson(url: string, body?: unknown, timeoutMs = 8000): Promise<{ status: number; data: any }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, body === undefined
      ? { signal: ctrl.signal }
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

interface Desk {
  name: string;
  dir: string;
  db: Db;
  rpc: RpcServer;
  lan: LanChat;
  port: number;
  userId: string;
}

async function startDesk(name: string, role: 'admin' | 'cashier' | 'pharmacist'): Promise<Desk> {
  const dir = mkdtempSync(join(tmpdir(), 'mf-wifi-'));
  const dbPath = join(dir, 'vitarx.db');
  const db = openDb(dbPath);
  seedDb(db, { deviceName: name, deviceKind: 'admin' });
  const license = new LicenseManager(db, dir, null, () => {});
  license.ensureTrial();
  const stubSync = {} as SyncWorker;
  const ctx: RpcContext = {
    db,
    dbPath,
    backupDir: join(dir, 'backups'),
    appVersion: '0.1.0',
    platform: 'test',
    getLicense: () => license,
    sync: () => stubSync,
    lanChat: () => ({
      peers: () => desk.lan.peers(),
      publish: () => {},
      publishKot: () => {},
      publishInventoryItem: () => {},
      publishInventoryMovement: () => {},
      publishShift: () => {},
      publishClockRecord: () => {},
      publishSettings: () => {},
      info: () => desk.lan.info(),
    }),
    emit: () => {},
    pickSavePath: async () => null,
    pickOpenPath: async () => null,
    replaceDb: (next) => { ctx.db = next; license.setDb(next); },
  };
  const rpc = new RpcServer(ctx);
  const profiles = (await rpc.call('auth.profiles', undefined)) as Array<{ id: string; role: string }>;
  const user = profiles.find((p) => p.role === role)!;
  await rpc.call('auth.login', { userId: user.id, pin: '1234' });
  let lan!: LanChat;
  lan = new LanChat({
    getDb: () => ctx.db,
    getDeviceId: () => getSettings(ctx.db).device_id,
    getDeviceName: () => getSettings(ctx.db).device_name || name,
    getSession: () => (rpc.session ? { id: rpc.session.id, name: rpc.session.name, role: rpc.session.role } : null),
    rpcAs: async (phoneUser, method, params) => {
      // Same as the real desktop app: a phone runs actions with the same role checks.
      const server = new RpcServer(ctx);
      server.session = { id: phoneUser.id, name: phoneUser.name, role: phoneUser.role, username: phoneUser.username ?? '' };
      return await server.call(method as never, params as never);
    },
    emit: () => {},
  });
  const desk: Desk = { name, dir, db, rpc, lan, port: 0, userId: user.id };
  lan.start();
  for (let i = 0; i < 60 && desk.port === 0; i++) {
    await sleep(100);
    desk.port = lan.info().port;
  }
  return desk;
}

async function main(): Promise<void> {
  console.log('Start 3 desktop apps at the same time');
  const desks: Desk[] = [];
  try {
    desks.push(await startDesk('Admin Desk', 'admin'));
    desks.push(await startDesk('Cashier Desk', 'cashier'));
    desks.push(await startDesk('Dispensing Desk', 'pharmacist'));
    const [d1, d2, d3] = desks;

    console.log('Ports and ping');
    const ports = desks.map((d) => d.port);
    check('every desktop opened an HTTP port', ports.every((p) => p >= 47832 && p <= 47841), ports.join(','));
    check('every desktop got its own port', new Set(ports).size === desks.length, ports.join(','));
    for (const d of desks) {
      const ping = await httpJson(`http://127.0.0.1:${d.port}/mobile/ping`);
      check(`ping ${d.name}`, ping.status === 200 && ping.data?.ok === true && ping.data?.deviceName === d.name, JSON.stringify(ping.data));
    }
    check('admin desk reports the admin dashboard online', (await httpJson(`http://127.0.0.1:${d1.port}/mobile/ping`)).data?.adminOnline === true);
    const ping3 = (await httpJson(`http://127.0.0.1:${d3.port}/mobile/ping`)).data;
    check('every ping reply states the admin dashboard state', typeof ping3?.adminOnline === 'boolean' && (ping3.adminOnline ? typeof ping3.adminDeviceName === 'string' : ping3.adminDeviceName === null), JSON.stringify(ping3));

    console.log('5 phones sign in over Wi-Fi');
    const phone = (id: string, since = '') => ({ deviceId: id, deviceName: `Phone ${id}`, since, push: [] as Array<{ table: string; row: Record<string, unknown> }> });
    const login = async (port: number, userId: string, pin: string) =>
      (await httpJson(`http://127.0.0.1:${port}/mobile/sync`, { ...phone('login'), login: { userId, pin } })).data;
    const profilesOf = (d: Desk) => d.db.prepare("SELECT id, name, role FROM users WHERE deleted_at IS NULL AND role != 'dev'").all() as Array<{ id: string; name: string; role: string }>;

    const adminP = profilesOf(d1).find((u) => u.role === 'admin')!;
    const cashierP = profilesOf(d2).find((u) => u.role === 'cashier')!;
    const dispensingP = profilesOf(d3).find((u) => u.role === 'pharmacist')!;
    const cashierP1 = profilesOf(d1).find((u) => u.role === 'cashier')!;

    const lA = await login(d1.port, adminP.id, '1234');
    const lB = await login(d2.port, cashierP.id, '1234');
    const lC = await login(d3.port, dispensingP.id, '1234');
    const lD = await login(d1.port, cashierP1.id, '1234');
    const lE = await login(d1.port, adminP.id, '1234');
    check('phone A (admin on desk 1) signs in', lA?.ok === true && lA.loginResult?.ok === true && Boolean(lA.loginResult?.token));
    check('phone B (cashier on desk 2) signs in', lB?.ok === true && lB.loginResult?.ok === true && Boolean(lB.loginResult?.token));
    check('phone C (dispensing on desk 3) signs in', lC?.ok === true && lC.loginResult?.ok === true && Boolean(lC.loginResult?.token));
    check('phone D (cashier on desk 1) signs in', lD?.ok === true && lD.loginResult?.ok === true);
    check('phone E (second admin phone on desk 1) signs in', lE?.ok === true && lE.loginResult?.ok === true);
    check('separate phones get separate desktop tokens', new Set([lA.loginResult.token, lB.loginResult.token, lC.loginResult.token, lE.loginResult.token]).size === 4);
    const bad = await login(d1.port, adminP.id, '0000');
    check('wrong PIN is refused', bad?.loginResult?.ok === false && String(bad?.loginResult?.error).includes('Incorrect PIN'));

    const tokenA = String(lA.loginResult.token), tokenB = String(lB.loginResult.token), tokenC = String(lC.loginResult.token), tokenE = String(lE.loginResult.token);
    const rpcCall = (port: number, token: string, method: string, params?: unknown) =>
      httpJson(`http://127.0.0.1:${port}/mobile/rpc`, { token, method, params });

    console.log('Phone actions and permissions');
    const catA = await rpcCall(d1.port, tokenA, 'catalog.list');
    check('phone A (admin) loads the drug catalog through desk 1', catA.status === 200 && catA.data?.ok === true && Array.isArray(catA.data?.data?.products));
    const jollof = catA.data.data.products.find((p: { name: string }) => p.name === 'Face Mask 3-ply (50 pcs)');
    const saleA = await rpcCall(d1.port, tokenA, 'sales.checkout', {
      lines: [{ productId: jollof.id, qty: 1 }], orderType: 'prescription', payments: [{ method: 'cash', amount: 5000 }],
    });
    check('phone A takes a sale on desk 1', saleA.data?.ok === true && Boolean(saleA.data?.data?.sale?.id));
    const kotId = saleA.data?.data?.kot?.id as string | undefined;
    check('the sale made a dispensing ticket on desk 1', Boolean(kotId));

    const denied = await rpcCall(d2.port, tokenB, 'reports.run', { report: 'profit_loss', from: '2020-01-01', to: '2099-01-01' });
    check('phone B (cashier) is refused reports', denied.data?.ok === false && String(denied.data?.error).toLowerCase().includes('role'));
    const wrongDesk = await rpcCall(d2.port, tokenA, 'catalog.list');
    check('a desk 1 token does not work on desk 2', wrongDesk.status === 401 && wrongDesk.data?.ok === false);
    const noToken = await rpcCall(d1.port, 'not-a-token', 'catalog.list');
    check('an unknown token is refused', noToken.status === 401);

    console.log('Phones pull the same ticket from the same desk');
    const sinceBefore = new Date(Date.now() - 5000).toISOString();
    const syncD = await httpJson(`http://127.0.0.1:${d1.port}/mobile/sync`, { ...phone('D'), since: sinceBefore });
    const syncE = await httpJson(`http://127.0.0.1:${d1.port}/mobile/sync`, { ...phone('E'), since: sinceBefore });
    check('phone D gets the new dispensing ticket', syncD.data?.rows?.kot?.some((k: { id: string }) => k.id === kotId));
    check('phone E gets the new dispensing ticket', syncE.data?.rows?.kot?.some((k: { id: string }) => k.id === kotId));

    console.log('Phone C updates a ticket and pushes stock over Wi-Fi');
    const invC = await httpJson(`http://127.0.0.1:${d3.port}/mobile/sync`, { ...phone('C'), since: '' });
    const itemC = invC.data.rows.inventory_items[0];
    const moveId = `move-${Date.now()}`;
    const pushC = await httpJson(`http://127.0.0.1:${d3.port}/mobile/sync`, {
      ...phone('C', sinceBefore),
      push: [
        { table: 'stock_movements', row: { id: moveId, item_id: itemC.id, type: 'adjust', qty: 1, reason: 'Wi-Fi test', ref: null, user_id: dispensingP.id, user_name: 'Dispensing', area: 'Dispensing', created_at: new Date().toISOString(), updated_at: new Date().toISOString(), deleted_at: null } },
        { table: 'inventory_items', row: { ...itemC, qty: Number(itemC.qty) + 1, updated_at: new Date().toISOString() } },
      ],
    });
    check('desk 3 accepts the phone push', pushC.data?.ok === true && pushC.data?.rejected === 0, JSON.stringify(pushC.data?.rejected));
    const itemAfter = d3.db.prepare('SELECT qty FROM inventory_items WHERE id = ?').get(itemC.id) as { qty: number };
    check('stock on desk 3 went up by 1', Math.abs(itemAfter.qty - (Number(itemC.qty) + 1)) < 0.001, `${itemC.qty} -> ${itemAfter.qty}`);
    const pullC = await httpJson(`http://127.0.0.1:${d3.port}/mobile/sync`, { ...phone('C', new Date(Date.parse(pushC.data.now) - 5000).toISOString()) });
    check('the phone reads its pushed rows back', pullC.data?.rows?.stock_movements?.some((m: { id: string }) => m.id === moveId));

    console.log('Many phones sync at the same time');
    const clients = [
      { phone: 'A', port: d1.port }, { phone: 'B', port: d2.port }, { phone: 'C', port: d3.port },
      { phone: 'D', port: d1.port }, { phone: 'E', port: d1.port },
    ];
    let syncOk = 0, syncFail = 0;
    const work = clients.map(async (c) => {
      const since = new Date(Date.now() - 60_000).toISOString();
      for (let i = 0; i < 10; i++) {
        const res = await httpJson(`http://127.0.0.1:${c.port}/mobile/sync`, { ...phone(c.phone, since) }).catch(() => null);
        if (res && res.status === 200 && res.data?.ok === true) syncOk++;
        else syncFail++;
      }
    });
    await Promise.all(work);
    check('50 sync calls from 5 phones at once all pass', syncOk === 50 && syncFail === 0, `ok ${syncOk}, fail ${syncFail}`);

    // Wait for UDP discovery between desktops, then check desk-to-desk sharing.
    console.log('Desktop-to-desktop sharing on the same network');
    await sleep(6000);
    const peers = desks.map((d) => d.lan.peers().map((p) => p.deviceName));
    console.log('       discovered peers:', JSON.stringify(peers));
    check('each desktop found the other two desktop apps by broadcast', peers.every((list) => list.length >= 2), JSON.stringify(peers));
    if (peers.every((list) => list.length >= 2)) {
      const pushA = await httpJson(`http://127.0.0.1:${d1.port}/mobile/sync`, {
        ...phone('A'),
        push: [{ table: 'kot', row: { ...d1.db.prepare('SELECT * FROM kot WHERE id = ?').get(kotId) as object, status: 'ready', updated_at: new Date().toISOString() } }],
      }).catch(() => null);
      check('phone A marks the ticket ready on desk 1', pushA.data?.ok === true);
      await sleep(800);
      for (const d of [d2, d3]) {
        const row = d.db.prepare('SELECT status FROM kot WHERE id = ?').get(kotId) as { status: string } | undefined;
        check(`${d.name} got the ticket status from desk 1`, row?.status === 'ready', JSON.stringify(row));
      }
      const newKotId = `kot-${Date.now()}`;
      d1.db.prepare(
        'INSERT INTO kot(id, sale_id, table_id, table_name, section, items_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(newKotId, `sale-${Date.now()}`, null, 'Table 3', 'Main Dispensing', JSON.stringify([{ name: 'Test Dish', qty: 1 }]), 'pending', new Date().toISOString(), new Date().toISOString());
      d1.lan.publishKot(d1.db.prepare('SELECT * FROM kot WHERE id = ?').get(newKotId) as never);
      await sleep(800);
      for (const d of [d2, d3]) {
        const row = d.db.prepare('SELECT id FROM kot WHERE id = ?').get(newKotId) as { id: string } | undefined;
        check(`${d.name} got a new ticket sent from desk 1`, row?.id === newKotId);
      }
    }
  } finally {
    for (const d of desks) {
      try { d.lan.stop(); } catch { /* ignore */ }
      setTimeout(() => { try { rmSync(d.dir, { recursive: true, force: true }); } catch { /* ignore */ } }, 1000);
    }
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) {
    for (const f of failures) console.log(`  - ${f}`);
    process.exit(1);
  }
  await sleep(1200);
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
