/**
 * Sync worker: pushes the outbox to Supabase and pulls newer rows.
 * Runs in the main process on a timer. Never blocks sales; failures are recorded and retried.
 *
 * Cloud connection settings come from the desktop .env file (VRX_SUPABASE_URL,
 * VRX_SUPABASE_ANON_KEY, VRX_TENANT_ID). They are not stored in the database or the UI.
 *
 * Offline edits by several devices:
 *  - Before a local row is pushed, the cloud copy is read and both copies are merged with
 *    mergeRow(). A stale device never overwrites a newer cloud row.
 *  - A merged row gets a timestamp newer than both copies, so other devices pull it.
 *  - Pulled rows are merged with local rows too. If the local copy has extra changes that
 *    the cloud copy lacks (for example a clock out), the merged row is queued for push.
 *  - Stock quantity is never taken from an item row. It is the sum of the stock_movements
 *    ledger on every device, so sales and usage from all devices are counted.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { SYNCED_TABLES, cloudTable, nowIso, type SyncStatus, type SyncedTable } from '@vitarx/core';
import { audit, getSettings, getSyncState, outbox, setSyncState, type Db } from './db';
import { bumpAfter, isoOf, maxIso, mergeRow, sameRow, timeMs, type SyncRow } from './merge';
import type { LicenseManager } from './license';

/**
 * Columns that are unique in local SQLite. Two devices seed the same defaults (admin, cashier,
 * dispensing; VRP-0001, VRP-0002) with different ids, and two tills can make the same receipt
 * number on the same day. So a cloud copy can clash with a local row.
 */
const UNIQUE_COLUMN: Partial<Record<SyncedTable, string>> = {
  users: 'username',
  patients: 'code',
  sales: 'receipt_no',
};
const UNIQUE_FALLBACK: Record<string, string> = { username: 'staff', code: 'MFC', receipt_no: 'MF' };

export function uniqueLocalValue(db: Db, table: SyncedTable, column: string, value: unknown, id: string): string {
  const taken = (v: string): boolean => Boolean(db
    .prepare(`SELECT id FROM ${table} WHERE lower(${column}) = lower(?) AND id != ? LIMIT 1`)
    .get(v, id));
  const base = String(value ?? '').trim() || `${UNIQUE_FALLBACK[column] ?? 'id'}-${id.slice(0, 6)}`;
  if (!taken(base)) return base;
  const suffix = id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toLowerCase() || 'dup';
  for (let n = 1; n <= 50; n++) {
    const candidate = n === 1 ? `${base}-${suffix}` : `${base}-${suffix}${n}`;
    if (!taken(candidate)) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

export function uniqueLocalUsername(db: Db, username: unknown, id: string): string {
  return uniqueLocalValue(db, 'users', 'username', username, id);
}

/** Rename the unique column of a row when another local row already holds that value. */
export function uniqueLocalRow(db: Db, table: SyncedTable, row: SyncRow): SyncRow {
  const column = UNIQUE_COLUMN[table];
  if (!column || !(column in row)) return row;
  const fixed = uniqueLocalValue(db, table, column, row[column], String(row.id));
  return fixed === row[column] ? row : { ...row, [column]: fixed };
}

export interface SyncHooks {
  onLicenseRow?: (row: Record<string, unknown>) => void;
  emit: (name: string, payload: unknown) => void;
}

export class SyncWorker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private state: SyncStatus['state'] = 'idle';
  private online = false;
  private lastError: string | null = null;
  private intervalMs: number;

  constructor(
    private db: Db,
    private license: LicenseManager,
    private hooks: SyncHooks,
    intervalMs = 60_000,
  ) {
    this.intervalMs = intervalMs;
  }

  /** Called after a database restore swaps the open handle. */
  setDb(db: Db): void {
    this.db = db;
  }

  private config() {
    const s = getSettings(this.db);
    const url = (process.env.VRX_SUPABASE_URL || '').trim().replace(/\/$/, '');
    const key = (process.env.VRX_SUPABASE_ANON_KEY || '').trim();
    const tenant = (process.env.VRX_TENANT_ID || s.tenant_id || '').trim();
    return {
      enabled: Boolean(url && key && tenant),
      url,
      key,
      tenant,
      deviceId: s.device_id,
      deviceName: s.device_name,
    };
  }

  private client(): SupabaseClient | null {
    const c = this.config();
    if (!c.url || !c.key) return null;
    if (!/^https?:\/\//.test(c.url)) return null;
    // The x-tenant-id header drives the tenant-scoped RLS policies (see supabase/migrations/0001_vitarx_schema.sql).
    return createClient(c.url, c.key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: c.tenant ? { 'x-tenant-id': c.tenant } : {} },
    });
  }

  status(): SyncStatus {
    const c = this.config();
    const pending = (this.db.prepare('SELECT COUNT(*) AS n FROM outbox').get() as { n: number }).n;
    const configured = Boolean(c.url && c.key && c.tenant);
    return {
      configured,
      enabled: c.enabled,
      online: this.online,
      state: !configured || !c.enabled ? 'disabled' : this.running ? 'syncing' : this.state,
      pending,
      last_push_at: getSyncState(this.db, 'last_push_at'),
      last_pull_at: getSyncState(this.db, 'last_pull_at'),
      last_error: this.lastError,
      device_id: c.deviceId,
      tenant_id: c.tenant,
    };
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.syncNow(), this.intervalMs);
    setTimeout(() => void this.syncNow(), 3000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async reachable(url: string): Promise<boolean> {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 5000);
      const res = await fetch(`${url.replace(/\/$/, '')}/auth/v1/health`, { signal: ctrl.signal }).catch(() => null);
      clearTimeout(t);
      return Boolean(res);
    } catch {
      return false;
    }
  }

  async syncNow(): Promise<SyncStatus> {
    const cfg = this.config();
    if (!cfg.enabled || this.running) return this.status();
    const supabase = this.client();
    if (!supabase || !cfg.tenant) {
      this.state = 'disabled';
      return this.status();
    }
    this.running = true;
    this.state = 'syncing';
    this.hooks.emit('sync:changed', this.status());
    try {
      this.online = await this.reachable(cfg.url);
      if (!this.online) {
        this.state = 'offline';
        this.lastError = 'Server is not reachable. Working offline.';
        return this.status();
      }
      await this.push(supabase, cfg.tenant);
      await this.pull(supabase, cfg.tenant);
      await this.heartbeat(supabase, cfg);
      this.lastError = null;
      this.state = 'ok';
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
      this.state = 'error';
    } finally {
      this.running = false;
      this.hooks.emit('sync:changed', this.status());
    }
    return this.status();
  }

  private hwm(): string {
    return getSyncState(this.db, 'sync_hwm') ?? '';
  }

  private noteHwm(stamp: unknown): void {
    const cur = this.hwm();
    if (timeMs(stamp) > timeMs(cur)) setSyncState(this.db, 'sync_hwm', isoOf(timeMs(stamp)));
  }

  /** Convert a merged/remote value to what SQLite stores. */
  private sqlValue(key: string, v: unknown): unknown {
    if (v === undefined || v === null) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'string' && key.endsWith('_at') && timeMs(v) > 0) return isoOf(timeMs(v));
    return v;
  }

  /** Write a merged row over the local row. Keeps local stock qty (ledger value). */
  private writeLocalRow(table: SyncedTable, local: SyncRow, mergedIn: SyncRow): void {
    const merged: SyncRow = uniqueLocalRow(this.db, table, { ...mergedIn, id: local.id });
    const cols = Object.keys(local).filter(
      (c) => c !== 'id' && c !== 'tenant_id' && c in merged && !(table === 'inventory_items' && c === 'qty'),
    );
    if (cols.length === 0) return;
    const sql = `UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`;
    this.db.prepare(sql).run(...cols.map((c) => this.sqlValue(c, merged[c])), local.id as string);
  }

  private async push(supabase: SupabaseClient, tenant: string): Promise<void> {
    const rows = this.db
      .prepare('SELECT id, table_name, row_id FROM outbox ORDER BY id LIMIT 500')
      .all() as Array<{ id: number; table_name: SyncedTable; row_id: string }>;
    if (rows.length === 0) return;

    const byTable = new Map<SyncedTable, Array<{ outboxId: number; rowId: string }>>();
    for (const r of rows) {
      if (!(SYNCED_TABLES as readonly string[]).includes(r.table_name)) continue;
      const list = byTable.get(r.table_name) ?? [];
      if (!list.some((x) => x.rowId === r.row_id)) list.push({ outboxId: r.id, rowId: r.row_id });
      byTable.set(r.table_name, list);
    }

    const markError = this.db.prepare('UPDATE outbox SET tries = tries + 1, last_error = ? WHERE id = ?');
    const clearRow = this.db.prepare('DELETE FROM outbox WHERE id = ?');
    let pushedAny = false;

    // Parents first, in SYNCED_TABLES order.
    for (const table of SYNCED_TABLES) {
      const items = byTable.get(table);
      if (!items || items.length === 0) continue;

      if (table === 'licenses') {
        for (const item of items) {
          const local = this.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(item.rowId) as SyncRow | undefined;
          if (!local) { clearRow.run(item.outboxId); continue; }
          const { error } = await supabase.from(cloudTable(table)).upsert(this.toCloudRow(table, local, tenant), { onConflict: 'id' });
          if (error) { markError.run(error.message, item.outboxId); throw new Error(`Push ${table}: ${error.message}`); }
          clearRow.run(item.outboxId);
          pushedAny = true;
        }
        continue;
      }

      // Read the cloud copies first, so a stale local row never overwrites a newer cloud row.
      let q = supabase.from(cloudTable(table)).select('*').in('id', items.map((i) => i.rowId));
      if (table !== 'users') q = q.eq('tenant_id', tenant);
      const { data, error } = await q;
      if (error) {
        for (const i of items) markError.run(error.message, i.outboxId);
        throw new Error(`Push ${table}: ${error.message}`);
      }
      const remoteMap = new Map((data ?? []).map((r) => [String((r as SyncRow).id), r as SyncRow]));

      for (const item of items) {
        const local = this.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(item.rowId) as SyncRow | undefined;
        if (!local) { clearRow.run(item.outboxId); continue; }
        const remote = remoteMap.get(item.rowId);
        const hwm = this.hwm();
        let merged: SyncRow;

        if (!remote) {
          merged = { ...local };
          const cur = timeMs(merged.updated_at);
          const floor = timeMs(hwm);
          merged.updated_at = isoOf(Math.max(cur, floor + 1));
        } else {
          merged = mergeRow(table, local, remote);
          if (sameRow(table, merged, remote)) {
            // The cloud copy already has everything (and maybe more). Accept it locally.
            this.writeLocalRow(table, local, merged);
            clearRow.run(item.outboxId);
            continue;
          }
          // Local adds changes. Make the merged copy newer than both copies and the high-water mark.
          merged.updated_at = bumpAfter(maxIso(local.updated_at, remote.updated_at), hwm);
        }

        merged = uniqueLocalRow(this.db, table, { ...merged, id: item.rowId });
        const payload = this.toCloudRow(table, merged, tenant);
        // Quantity of an existing stock item is the movement ledger total, never an item overwrite.
        if (table === 'inventory_items' && remote) delete payload.qty;
        const { error: upErr } = await supabase.from(cloudTable(table)).upsert(payload, { onConflict: 'id' });
        if (upErr) {
          markError.run(upErr.message, item.outboxId);
          throw new Error(`Push ${table}: ${upErr.message}`);
        }
        this.writeLocalRow(table, local, merged);
        this.noteHwm(merged.updated_at);
        clearRow.run(item.outboxId);
        pushedAny = true;
      }
    }
    if (pushedAny) {
      setSyncState(this.db, 'last_push_at', nowIso());
    }
  }

  private async pull(supabase: SupabaseClient, tenant: string): Promise<void> {
    const since = getSyncState(this.db, 'last_pull_at');
    const start = since ? new Date(new Date(since).getTime() - 5000).toISOString() : new Date(0).toISOString();
    const pulledAt = nowIso();
    let maxRemote = '';
    let settingsChanged = false;

    for (const table of SYNCED_TABLES) {
      let from = 0;
      const pageSize = 500;
      for (;;) {
        let query = supabase.from(cloudTable(table)).select('*').gt('updated_at', start).order('updated_at', { ascending: true }).range(from, from + pageSize - 1);
        if (table !== 'licenses' && table !== 'users') query = query.eq('tenant_id', tenant);
        const { data, error } = await query;
        if (error) throw new Error(`Pull ${table}: ${error.message}`);
        const remote = (data ?? []) as Array<Record<string, unknown>>;
        if (remote.length === 0) break;
        const licenseRows: Array<Record<string, unknown>> = [];
        const applyTable = this.db.transaction(() => {
          for (const r of remote) {
            if (timeMs(r.updated_at) > timeMs(maxRemote)) maxRemote = isoOf(timeMs(r.updated_at));
            // License activation starts its own transaction, so run it after this one commits.
            if (table === 'licenses') {
              licenseRows.push(r);
              continue;
            }
            if (this.applyRemote(table, r, tenant) && table === 'settings') settingsChanged = true;
          }
        });
        applyTable();
        for (const r of licenseRows) this.applyLicenseRow(r, tenant);
        if (remote.length < pageSize) break;
        from += pageSize;
      }
    }
    // Stock quantity is a ledger total, not a last-write-wins column: recompute it from the
    // merged stock_movements rows so a sale on another device is never lost.
    this.reconcileStock();
    if (settingsChanged) this.hooks.emit('data:changed', { entity: 'settings' });
    // Cursor from the newest cloud timestamp seen (not this device's clock, which may be wrong).
    if (maxRemote) {
      const prev = getSyncState(this.db, 'last_pull_at');
      setSyncState(this.db, 'last_pull_at', maxIso(prev, maxRemote));
      this.noteHwm(maxRemote);
    } else if (!since) {
      setSyncState(this.db, 'last_pull_at', pulledAt);
    }
  }

  /** Set each inventory item quantity to the sum of its movement ledger. */
  private reconcileStock(): void {
    try {
      const info = this.db.prepare(
        `UPDATE inventory_items SET qty = ROUND((SELECT SUM(m.qty) FROM stock_movements m
           WHERE m.item_id = inventory_items.id AND m.deleted_at IS NULL), 2)
         WHERE EXISTS (SELECT 1 FROM stock_movements m WHERE m.item_id = inventory_items.id AND m.deleted_at IS NULL)
           AND ABS(qty - ROUND((SELECT SUM(m.qty) FROM stock_movements m
           WHERE m.item_id = inventory_items.id AND m.deleted_at IS NULL), 2)) > 0.0001`,
      ).run();
      if (info.changes > 0) this.hooks.emit('data:changed', { entity: 'inventory' });
    } catch { /* stock reconciliation is best effort; local data stays correct */ }
  }

  /** Apply one remote row. Returns true when the local copy changed or was queued for push. */
  private applyRemote(table: SyncedTable, remoteIn: Record<string, unknown>, tenant: string): boolean {
    // A cloud row can carry the same unique value as a different local row (two seeded devices,
    // two tills with the same receipt number). Rename the incoming copy so the local rule holds.
    const remote = uniqueLocalRow(this.db, table, { ...remoteIn, id: String(remoteIn.id) });
    const local = this.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(remote.id as string) as SyncRow | undefined;

    const remoteCols = Object.keys(remote).filter((c) => c !== 'tenant_id');

    if (!local) {
      const cols = remoteCols;
      if (cols.length === 0) return false;
      const values = cols.map((c) => this.sqlValue(c, remote[c]));
      this.db
        .prepare(`INSERT INTO ${table} (${cols.join(', ')}, id) VALUES (${cols.map(() => '?').join(', ')}, ?)`)
        .run(...values, remote.id as string);
      return true;
    }

    const localRow = local as SyncRow;
    // Merge rule: never overwrite a local PIN hash with an empty value from the cloud.
    const remoteRow: SyncRow = { ...remote };
    if (table === 'users' && !remoteRow.pin_hash && localRow.pin_hash) remoteRow.pin_hash = localRow.pin_hash;

    const merged = mergeRow(table, localRow, remoteRow);
    if (table === 'inventory_items') merged.qty = localRow.qty;
    const mergedRow: SyncRow = uniqueLocalRow(this.db, table, { ...merged, id: String(remote.id) });

    // Local copy holds changes the cloud copy lacks: keep them and queue them for push.
    if (!sameRow(table, mergedRow, remoteRow)) {
      mergedRow.updated_at = bumpAfter(maxIso(localRow.updated_at, remoteRow.updated_at), this.hwm());
      this.writeLocalRow(table, localRow, mergedRow);
      outbox(this.db, table, String(remote.id));
      return true;
    }

    if (!sameRow(table, mergedRow, localRow)) {
      this.writeLocalRow(table, localRow, mergedRow);
      return true;
    }
    return false;
  }

  /** Apply one remote licenses row. Runs outside the pull transaction because activation uses one. */
  private applyLicenseRow(remote: Record<string, unknown>, tenant: string): void {
    if (String(remote.tenant_id ?? '') !== tenant) return;
    const local = this.db.prepare('SELECT updated_at FROM licenses WHERE id = ?').get(remote.id as string) as { updated_at?: string } | undefined;
    const localUpdated = local?.updated_at ? String(local.updated_at) : '';
    if (local && !(timeMs(remote.updated_at) > timeMs(localUpdated))) return;
    this.hooks.onLicenseRow?.(remote);
  }

  private toCloudRow(table: SyncedTable, row: Record<string, unknown>, tenant: string): Record<string, unknown> {
    const out: Record<string, unknown> = { ...row };
    // users.pin_hash is needed on mobile staff login; RLS protects the table.
    if (table !== 'licenses') out.tenant_id = tenant;
    return out;
  }

  private async heartbeat(
    supabase: SupabaseClient,
    cfg: { tenant: string; deviceId: string; deviceName: string },
  ): Promise<void> {
    const now = nowIso();
    const settings = getSettings(this.db);
    const kind = (this.db.prepare('SELECT kind FROM devices WHERE id = ?').get(cfg.deviceId) as { kind?: string } | undefined)?.kind ?? 'admin';
    this.db
      .prepare('UPDATE devices SET last_seen_at = ?, last_sync_at = ?, tenant_id = ?, name = ?, updated_at = ? WHERE id = ?')
      .run(now, now, cfg.tenant, cfg.deviceName || settings.device_name, now, cfg.deviceId);
    const { error } = await supabase.from(cloudTable('devices')).upsert(
      {
        id: cfg.deviceId,
        tenant_id: cfg.tenant,
        name: cfg.deviceName || settings.device_name,
        kind,
        platform: process.platform,
        last_seen_at: now,
        last_sync_at: now,
        updated_at: now,
        deleted_at: null,
      },
      { onConflict: 'id' },
    );
    if (error) throw new Error(`Device heartbeat: ${error.message}`);
    audit(this.db, { id: null, name: 'system' }, 'sync.complete', 'sync', cfg.deviceId, `pushes ok at ${now}`);
  }
}
