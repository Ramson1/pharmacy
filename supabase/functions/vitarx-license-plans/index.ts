// Supabase Edge Function: vitarx-license-plans
// Deploy:  supabase functions deploy vitarx-license-plans
// Secrets: LICENSE_DEV_KEY (must match VRX_DEV_KEY in the desktop app .env file)
//
// GET  -> { plans: [{ months, price_ngn }] }  (public price list)
// POST -> header x-dev-key: <LICENSE_DEV_KEY>, body { plans: [{ months, price_ngn }] }
//         Developer only: updates the price list used to verify every payment.

import { CORS, json, adminClient, listPlans, safeEqual, ALLOWED_MONTHS } from '../_shared/license.ts';

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  const admin = adminClient();

  if (req.method === 'GET') {
    try {
      return json({ plans: await listPlans(admin) });
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : 'Could not load prices.' }, 500);
    }
  }

  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  try {
    const devKey = Deno.env.get('LICENSE_DEV_KEY') ?? '';
    const given = req.headers.get('x-dev-key') ?? '';
    if (!devKey || !safeEqual(given, devKey)) return json({ error: 'Developer key is not valid.' }, 403);

    const body = await req.json().catch(() => ({}));
    const input = Array.isArray(body.plans) ? body.plans : [];
    if (input.length === 0) return json({ error: 'Send at least one plan price.' }, 400);

    const clean: Array<{ months: number; price_ngn: number }> = [];
    for (const item of input) {
      const months = Number(item?.months);
      const price = Number(item?.price_ngn);
      if (!ALLOWED_MONTHS.includes(months)) return json({ error: `Plan period ${months} is not allowed. Use 1, 3, 6 or 12.` }, 400);
      if (!Number.isFinite(price) || price <= 0 || price > 100_000_000) return json({ error: 'Each price must be greater than zero.' }, 400);
      clean.push({ months, price_ngn: price });
    }

    const now = new Date().toISOString();
    const { error } = await admin.from('vitarx_license_plans').upsert(
      clean.map((p) => ({ months: p.months, price_ngn: p.price_ngn, active: true, updated_at: now })),
      { onConflict: 'months' },
    );
    if (error) throw error;

    return json({ plans: await listPlans(admin) });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Could not save prices.' }, 500);
  }
});
