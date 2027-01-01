/** Subscription plan helpers shared by the desktop app, the cloud functions and the smoke test. */

export const PLAN_MONTHS = [1, 3, 6, 12] as const;
export type PlanMonths = (typeof PLAN_MONTHS)[number];

export interface PlanPrice {
  months: number;
  price_ngn: number;
  active?: boolean;
}

export function isPlanMonths(months: number): months is PlanMonths {
  return (PLAN_MONTHS as readonly number[]).includes(months);
}

/** Price in Naira for a plan from the active price list. Returns null when missing or invalid. */
export function priceForMonths(plans: PlanPrice[], months: number): number | null {
  const p = plans.find((x) => Number(x.months) === months && x.active !== false);
  if (!p) return null;
  const price = Number(p.price_ngn);
  return Number.isFinite(price) && price > 0 ? price : null;
}

export function validPlanPrice(price: unknown): boolean {
  const n = Number(price);
  return Number.isFinite(n) && n > 0 && n <= 100_000_000;
}
