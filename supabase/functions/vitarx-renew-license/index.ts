// Supabase Edge Function: vitarx-renew-license
// Deploy:  supabase functions deploy vitarx-renew-license
// Secrets: LICENSE_PRIVATE_KEY, FLUTTERWAVE_SECRET_KEY
//
// Body:    { tenant_id: string, tx_ref: string }
// Returns: { paid: true, token, expires_at } when Flutterwave confirms the payment.
//          { paid: false, pending: true } (HTTP 202) when the payment is not finished.
//
// The payment amount is checked against the price stored when the checkout was created
// (from vitarx_license_plans, controlled by the developer). A payment can extend a license once.

import { CORS, json, adminClient, fulfillFlutterwavePayment } from '../_shared/license.ts';

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    const tenantId = String(body.tenant_id ?? '').trim();
    const txRef = String(body.tx_ref ?? '').trim();
    if (!tenantId) return json({ error: 'tenant_id is required.' }, 400);
    if (!txRef) return json({ error: 'Enter a payment reference.' }, 400);

    const result = await fulfillFlutterwavePayment(adminClient(), tenantId, txRef);
    return json(result.body, result.status);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Renewal failed.' }, 500);
  }
});
