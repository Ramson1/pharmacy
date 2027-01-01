// Supabase Edge Function: vitarx-license-admin
// Deploy:  supabase functions deploy vitarx-license-admin
// Secrets: LICENSE_DEV_KEY (must match VRX_DEV_KEY in the desktop app .env file), LICENSE_PRIVATE_KEY
//
// Developer only. Header x-dev-key is required on every call.
// POST { action: 'list' } -> { subscriptions: [...] }
// POST { action: 'create', name, admin_email?, months, max_devices? } -> { subscription }
// POST { action: 'update', id, name?, admin_email?, status?, max_devices?, expires_at?, months? } -> { subscription }
// POST { action: 'delete', id } -> { removed: true, message }
//
// Creates, edits and removes pharmacy subscriptions. A subscription license token is
// signed here and reaches the pharmacy devices through cloud sync or a code share.

import { CORS, json, adminClient, safeEqual, ALLOWED_MONTHS, extendExpiry, signLicenseToken } from '../_shared/license.ts';

interface TenantRow {
  id: string;
  name: string;
  admin_email: string | null;
  status: string;
  max_devices: number;
  created_at: string;
}

interface LicenseRow {
  id: string;
  tenant_id: string;
  plan: string;
  expires_at: string;
  token: string;
  max_devices: number;
  updated_at: string;
  deleted_at: string | null;
}

function toSubscription(t: TenantRow, l: LicenseRow | null) {
  return {
    id: t.id,
    name: t.name,
    admin_email: t.admin_email ?? '',
    status: t.status,
    max_devices: Number(l?.max_devices ?? t.max_devices ?? 5),
    plan: l?.plan ?? null,
    expires_at: l?.deleted_at ? null : l?.expires_at ?? null,
    has_license: Boolean(l?.token && !l.deleted_at),
    created_at: t.created_at,
  };
}

function cleanEmail(value: unknown): string {
  const email = String(value ?? '').trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Enter a valid admin email address.');
  }
  return email;
}

function cleanMaxDevices(value: unknown, fallback = 5): number {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 1 || n > 500) throw new Error('Devices must be between 1 and 500.');
  return n;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const devKey = Deno.env.get('LICENSE_DEV_KEY') ?? '';
  const given = req.headers.get('x-dev-key') ?? '';
  if (!devKey || !safeEqual(given, devKey)) return json({ error: 'Developer key is not valid.' }, 403);

  const privatePem = Deno.env.get('LICENSE_PRIVATE_KEY');
  if (!privatePem) return json({ error: 'Server is missing LICENSE_PRIVATE_KEY.' }, 500);

  try {
    const admin = adminClient();
    const body = await req.json().catch(() => ({}));
    const action = String(body.action ?? 'list').trim().toLowerCase();
    const now = new Date();

    if (action === 'list') {
      const [{ data: tenants, error: tErr }, { data: licenses, error: lErr }] = await Promise.all([
        admin
          .from('vitarx_tenants')
          .select('id, name, admin_email, status, max_devices, created_at')
          .neq('status', 'removed')
          .order('created_at', { ascending: false }),
        admin
          .from('vitarx_licenses')
          .select('id, tenant_id, plan, expires_at, token, max_devices, updated_at, deleted_at'),
      ]);
      if (tErr) throw tErr;
      if (lErr) throw lErr;
      const byTenant = new Map<string, LicenseRow>();
      for (const l of (licenses ?? []) as LicenseRow[]) byTenant.set(String(l.tenant_id), l);
      const subscriptions = ((tenants ?? []) as TenantRow[]).map((t) => toSubscription(t, byTenant.get(String(t.id)) ?? null));
      return json({ subscriptions });
    }

    if (action === 'create') {
      const name = String(body.name ?? '').trim();
      if (!name) return json({ error: 'Enter the pharmacy name.' }, 400);
      const email = cleanEmail(body.admin_email);
      const months = Number(body.months ?? 0);
      if (!ALLOWED_MONTHS.includes(months)) return json({ error: 'Choose 1, 3, 6 or 12 months.' }, 400);
      const maxDevices = cleanMaxDevices(body.max_devices, 5);

      const { data: tenant, error: insErr } = await admin
        .from('vitarx_tenants')
        .insert({ name, admin_email: email || null, status: 'active', max_devices: maxDevices })
        .select('id, name, admin_email, status, max_devices, created_at')
        .single();
      if (insErr) throw insErr;
      const t = tenant as TenantRow;

      const expires = extendExpiry(null, now, months);
      const token = await signLicenseToken(privatePem, {
        tenantId: t.id,
        plan: 'monthly',
        expiresAt: expires,
        issuedAt: now,
        maxDevices,
      });
      const licPayload = {
        id: t.id,
        tenant_id: t.id,
        plan: 'monthly',
        expires_at: expires.toISOString(),
        token,
        max_devices: maxDevices,
        updated_at: now.toISOString(),
        deleted_at: null,
      };
      const { error: upErr } = await admin.from('vitarx_licenses').upsert(licPayload, { onConflict: 'id' });
      if (upErr) {
        await admin.from('vitarx_tenants').delete().eq('id', t.id);
        throw upErr;
      }
      const subscription = toSubscription(t, licPayload as LicenseRow);
      return json({ subscription: { ...subscription, code: token } });
    }

    if (action === 'update') {
      const id = String(body.id ?? '').trim();
      if (!id) return json({ error: 'Subscription id is required.' }, 400);

      const { data: tenantData, error: tErr } = await admin
        .from('vitarx_tenants')
        .select('id, name, admin_email, status, max_devices, created_at')
        .eq('id', id)
        .maybeSingle();
      if (tErr) throw tErr;
      if (!tenantData) return json({ error: 'Subscription not found.' }, 404);
      const tenant = tenantData as TenantRow;

      const { data: licData, error: lErr } = await admin
        .from('vitarx_licenses')
        .select('*')
        .eq('tenant_id', id)
        .maybeSingle();
      if (lErr) throw lErr;
      const current = (licData ?? null) as LicenseRow | null;

      const name = body.name !== undefined ? String(body.name).trim() : tenant.name;
      if (!name) return json({ error: 'Enter the pharmacy name.' }, 400);
      const email = body.admin_email !== undefined ? cleanEmail(body.admin_email) : String(tenant.admin_email ?? '');
      const status = body.status !== undefined ? String(body.status).trim().toLowerCase() : tenant.status;
      if (!['active', 'suspended'].includes(status)) return json({ error: 'Status must be active or suspended.' }, 400);
      const maxDevices = cleanMaxDevices(body.max_devices, Number(current?.max_devices ?? tenant.max_devices ?? 5));

      let expires: Date;
      if (body.expires_at !== undefined && body.expires_at !== null && String(body.expires_at).trim() !== '') {
        const parsed = new Date(String(body.expires_at));
        if (Number.isNaN(parsed.getTime())) return json({ error: 'Enter a valid expiry date.' }, 400);
        if (parsed.getTime() <= now.getTime()) return json({ error: 'Expiry date must be in the future. Use Remove to cancel a subscription.' }, 400);
        expires = parsed;
      } else if (body.months !== undefined && body.months !== null && String(body.months).trim() !== '') {
        const months = Number(body.months);
        if (!ALLOWED_MONTHS.includes(months)) return json({ error: 'Choose 1, 3, 6 or 12 months.' }, 400);
        expires = extendExpiry(current?.deleted_at ? null : current?.expires_at, now, months);
      } else if (current?.expires_at && !current.deleted_at) {
        expires = new Date(current.expires_at);
      } else {
        return json({ error: 'Set an expiry date or choose months to add.' }, 400);
      }

      const plan = current?.plan || 'monthly';
      const token = await signLicenseToken(privatePem, {
        tenantId: id,
        plan,
        expiresAt: expires,
        issuedAt: now,
        maxDevices,
      });

      const { error: upTErr } = await admin
        .from('vitarx_tenants')
        .update({ name, admin_email: email || null, status, max_devices: maxDevices })
        .eq('id', id);
      if (upTErr) throw upTErr;

      const licPayload = {
        id: id,
        tenant_id: id,
        plan,
        expires_at: expires.toISOString(),
        token,
        max_devices: maxDevices,
        updated_at: now.toISOString(),
        deleted_at: null,
      };
      const { error: upLErr } = await admin.from('vitarx_licenses').upsert(licPayload, { onConflict: 'id' });
      if (upLErr) throw upLErr;

      const updatedTenant: TenantRow = { ...tenant, name, admin_email: email || null, status, max_devices: maxDevices };
      return json({ subscription: { ...toSubscription(updatedTenant, licPayload as LicenseRow), code: token } });
    }

    if (action === 'delete') {
      const id = String(body.id ?? '').trim();
      if (!id) return json({ error: 'Subscription id is required.' }, 400);
      const nowIso = now.toISOString();
      // Keep the row as a soft-deleted license so pharmacy devices receive the lock on sync.
      const { error: lErr } = await admin
        .from('vitarx_licenses')
        .update({ deleted_at: nowIso, updated_at: nowIso })
        .eq('tenant_id', id);
      if (lErr) throw lErr;
      const { error: tErr } = await admin
        .from('vitarx_tenants')
        .update({ status: 'removed' })
        .eq('id', id);
      if (tErr) throw tErr;
      return json({ removed: true, message: 'Subscription removed. Linked devices lock on the next sync.' });
    }

    return json({ error: `Unknown action: ${action}` }, 400);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Subscription request failed.' }, 500);
  }
});
