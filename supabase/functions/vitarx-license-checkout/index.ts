// Supabase Edge Function: vitarx-license-checkout
// Deploy:  supabase functions deploy vitarx-license-checkout
// Secrets: FLUTTERWAVE_SECRET_KEY, optional FLUTTERWAVE_REDIRECT_URL
//
// Body:    { tenant_id: string, months: 1|3|6|12 }
// Returns: { tx_ref, amount, currency: 'NGN', link }
//
// The amount comes from public.vitarx_license_plans (set by the developer). The desktop never
// sends the amount. A pending payment row is saved before the Flutterwave link is returned,
// so renew-license can verify the exact amount, currency, tenant and reference later.

import { CORS, json, adminClient, safeEqual, ALLOWED_MONTHS } from '../_shared/license.ts';

const donePage = () => new Response(
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>VitaRx payment</title>
  <style>body{font-family:system-ui,sans-serif;background:#f3ede4;color:#2b2118;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px}div{max-width:420px;text-align:center;background:#fff;border-radius:24px;padding:32px;box-shadow:0 12px 40px rgba(0,0,0,.08)}h1{font-size:22px;margin:0 0 10px}p{color:#6b5d50;line-height:1.5;margin:0}</style></head>
  <body><div><h1>Payment page finished</h1><p>Go back to the VitaRx app. The app checks the payment with Flutterwave and unlocks your license by itself when the money is confirmed. You can close this tab.</p></div></body></html>`,
  { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
);

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  // Flutterwave sends the patient here after payment (default redirect page).
  if (req.method === 'GET') return donePage();
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  // The function has no Supabase JWT check (the browser redirect page is a public GET),
  // so the anon key is checked here. The desktop sends it in the apikey header.
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  if (anonKey) {
    const auth = req.headers.get('authorization') ?? '';
    const given = (req.headers.get('apikey') || auth.replace(/^Bearer\s+/i, '')).trim();
    if (!given || !safeEqual(given, anonKey)) return json({ error: 'Missing or invalid anon key.' }, 401);
  }

  try {
    const body = await req.json().catch(() => ({}));
    const tenantId = String(body.tenant_id ?? '').trim();
    const months = Number(body.months ?? 0);
    if (!tenantId) return json({ error: 'tenant_id is required.' }, 400);
    if (!ALLOWED_MONTHS.includes(months)) return json({ error: 'months must be 1, 3, 6 or 12.' }, 400);

    const secret = Deno.env.get('FLUTTERWAVE_SECRET_KEY');
    if (!secret) return json({ error: 'Server is missing FLUTTERWAVE_SECRET_KEY.' }, 500);

    const admin = adminClient();

    const { data: tenant, error: tErr } = await admin.from('vitarx_tenants').select('id, name, admin_email, status').eq('id', tenantId).maybeSingle();
    if (tErr) throw tErr;
    if (!tenant) return json({ error: 'Unknown tenant. Check the tenant id.' }, 404);
    if (tenant.status !== 'active') return json({ error: `Tenant is ${tenant.status}.` }, 403);

    const { data: plan, error: plErr } = await admin.from('vitarx_license_plans').select('months, price_ngn, active').eq('months', months).maybeSingle();
    if (plErr) throw plErr;
    if (!plan || plan.active === false || !(Number(plan.price_ngn) > 0)) {
      return json({ error: 'This subscription price is not set. Ask the developer to set the price.' }, 400);
    }
    const amount = Number(plan.price_ngn);

    const txRef = `VRX-${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();

    const { data: payment, error: insErr } = await admin
      .from('vitarx_license_payments')
      .insert({
        tenant_id: tenantId,
        months,
        payment_ref: txRef,
        tx_ref: txRef,
        provider: 'flutterwave',
        amount,
        currency: 'NGN',
        status: 'pending',
        updated_at: nowIso,
      })
      .select('id')
      .single();
    if (insErr) throw insErr;

    const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(tenant.admin_email ?? '').trim());
    const supabaseUrl = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '');
    const configuredRedirect = (Deno.env.get('FLUTTERWAVE_REDIRECT_URL') ?? '').trim();
    const redirectUrl = /^https?:\/\//.test(configuredRedirect)
      ? configuredRedirect
      : `${supabaseUrl}/functions/v1/vitarx-license-checkout`;

    const payload: Record<string, unknown> = {
      tx_ref: txRef,
      amount,
      currency: 'NGN',
      redirect_url: redirectUrl,
      customer: {
        email: emailOk ? String(tenant.admin_email).trim() : 'billing@vitarx.app',
        name: tenant.name || 'VitaRx Pharmacy',
      },
      customizations: {
        title: 'VitaRx Pharmacy',
        description: `License renewal · ${months} month${months === 1 ? '' : 's'}`,
      },
      meta: { tenant_id: tenantId, months, tx_ref: txRef },
    };

    const flwRes = await fetch('https://api.flutterwave.com/v3/payments', {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const flwBody = (await flwRes.json().catch(() => ({}))) as { status?: string; message?: string; data?: { link?: string } };
    if (!flwRes.ok || flwBody.status !== 'success' || !flwBody.data?.link) {
      await admin.from('vitarx_license_payments').update({ status: 'failed', updated_at: new Date().toISOString() }).eq('id', payment.id);
      const detail = flwBody.message ? `${flwBody.message} (HTTP ${flwRes.status})` : `Flutterwave could not start the payment (HTTP ${flwRes.status}).`;
      return json({ error: detail }, 502);
    }

    return json({ tx_ref: txRef, amount, currency: 'NGN', link: flwBody.data.link });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Could not start the payment.' }, 500);
  }
});
