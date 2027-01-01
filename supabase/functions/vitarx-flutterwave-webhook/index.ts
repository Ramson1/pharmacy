// Supabase Edge Function: vitarx-flutterwave-webhook
// Deploy:  supabase functions deploy vitarx-flutterwave-webhook   (no JWT check needed for webhooks)
// Secret:  FLUTTERWAVE_WEBHOOK_HASH (the "Secret hash" you set in the Flutterwave dashboard)
//
// Flutterwave calls this URL after a payment. The header verif-hash must match the secret.
// The webhook body is never trusted for money values: fulfillment re-verifies the
// transaction directly with Flutterwave before extending the license.

import { json, adminClient, fulfillFlutterwavePayment, safeEqual } from '../_shared/license.ts';

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const expected = Deno.env.get('FLUTTERWAVE_WEBHOOK_HASH') ?? '';
  const given = req.headers.get('verif-hash') ?? '';
  if (!expected || !safeEqual(given, expected)) return json({ error: 'Invalid webhook signature.' }, 401);

  try {
    const body = await req.json().catch(() => ({}));
    const data = (body?.data ?? {}) as Record<string, unknown>;
    const txRef = String(data.tx_ref ?? '').trim();
    const meta = (data.meta ?? {}) as Record<string, unknown>;
    const tenantId = String(meta.tenant_id ?? '').trim();
    if (!txRef || !tenantId) return json({ received: true, ignored: 'Missing reference or tenant.' });

    const status = String(data.status ?? '').toLowerCase();
    if (status !== 'successful') return json({ received: true, ignored: `Payment status is ${status || 'unknown'}.` });

    const result = await fulfillFlutterwavePayment(adminClient(), tenantId, txRef);
    // Flutterwave retries on non-2xx. Only a server error should trigger a retry.
    return json({ received: true, result: result.body }, result.status >= 500 ? 500 : 200);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Webhook failed.' }, 500);
  }
});
