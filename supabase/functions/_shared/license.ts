// Shared helpers for the license Edge Functions (Flutterwave payments + signed license tokens).
// Never expose secrets to the desktop app. All money checks happen here on the server.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-dev-key',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

export const ALLOWED_MONTHS = [1, 3, 6, 12];
export const SUBSCRIPTION_DAYS_PER_MONTH = 30;
const DAY_MS = 86_400_000;

/** Add 30 days per month. Start from the current expiry when it is still in the future. */
export function extendExpiry(currentExpiresAt: string | null | undefined, now: Date, months: number): Date {
  const cur = currentExpiresAt ? new Date(currentExpiresAt) : null;
  const base = cur && !Number.isNaN(cur.getTime()) && cur.getTime() > now.getTime() ? cur : now;
  return new Date(base.getTime() + months * SUBSCRIPTION_DAYS_PER_MONTH * DAY_MS);
}

/** Sign a license token (Ed25519) with the server private key. */
export async function signLicenseToken(privatePem: string, input: {
  tenantId: string;
  plan: string;
  expiresAt: Date;
  issuedAt?: Date;
  maxDevices: number;
}): Promise<string> {
  const now = input.issuedAt ?? new Date();
  const payload = {
    v: 1,
    sub: input.tenantId,
    plan: input.plan,
    iat: Math.floor(now.getTime() / 1000),
    exp: Math.floor(input.expiresAt.getTime() / 1000),
    devices: input.maxDevices,
  };
  const signingInput = `vrx1.${b64urlText(JSON.stringify(payload))}`;
  const key = await crypto.subtle.importKey('pkcs8', pemToDer(privatePem), { name: 'Ed25519' }, false, ['sign']);
  const signature = await crypto.subtle.sign({ name: 'Ed25519' }, key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${b64url(new Uint8Array(signature))}`;
}

export function b64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlText(text: string): string {
  return b64url(new TextEncoder().encode(text));
}

export function pemToDer(pem: string): Uint8Array<ArrayBuffer> {
  const clean = pem.replace(/\\n/g, '\n').replace(/-----BEGIN [^-]+-----/g, '').replace(/-----END [^-]+-----/g, '').replace(/\s+/g, '');
  const bin = atob(clean);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Constant-time text compare for shared secrets. */
export function safeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Service-role key. Supports both the legacy name and the newer Supabase secret key names. */
function serviceRoleKey(): string {
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (legacy) return legacy;
  const single = Deno.env.get('SUPABASE_SECRET_KEY');
  if (single) return single;
  const raw = Deno.env.get('SUPABASE_SECRET_KEYS') ?? '';
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const values = Object.values(parsed as Record<string, unknown>);
      for (const v of values) {
        if (typeof v === 'string' && v) return v;
        if (v && typeof v === 'object' && typeof (v as { key?: unknown }).key === 'string') return String((v as { key: string }).key);
      }
    }
  } catch { /* fall through */ }
  return '';
}

export function adminClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL') ?? '';
  const key = serviceRoleKey();
  if (!url || !key) throw new Error('Server is missing SUPABASE_URL or the Supabase service role key.');
  return createClient(url, key);
}

/** Active subscription prices from the developer-controlled price list. */
export async function listPlans(admin: SupabaseClient): Promise<Array<{ months: number; price_ngn: number }>> {
  const { data, error } = await admin.from('vitarx_license_plans').select('months, price_ngn, active').eq('active', true).order('months');
  if (error) throw error;
  return (data ?? []).map((r: { months: number; price_ngn: number }) => ({ months: Number(r.months), price_ngn: Number(r.price_ngn) }));
}

interface PaymentRow {
  id: string;
  tenant_id: string;
  months: number;
  tx_ref: string;
  amount: number;
  currency: string;
  status: string;
}

/**
 * Verify a Flutterwave payment for a pending checkout row and, only if it passes every check,
 * extend the tenant license and sign a new token. Safe to call more than once (idempotent).
 */
export async function fulfillFlutterwavePayment(
  admin: SupabaseClient,
  tenantId: string,
  txRefInput: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const tenant = tenantId.trim();
  const ref = txRefInput.trim();
  if (!tenant) return { status: 400, body: { error: 'tenant_id is required.' } };
  if (!ref) return { status: 400, body: { error: 'tx_ref is required.' } };

  const secret = Deno.env.get('FLUTTERWAVE_SECRET_KEY');
  if (!secret) return { status: 500, body: { error: 'Server is missing FLUTTERWAVE_SECRET_KEY.' } };
  const privatePem = Deno.env.get('LICENSE_PRIVATE_KEY');
  if (!privatePem) return { status: 500, body: { error: 'Server is missing LICENSE_PRIVATE_KEY.' } };

  const { data: payment, error: pErr } = await admin.from('vitarx_license_payments').select('*').eq('tx_ref', ref).maybeSingle();
  if (pErr) throw pErr;
  if (!payment) return { status: 404, body: { error: 'Unknown payment reference.' } };
  const pay = payment as PaymentRow;
  if (String(pay.tenant_id) !== tenant) return { status: 403, body: { error: 'This payment does not belong to this pharmacy.' } };

  // Already confirmed: return the active tenant license without extending twice.
  if (pay.status === 'paid') {
    const { data: lic } = await admin.from('vitarx_licenses').select('token, expires_at').eq('id', tenant).maybeSingle();
    if (lic?.token) {
      return { status: 200, body: { paid: true, already_processed: true, token: lic.token, code: lic.token, expires_at: lic.expires_at, message: 'This payment was already confirmed. Your license is active.' } };
    }
    return { status: 200, body: { paid: true, already_processed: true, message: 'This payment was already confirmed.' } };
  }
  if (pay.status !== 'pending') return { status: 409, body: { error: `This payment is ${pay.status}. Start a new payment.` } };

  // Verify directly with Flutterwave. Never trust the desktop app or a webhook body alone.
  const verifyUrl = `https://api.flutterwave.com/v3/transactions/verify_by_reference?tx_ref=${encodeURIComponent(ref)}`;
  const flwRes = await fetch(verifyUrl, {
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
  });
  const flwBody = (await flwRes.json().catch(() => ({}))) as { status?: string; message?: string; data?: Record<string, unknown> };
  if (!flwRes.ok || flwBody.status !== 'success' || !flwBody.data) {
    const msg = String(flwBody.message ?? '');
    // Flutterwave has no record of the reference until the patient finishes the page.
    if (!flwRes.ok && /not found|no transaction|does not exist/i.test(msg)) {
      return { status: 202, body: { paid: false, pending: true, message: 'Payment is not confirmed yet. Finish it on the Flutterwave page.' } };
    }
    return { status: 502, body: { error: msg || `Could not verify the payment with Flutterwave (HTTP ${flwRes.status}).` } };
  }
  const data = flwBody.data;
  const txStatus = String(data.status ?? '').toLowerCase();
  if (txStatus === 'pending' || txStatus === 'processing') {
    return { status: 202, body: { paid: false, pending: true, message: 'Payment is not confirmed yet. Finish it on the Flutterwave page.' } };
  }
  if (txStatus !== 'successful') {
    return { status: 402, body: { paid: false, error: `Payment was not successful (${txStatus || 'unknown'}).` } };
  }

  // Security checks: reference, currency, amount and tenant must all match the server quote.
  if (String(data.tx_ref ?? '') !== ref) return { status: 400, body: { error: 'Payment reference does not match.' } };
  const currency = String(data.currency ?? '').toUpperCase();
  if (currency !== String(pay.currency ?? 'NGN').toUpperCase()) {
    return { status: 400, body: { error: `Payment currency does not match (${currency}).` } };
  }
  const paidAmount = Number(data.amount ?? 0);
  const expected = Number(pay.amount ?? 0);
  if (!Number.isFinite(paidAmount) || expected <= 0 || paidAmount + 0.01 < expected) {
    return { status: 402, body: { error: 'The amount paid is less than the subscription price.' } };
  }
  const meta = (data.meta ?? {}) as Record<string, unknown>;
  if (meta.tenant_id && String(meta.tenant_id) !== tenant) {
    return { status: 403, body: { error: 'Payment details do not match this pharmacy.' } };
  }

  const months = Number(pay.months);
  if (!ALLOWED_MONTHS.includes(months)) return { status: 400, body: { error: 'Unknown subscription period on this payment.' } };

  // Claim the payment atomically so two requests cannot extend the license twice.
  const now = new Date();
  const { data: claimed, error: cErr } = await admin
    .from('vitarx_license_payments')
    .update({ status: 'paid', flutterwave_tx_id: String(data.id ?? ''), paid_at: now.toISOString(), updated_at: now.toISOString() })
    .eq('id', pay.id)
    .eq('status', 'pending')
    .select('id');
  if (cErr) throw cErr;
  if (!claimed || claimed.length === 0) {
    const { data: lic } = await admin.from('vitarx_licenses').select('token, expires_at').eq('id', tenant).maybeSingle();
    if (lic?.token) {
      return { status: 200, body: { paid: true, already_processed: true, token: lic.token, code: lic.token, expires_at: lic.expires_at, message: 'Payment already confirmed.' } };
    }
    return { status: 409, body: { error: 'This payment is already being processed.' } };
  }

  // Extend by 30 days per month. If days remain, count from the current expiry date.
  try {
    const { data: current } = await admin.from('vitarx_licenses').select('*').eq('id', tenant).maybeSingle();
    const expires = extendExpiry(current?.expires_at as string | undefined, now, months);
    const { data: tenantRow } = await admin.from('vitarx_tenants').select('max_devices').eq('id', tenant).maybeSingle();
    const maxDevices = Number(current?.max_devices ?? tenantRow?.max_devices ?? 5);

    const token = await signLicenseToken(privatePem, {
      tenantId: tenant,
      plan: 'monthly',
      expiresAt: expires,
      issuedAt: now,
      maxDevices,
    });

    const { error: uErr } = await admin.from('vitarx_licenses').upsert(
      {
        id: tenant,
        tenant_id: tenant,
        plan: 'monthly',
        expires_at: expires.toISOString(),
        token,
        max_devices: maxDevices,
        updated_at: now.toISOString(),
        deleted_at: null,
      },
      { onConflict: 'id' },
    );
    if (uErr) throw uErr;

    return {
      status: 200,
      body: {
        paid: true,
        token,
        code: token,
        expires_at: expires.toISOString(),
        message: `Payment confirmed. License extended to ${expires.toLocaleDateString('en-GB')}. Your code was saved on this device.`,
      },
    };
  } catch (e) {
    // Put the payment back to pending so a retry can finish it. Never keep it paid without a license.
    await admin
      .from('vitarx_license_payments')
      .update({ status: 'pending', flutterwave_tx_id: null, paid_at: null, updated_at: new Date().toISOString() })
      .eq('id', pay.id);
    throw e;
  }
}
