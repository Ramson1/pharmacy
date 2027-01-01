/**
 * Wi-Fi sync with the desktop app on the same pharmacy network.
 * The desktop runs a small HTTP server (LAN share). The phone finds it at the address shown
 * on the admin computer (Settings), sends its local changes, and gets every row changed since
 * the last sync: dispensing tickets, prescriptions, stock, staff shifts, clock records, staff profiles
 * and the license. Rows are saved to local SQLite first, so the app works with no internet.
 */
import * as Network from 'expo-network';
import { applyRemoteRow, reconcileStock, REMOTE_TABLES } from './remote';
import { clearLanOutbox, getDb, getState, lanOutbox, nowIso, purgeDemoRows, setState } from './local-db';

// Pharmacy uses its own Wi-Fi ports. The restaurant app uses 47812-47821, so this app only finds a pharmacy desktop.
const LAN_PORTS = [47832, 47833, 47834, 47835, 47836, 47837, 47838, 47839, 47840, 47841];
const APP_ID = 'vitarx';
const OVERLAP_MS = 5000;
const PUSH_TABLES = ['kot', 'prescriptions', 'inventory_items', 'stock_movements'] as const;

export interface LanStatus {
  host: string;
  configured: boolean;
  online: boolean;
  desktopName: string | null;
  adminOnline: boolean;
  adminDeviceName: string | null;
  last_sync_at: string | null;
  error: string | null;
}

export interface LanLoginUser {
  id: string;
  name: string;
  role: string;
  username: string;
}

export interface MobileSyncReply {
  ok: true;
  now: string;
  deviceName: string;
  adminOnline: boolean;
  adminDeviceName: string | null;
  rows: Record<string, Array<Record<string, unknown>>>;
  loginResult?: { ok: boolean; error?: string; token?: string; user?: LanLoginUser };
  clockResult?: {
    ok: boolean;
    error?: string;
    record?: Record<string, unknown>;
    shift?: Record<string, unknown> | null;
    minutes?: number;
  };
}

interface PingInfo {
  deviceId: string;
  deviceName: string;
  adminOnline: boolean;
  adminDeviceName: string | null;
}

/** A pharmacy computer (desktop app) found on the Wi-Fi network this phone is connected to. */
export interface DiscoveredDesktop {
  host: string;
  port: number;
  deviceName: string;
  adminOnline: boolean;
  adminDeviceName: string | null;
}

let status: LanStatus = {
  host: '',
  configured: false,
  online: false,
  desktopName: null,
  adminOnline: false,
  adminDeviceName: null,
  last_sync_at: null,
  error: null,
};
const listeners = new Set<(s: LanStatus) => void>();
let running = false;
let discovering = false;

function setStatus(patch: Partial<LanStatus>): void {
  status = { ...status, ...patch };
  for (const fn of listeners) fn(status);
}

export function getLanStatus(): LanStatus {
  return status;
}

export async function getLanHost(): Promise<string> {
  return (await getState('lan_host')) ?? '';
}

function splitHost(input: string): { host: string; port: number | null } {
  const clean = input.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const [h, p] = clean.split(':');
  const port = p && /^\d+$/.test(p) ? Number(p) : null;
  return { host: h ?? '', port };
}

async function request(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

let lastPingError: string | null = null;
async function pingAt(host: string, port: number, timeoutMs: number): Promise<PingInfo | null> {
  try {
    const res = await request(`http://${host}:${port}/mobile/ping`, { method: 'GET' }, timeoutMs);
    if (!res.ok) { lastPingError = `HTTP ${res.status}`; return null; }
    const data = (await res.json()) as Partial<PingInfo> & { ok?: boolean; app?: string };
    if (!data || data.ok !== true) { lastPingError = 'bad reply'; return null; }
    // Only a pharmacy desktop is accepted. A restaurant desktop on the same Wi-Fi is ignored.
    if (data.app !== APP_ID) { lastPingError = 'not a pharmacy desktop'; return null; }
    lastPingError = null;
    return {
      deviceId: String(data.deviceId ?? ''),
      deviceName: String(data.deviceName ?? 'Desktop'),
      adminOnline: Boolean(data.adminOnline),
      adminDeviceName: typeof data.adminDeviceName === 'string' ? data.adminDeviceName : null,
    };
  } catch (e) {
    lastPingError = e instanceof Error ? (e.name === 'AbortError' ? 'timed out' : e.message) : String(e);
    return null;
  }
}

async function resolveDesktop(): Promise<{ host: string; port: number; ping: PingInfo } | null> {
  const saved = await getState('lan_host');
  if (!saved) return null;
  const { host, port } = splitHost(saved);
  if (!host) return null;
  if (port) {
    const ping = await pingAt(host, port, 2000);
    return ping ? { host, port, ping } : null;
  }
  const cached = Number(await getState('lan_port')) || 0;
  if (!cached) return null;
  const ping = await pingAt(host, cached, 2000);
  return ping ? { host, port: cached, ping } : null;
}

/** Base address of the desktop app on the Wi-Fi network, for example http://192.168.1.5:47832. */
export async function getLanBaseUrl(): Promise<string | null> {
  const resolved = await resolveDesktop();
  return resolved ? `http://${resolved.host}:${resolved.port}` : null;
}

/** The phone's own IPv4 address on the Wi-Fi network it is connected to now. */
export async function getDeviceIp(): Promise<string> {
  try {
    const ip = (await Network.getIpAddressAsync()).trim();
    if (!ip || ip === '0.0.0.0') return '';
    return ip;
  } catch {
    return '';
  }
}

/** All IPv4 addresses on the phone's current /24 Wi-Fi network, except the phone itself. */
async function localSubnetHosts(): Promise<string[]> {
  const ip = await getDeviceIp();
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return [];
  const parts = m.slice(1).map(Number);
  if (parts.some((n) => n > 255)) return [];
  const base = parts.slice(0, 3).join('.');
  const self = parts[3];
  const hosts: string[] = [];
  for (let i = 1; i <= 254; i++) {
    if (i === self) continue;
    hosts.push(`${base}.${i}`);
  }
  return hosts;
}

/** Find every desktop app that answers on the phone's current Wi-Fi network. No address typing needed. */
export async function scanNetwork(onUpdate?: (found: DiscoveredDesktop[]) => void): Promise<DiscoveredDesktop[]> {
  const hosts = await localSubnetHosts();
  if (hosts.length === 0) return [];
  const found: DiscoveredDesktop[] = [];
  const foundHosts = new Set<string>();

  const probeHosts = async (port: number, candidates: string[]) => {
    let next = 0;
    const worker = async () => {
      for (;;) {
        const i = next++;
        if (i >= candidates.length) return;
        const host = candidates[i];
        const ping = await pingAt(host, port, 350);
        if (ping) {
          foundHosts.add(host);
          found.push({
            host, port, deviceName: ping.deviceName, adminOnline: ping.adminOnline, adminDeviceName: ping.adminDeviceName,
          });
          onUpdate?.([...found]);
        }
      }
    };
    const parallel = Math.min(48, Math.max(1, candidates.length));
    await Promise.all(Array.from({ length: parallel }, () => worker()));
  };

  // The default port first on every address, so a normal network is found in a few seconds.
  await probeHosts(LAN_PORTS[0], hosts);
  // A computer whose default port was busy uses the next port. Skip hosts already found.
  for (const port of LAN_PORTS.slice(1)) {
    const candidates = hosts.filter((h) => !foundHosts.has(h));
    if (candidates.length === 0) break;
    await probeHosts(port, candidates);
  }
  return found;
}

/** Connect to a desktop found on the Wi-Fi network and start syncing with it. */
export async function connectToDesktop(host: string, port: number): Promise<LanStatus> {
  const ping = await pingAt(host, port, 1500);
  if (!ping) {
    setStatus({ host: `${host}:${port}`, configured: true, online: false, error: `The admin computer did not answer (${lastPingError ?? 'no reply'}). Check that it is open and on the same Wi-Fi.` });
    return status;
  }
  await setState('lan_host', `${host}:${port}`);
  await setState('lan_port', String(port));
  setStatus({
    host: `${host}:${port}`, configured: true, online: true, desktopName: ping.deviceName,
    adminOnline: ping.adminOnline, adminDeviceName: ping.adminDeviceName, error: null,
  });
  void syncLanNow();
  return status;
}

/** List all desktops on this Wi-Fi network. Includes the saved one when it still answers. */
export async function discoverDesktops(onUpdate?: (found: DiscoveredDesktop[]) => void): Promise<DiscoveredDesktop[]> {
  const found: DiscoveredDesktop[] = [];
  const saved = await getState('lan_host');
  if (saved) {
    const { host, port } = splitHost(saved);
    if (host && port) {
      const ping = await pingAt(host, port, 1200);
      if (ping) {
        found.push({ host, port, deviceName: ping.deviceName, adminOnline: ping.adminOnline, adminDeviceName: ping.adminDeviceName });
        onUpdate?.([...found]);
      }
    }
  }
  const scanned = await scanNetwork((list) => {
    const merged = [...found];
    for (const d of list) if (!merged.some((x) => x.host === d.host && x.port === d.port)) merged.push(d);
    onUpdate?.(merged);
  });
  for (const d of scanned) if (!found.some((x) => x.host === d.host && x.port === d.port)) found.push(d);
  onUpdate?.(found);
  return found;
}

/**
 * Connect to the pharmacy desktop without typing an address.
 * Uses the saved address when it still answers, otherwise scans the Wi-Fi network the phone
 * is connected to now and joins the first desktop (admin dashboard online first).
 */
export async function autoConnectDesktop(): Promise<LanStatus> {
  if (discovering) return status;
  const saved = await getState('lan_host');
  if (saved) {
    const resolved = await resolveDesktop();
    if (resolved) {
      setStatus({
        host: `${resolved.host}:${resolved.port}`, configured: true, online: true, desktopName: resolved.ping.deviceName,
        adminOnline: resolved.ping.adminOnline, adminDeviceName: resolved.ping.adminDeviceName, error: null,
      });
      void syncLanNow();
      return status;
    }
  }
  discovering = true;
  try {
    const list = await scanNetwork();
    if (list.length === 0) {
      if (saved) {
        setStatus({ configured: true, online: false, error: 'Admin computer not found on this Wi-Fi. Make sure it is open on the same network.' });
      } else {
        setStatus({ configured: false, online: false, host: '', desktopName: null, adminOnline: false, adminDeviceName: null, error: null });
      }
      return status;
    }
    const pick = list.find((d) => d.adminOnline) ?? list[0];
    return await connectToDesktop(pick.host, pick.port);
  } finally {
    discovering = false;
  }
}

/** Save a desktop address typed by hand and test it. Scans the LAN ports on the first try. */
export async function configureDesktop(input: string): Promise<LanStatus> {
  const raw = input.trim();
  if (!raw) {
    await setState('lan_host', '');
    setStatus({ host: '', configured: false, online: false, desktopName: null, adminOnline: false, adminDeviceName: null, error: null });
    return status;
  }
  setStatus({ error: null });
  const { host, port } = splitHost(raw);
  if (!host) {
    setStatus({ error: 'Enter the Wi-Fi address of the admin computer.' });
    return status;
  }
  const ports = port ? [port] : LAN_PORTS;
  let found: { port: number; ping: PingInfo } | null = null;
  for (const p of ports) {
    const ping = await pingAt(host, p, 1500);
    if (ping) { found = { port: p, ping }; break; }
  }
  const lastReason = lastPingError ?? 'no answer';
  if (!found) {
    await setState('lan_host', '');
    setStatus({ host: raw, configured: false, online: false, error: `No desktop found at ${host}. Last try: ${lastReason}. Check the address on the admin computer and that both are on the same Wi-Fi.` });
    return status;
  }
  await setState('lan_host', `${host}:${found.port}`);
  await setState('lan_port', String(found.port));
  setStatus({
    host: `${host}:${found.port}`,
    configured: true,
    online: true,
    desktopName: found.ping.deviceName,
    adminOnline: found.ping.adminOnline,
    adminDeviceName: found.ping.adminDeviceName,
    error: null,
  });
  void syncLanNow();
  return status;
}

async function phoneId(): Promise<string> {
  let id = await getState('device_id');
  if (!id) {
    id = `phone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    await setState('device_id', id);
  }
  return id;
}

async function lanPost(body: Record<string, unknown>, timeoutMs = 8000): Promise<MobileSyncReply> {
  const resolved = await resolveDesktop();
  if (!resolved) throw new Error('The admin computer is not reachable on Wi-Fi. Connect to the pharmacy Wi-Fi and try again.');
  let res: Response;
  try {
    res = await request(
      `http://${resolved.host}:${resolved.port}/mobile/sync`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
      timeoutMs,
    );
  } catch {
    throw new Error('The admin computer is not reachable on Wi-Fi. Connect to the pharmacy Wi-Fi and try again.');
  }
  const data = (await res.json().catch(() => null)) as (MobileSyncReply | { ok: false; error?: string }) | null;
  if (!data) throw new Error('The admin computer sent an empty reply.');
  if (!res.ok || data.ok !== true) throw new Error((data as { error?: string }).error || 'The admin computer could not save this.');
  return data as MobileSyncReply;
}

async function applyRows(rows: Record<string, Array<Record<string, unknown>>>): Promise<void> {
  const db = await getDb();
  for (const table of REMOTE_TABLES) {
    for (const row of rows[table] ?? []) await applyRemoteRow(db, table, row);
  }
  await reconcileStock(db);
}

/** One Wi-Fi sync cycle: push local changes, then save every changed row from the desktop. */
export async function syncLanNow(): Promise<LanStatus> {
  if (running) return status;
  const saved = await getState('lan_host');
  if (!saved) {
    setStatus({ configured: false, online: false, host: '', error: null });
    return status;
  }
  running = true;
  try {
    const resolved = await resolveDesktop();
    if (!resolved) {
      setStatus({ configured: true, online: false, error: 'Not connected to the admin computer on Wi-Fi.' });
      return status;
    }
    const db = await getDb();
    const queued = await lanOutbox(200);
    const rank = (t: string) => (t === 'stock_movements' ? 0 : t === 'inventory_items' ? 1 : 2);
    const push: Array<{ table: string; row: Record<string, unknown> }> = [];
    const pushed: Array<{ table_name: string; row_id: string }> = [];
    for (const q of [...queued].sort((a, b) => rank(a.table_name) - rank(b.table_name))) {
      if (!(PUSH_TABLES as readonly string[]).includes(q.table_name)) {
        await clearLanOutbox(q.table_name, q.row_id);
        continue;
      }
      const row = await db.getFirstAsync<Record<string, unknown>>(`SELECT * FROM ${q.table_name} WHERE id = ?`, q.row_id);
      if (!row) {
        await clearLanOutbox(q.table_name, q.row_id);
        continue;
      }
      push.push({ table: q.table_name, row });
      pushed.push({ table_name: q.table_name, row_id: q.row_id });
    }
    const since = (await getState('lan_last_sync_at')) ?? '';
    const result = await lanPost({ deviceId: await phoneId(), deviceName: 'Staff phone', since, push });
    await applyRows(result.rows);
    await purgeDemoRows(db);
    for (const p of pushed) await clearLanOutbox(p.table_name, p.row_id);
    await setState('lan_last_sync_at', new Date(Date.parse(result.now) - OVERLAP_MS).toISOString());
    setStatus({
      host: `${resolved.host}:${resolved.port}`,
      configured: true,
      online: true,
      desktopName: result.deviceName || resolved.ping.deviceName,
      adminOnline: result.adminOnline,
      adminDeviceName: result.adminDeviceName,
      last_sync_at: result.now,
      error: null,
    });
  } catch (e) {
    setStatus({ configured: true, online: false, error: e instanceof Error ? e.message : 'Wi-Fi sync failed.' });
  } finally {
    running = false;
  }
  return status;
}

/** Check the PIN on the desktop and return the staff profile. Works only on the pharmacy Wi-Fi. */
export async function loginViaLan(userId: string, pin: string): Promise<LanLoginUser> {
  const host = await getState('lan_host');
  if (!host) throw new Error('Enter the Wi-Fi address shown on the admin computer, then tap Connect.');
  const result = await lanPost({ deviceId: await phoneId(), deviceName: 'Staff phone', since: nowIso(), push: [], login: { userId, pin } });
  const lr = result.loginResult;
  if (!lr || !lr.ok || !lr.user) throw new Error(lr?.error || 'Sign in failed.');
  if (lr.token) await setState('desktop_token', lr.token);
  setStatus({ online: true, adminOnline: result.adminOnline, adminDeviceName: result.adminDeviceName, desktopName: result.deviceName || status.desktopName, last_sync_at: result.now, error: null });
  return lr.user;
}

/** Hidden developer sign in. The desktop checks the password from its .env file. */
export async function loginViaLanDev(password: string): Promise<LanLoginUser> {
  const host = await getState('lan_host');
  if (!host) throw new Error('Connect this phone to the pharmacy Wi-Fi. The app finds the admin computer by itself.');
  const result = await lanPost({ deviceId: await phoneId(), deviceName: 'Staff phone', since: nowIso(), push: [], login: { userId: '', pin: '', password } });
  const lr = result.loginResult;
  if (!lr || !lr.ok || !lr.user) throw new Error(lr?.error || 'Developer sign in failed.');
  if (lr.token) await setState('desktop_token', lr.token);
  setStatus({ online: true, adminOnline: result.adminOnline, adminDeviceName: result.adminDeviceName, desktopName: result.deviceName || status.desktopName, last_sync_at: result.now, error: null });
  return lr.user;
}

/**
 * Run a desktop RPC action as the staff member signed in on this phone.
 * The desktop applies the same role permissions and saves the action in the same database.
 */
export async function callDesktop<T = unknown>(method: string, params?: unknown): Promise<T> {
  const token = await getState('desktop_token');
  if (!token) throw new Error('Sign in again to use desktop actions on this phone.');
  const resolved = await resolveDesktop();
  if (!resolved) throw new Error('The admin computer is not reachable on Wi-Fi. Connect to the pharmacy Wi-Fi and try again.');
  let res: Response;
  try {
    res = await request(
      `http://${resolved.host}:${resolved.port}/mobile/rpc`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, method, params }) },
      20000,
    );
  } catch {
    throw new Error('The admin computer is not reachable on Wi-Fi. Connect to the pharmacy Wi-Fi and try again.');
  }
  const data = (await res.json().catch(() => null)) as { ok?: boolean; data?: T; error?: string } | null;
  if (!data) throw new Error('The admin computer sent an empty reply.');
  if (res.status === 401) await setState('desktop_token', '');
  if (!data.ok) throw new Error(data.error || 'The admin computer could not do this action.');
  return data.data as T;
}

/** Clock in or out. The desktop checks the shift and the admin network, then saves the record. */
export async function clockViaLan(action: 'in' | 'out', staffId: string, note = ''): Promise<{ record: Record<string, unknown>; minutes?: number }> {
  const result = await lanPost({
    deviceId: await phoneId(),
    deviceName: 'Staff phone',
    since: nowIso(),
    push: [],
    clock: { action, staffId, note },
  });
  const cr = result.clockResult;
  if (!cr || !cr.ok || !cr.record) throw new Error(cr?.error || 'Could not save the clock record.');
  const db = await getDb();
  await applyRemoteRow(db, 'clock_records', cr.record);
  if (cr.shift) await applyRemoteRow(db, 'staff_shifts', cr.shift);
  setStatus({ online: true, adminOnline: result.adminOnline, adminDeviceName: result.adminDeviceName, desktopName: result.deviceName || status.desktopName, error: null });
  return { record: cr.record, minutes: cr.minutes };
}

/** Background Wi-Fi sync. Returns a stop function. */
export function startLanSync(onChange: (s: LanStatus) => void, intervalMs = 5000): () => void {
  listeners.add(onChange);
  onChange(status);
  void syncLanNow();
  const timer = setInterval(() => void syncLanNow(), intervalMs);
  return () => {
    listeners.delete(onChange);
    clearInterval(timer);
  };
}
