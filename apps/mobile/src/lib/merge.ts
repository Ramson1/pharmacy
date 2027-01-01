/**
 * Merge two copies of the same row that were changed offline on different devices.
 * Same rules as apps/desktop/src/main/merge.ts:
 *  - Most prescriptions: the copy with the newer updated_at wins.
 *  - kot: ticket status only moves forward (pending < preparing < ready < served). A cancelled
 *    ticket stays cancelled unless the other device already served it.
 *  - clock_records: a clock out recorded on one device is never lost.
 *  - inventory_items.qty: never merged here; quantity is the sum of the stock_movements ledger.
 *  - users: an empty PIN hash never replaces a real one.
 */
export type SyncRow = Record<string, unknown>;

const DISPENSE_RANK: Record<string, number> = { pending: 0, preparing: 1, ready: 2, cancelled: 3, served: 4 };

const IGNORED: Record<string, string[]> = {
  inventory_items: ['qty'],
};

export function timeMs(v: unknown): number {
  if (typeof v !== 'string' || !v) return 0;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : 0;
}

export function isoOf(ms: number): string {
  return new Date(ms).toISOString();
}

export function maxIso(a: unknown, b: unknown): string {
  return isoOf(Math.max(timeMs(a), timeMs(b)));
}

export function bumpAfter(value: unknown, floor: unknown): string {
  return isoOf(Math.max(timeMs(value), timeMs(floor)) + 1);
}

function norm(v: unknown, key: string): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'string') {
    if (key.endsWith('_at') && timeMs(v) > 0) return String(timeMs(v));
    if (/^(true|false)$/i.test(v)) return v.toLowerCase() === 'true' ? '1' : '0';
    return v;
  }
  return JSON.stringify(v);
}

function ignoredKeys(table: string): string[] {
  return ['tenant_id', ...(IGNORED[table] ?? [])];
}

/** True when the two rows carry the same data. Ignores tenant_id and ledger-driven columns. */
export function sameRow(table: string, a: SyncRow, b: SyncRow): boolean {
  const ignore = new Set(ignoredKeys(table));
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (ignore.has(k)) continue;
    if (norm(a[k], k) !== norm(b[k], k)) return false;
  }
  return true;
}

export function mergeRow(table: string, local: SyncRow, remote: SyncRow): SyncRow {
  const localNewer = timeMs(local.updated_at) >= timeMs(remote.updated_at);
  const base = localNewer ? local : remote;
  const other = localNewer ? remote : local;
  const merged: SyncRow = { ...base };

  if (table === 'kot') {
    const a = String(local.status ?? 'pending');
    const b = String(remote.status ?? 'pending');
    let status: string;
    if (a === 'cancelled' && b !== 'served') status = 'cancelled';
    else if (b === 'cancelled' && a !== 'served') status = 'cancelled';
    else status = (DISPENSE_RANK[a] ?? 0) >= (DISPENSE_RANK[b] ?? 0) ? a : b;
    merged.status = status;
    const earliest = (x: unknown, y: unknown): string | null => {
      const list = [x, y].filter((v): v is string => typeof v === 'string' && v !== '');
      if (list.length === 0) return null;
      return list.sort((p, q) => timeMs(p) - timeMs(q))[0];
    };
    const readyAt = earliest(local.ready_at, remote.ready_at);
    if (readyAt) merged.ready_at = readyAt;
    const servedAt = earliest(local.served_at, remote.served_at);
    if (servedAt) merged.served_at = servedAt;
  } else if (table === 'clock_records') {
    if (!merged.clock_out_at) {
      const out = other.clock_out_at;
      if (typeof out === 'string' && out) {
        merged.clock_out_at = out;
        merged.clock_out_note = other.clock_out_note ?? '';
      }
    }
    const inA = local.clock_in_at;
    const inB = remote.clock_in_at;
    if (typeof inA === 'string' && typeof inB === 'string' && inA && inB && timeMs(inB) < timeMs(inA)) {
      merged.clock_in_at = inB;
    }
  } else if (table === 'users') {
    if (!merged.pin_hash && local.pin_hash) merged.pin_hash = local.pin_hash;
  }

  merged.updated_at = maxIso(local.updated_at, remote.updated_at);
  return merged;
}
