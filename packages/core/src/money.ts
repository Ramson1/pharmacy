/** Round to 2 decimal places (naira kobo). Avoids -0. */
export function round2(n: number): number {
  const v = Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  return Object.is(v, -0) ? 0 : v;
}

/** Format an amount with the currency symbol, e.g. ₦12,345.00 */
export function formatMoney(amount: number, symbol = '₦'): string {
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(round2(amount));
  const [whole, frac] = abs.toFixed(2).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}${symbol}${grouped}.${frac}`;
}

export function formatNaira(amount: number): string {
  return formatMoney(amount, '₦');
}

/** Format a number without currency, 2 decimals, thousands separators. */
export function formatNumber(n: number, digits = 2): string {
  return round2(n).toLocaleString('en-NG', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function genId(): string {
  return globalThis.crypto.randomUUID();
}

/** ISO timestamp for sync ordering (UTC, milliseconds). */
export function nowIso(): string {
  return new Date().toISOString();
}

export function localDateKey(d: Date | string = new Date()): string {
  const date = typeof d === 'string' ? new Date(d) : d;
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function startOfDayIso(d: Date = new Date()): string {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x.toISOString();
}

export function endOfDayIso(d: Date = new Date()): string {
  const x = new Date(d);
  x.setHours(23, 59, 59, 999);
  return x.toISOString();
}
