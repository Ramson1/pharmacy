import { round2 } from './money.ts';

export type DiscountType = 'amount' | 'percent';

export interface CartLine {
  unitPrice: number;
  qty: number;
}

export interface SaleMathInput {
  lines: CartLine[];
  discountType?: DiscountType;
  discountValue?: number;
  /** VAT rate in percent, e.g. 7.5 */
  vatRate: number;
  /** If true, line prices already contain VAT (VAT is extracted, not added). */
  pricesIncludeVat: boolean;
  cashbackEnabled: boolean;
  /** Cashback rate in percent, e.g. 5 */
  cashbackRate: number;
  /** Amount the patient wants to redeem from the cashback wallet. */
  redeemRequested?: number;
  /** Wallet balance available to redeem. */
  walletBalance?: number;
  minRedeem?: number;
  /** Delivery or other non-eligible fee added to the total (no VAT, no cashback). */
  deliveryFee?: number;
}

export interface SaleMath {
  subtotal: number;
  discount: number;
  /** subtotal - discount (VAT-inclusive when pricesIncludeVat). */
  net: number;
  /** VAT amount contained in or added to net. */
  vat: number;
  /** Eligible amount for cashback: net minus VAT when inclusive. */
  eligibleAmount: number;
  /** Cashback the patient earns on this sale. */
  cashbackEarned: number;
  /** Redeemed cashback actually applied (0 if below minimum or over limit). */
  redeemApplied: number;
  deliveryFee: number;
  /** What the patient pays: net + vat (exclusive case) + delivery - redeem. */
  total: number;
  /** Discount and redeem requests that were clamped. */
  notes: string[];
}

/**
 * Core money math for one sale. Pure and deterministic.
 *
 * VAT-exclusive: total = (subtotal - discount) + VAT + delivery - redeem
 * VAT-inclusive: VAT is extracted from net; total = net + delivery - redeem
 * Cashback basis: net without VAT (eligibleAmount), redeemed cashback excluded.
 */
export function computeSale(input: SaleMathInput): SaleMath {
  const notes: string[] = [];
  const subtotal = round2(input.lines.reduce((s, l) => s + l.unitPrice * l.qty, 0));

  const dType = input.discountType ?? 'amount';
  const dVal = Math.max(0, input.discountValue ?? 0);
  let discount = dType === 'percent' ? (subtotal * dVal) / 100 : dVal;
  if (discount > subtotal) {
    discount = subtotal;
    notes.push('Discount capped at subtotal');
  }
  discount = round2(discount);

  const net = round2(subtotal - discount);
  const rate = Math.max(0, input.vatRate) / 100;

  let vat: number;
  let eligibleBase: number;
  let totalBeforeRedeem: number;
  if (input.pricesIncludeVat) {
    vat = round2(net - net / (1 + rate));
    eligibleBase = round2(net - vat);
    totalBeforeRedeem = net;
  } else {
    vat = round2(net * rate);
    eligibleBase = net;
    totalBeforeRedeem = round2(net + vat);
  }

  const deliveryFee = round2(Math.max(0, input.deliveryFee ?? 0));
  totalBeforeRedeem = round2(totalBeforeRedeem + deliveryFee);

  const minRedeem = Math.max(0, input.minRedeem ?? 0);
  const balance = Math.max(0, input.walletBalance ?? 0);
  const requested = round2(Math.max(0, input.redeemRequested ?? 0));
  let redeemApplied = 0;
  if (requested > 0) {
    if (requested < minRedeem) {
      notes.push(`Minimum redemption is ${minRedeem}`);
    } else {
      redeemApplied = Math.min(requested, balance, eligibleBase, totalBeforeRedeem);
      if (redeemApplied < requested) notes.push('Redemption capped by balance or eligible amount');
      redeemApplied = round2(redeemApplied);
    }
  }

  const cashbackEarned =
    input.cashbackEnabled && input.cashbackRate > 0
      ? round2((eligibleBase * input.cashbackRate) / 100)
      : 0;

  const total = Math.max(0, round2(totalBeforeRedeem - redeemApplied));

  return {
    subtotal,
    discount,
    net,
    vat,
    eligibleAmount: eligibleBase,
    cashbackEarned,
    redeemApplied,
    deliveryFee,
    total,
    notes,
  };
}
