/**
 * License manager (main process).
 * - Holds the effective license status (verified offline from the stored token).
 * - Seeds a 14-day trial on first run using the dev key (see AGENTS.md / SYNC-AND-LICENSING.md).
 * - Activates renewal codes (tokens) entered by the admin.
 * - Renews online through the Supabase Edge Function `renew-license`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  nowIso,
  DEV_LICENSE_PUBLIC_KEY,
  DEV_LICENSE_PRIVATE_KEY,
  isPlanMonths,
  validPlanPrice,
  type Settings,
} from '@vitarx/core';
import type { LicensePlan, PaymentStart, PaymentVerifyResult, SubscriptionInput, SubscriptionRow } from '../shared/types';
import {
  licenseState,
  makeLicensePayload,
  signLicenseToken,
  type LicenseStatus,
} from '@vitarx/core/license';
import { audit, getSettings, outbox, type Db } from './db';

interface LicenseDbRow {
  id: string;
  tenant_id: string;
  plan: string;
  expires_at: string;
  token: string;
  max_devices: number;
  updated_at: string;
}

export class LicenseManager {
  constructor(
    private db: Db,
    private dataDir: string,
    private resourceDir: string | null,
    private emit: (name: string, payload: unknown) => void,
  ) {}

  /** Called after a database restore swaps the open handle. */
  setDb(db: Db): void {
    this.db = db;
  }

  /** Public key: settings → env → resources/license-public.pem → dev key (development only). */
  publicKey(): string {
    const settings = getSettings(this.db);
    if (settings.license_public_key && settings.license_public_key.includes('BEGIN PUBLIC KEY')) {
      return settings.license_public_key;
    }
    if (process.env.VRX_LICENSE_PUBLIC_KEY) return process.env.VRX_LICENSE_PUBLIC_KEY.replace(/\\n/g, '\n');
    if (this.resourceDir) {
      const p = join(this.resourceDir, 'license-public.pem');
      if (existsSync(p)) return readFileSync(p, 'utf8');
    }
    return DEV_LICENSE_PUBLIC_KEY;
  }

  private row(): LicenseDbRow | undefined {
    return this.db.prepare('SELECT * FROM licenses ORDER BY updated_at DESC LIMIT 1').get() as LicenseDbRow | undefined;
  }

  status(): LicenseStatus {
    const row = this.row();
    return licenseState(row?.token ?? null, this.publicKey());
  }

  isLocked(): boolean {
    return this.status().state === 'expired';
  }

  /** Seed a 14-day trial token on first run so a fresh install works offline. */
  ensureTrial(): void {
    const settings = getSettings(this.db);
    if (this.row() || settings.trial_seeded) return;
    const tenantId = settings.tenant_id || `trial-${settings.device_id.slice(0, 8)}`;
    const payload = makeLicensePayload({
      tenantId,
      plan: 'trial',
      expiresAt: new Date(Date.now() + 14 * 86_400_000),
      devices: 5,
    });
    const token = signLicenseToken(payload, DEV_LICENSE_PRIVATE_KEY);
    const now = nowIso();
    this.db.transaction(() => {
      // Deterministic id (= tenant id) so the cloud licenses row (also keyed by tenant id) merges cleanly.
      this.db
        .prepare(
          'INSERT INTO licenses(id, tenant_id, plan, expires_at, token, max_devices, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(tenantId, tenantId, 'trial', new Date(payload.exp * 1000).toISOString(), token, 5, now);
      this.db
        .prepare(
          'INSERT INTO settings(id, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
        )
        .run('trial_seeded', 'true', now);
    })();
  }

  /** Store a license token after verifying its signature. Used for renewal codes and sync. */
  activate(token: string, actor: { id: string | null; name: string }, source: 'code' | 'renewal' | 'sync'): LicenseStatus {
    const check = licenseState(token.trim(), this.publicKey());
    if (!check.tokenValid) {
      throw new Error(check.error || 'This renewal code is not valid.');
    }
    if (check.state === 'expired') {
      throw new Error('This renewal code has already expired.');
    }
    const now = nowIso();
    this.db.transaction(() => {
      // One license row per tenant, keyed by tenant id, so every device merges the same cloud row.
      // Drop any other row (for example the seeded trial row) so only the active tenant row remains.
      const id = check.tenantId ?? 'unknown-tenant';
      this.db.prepare('DELETE FROM licenses WHERE id <> ?').run(id);
      this.db.prepare("DELETE FROM outbox WHERE table_name = 'licenses' AND row_id <> ?").run(id);
      this.db
        .prepare(
          `INSERT INTO licenses(id, tenant_id, plan, expires_at, token, max_devices, updated_at, deleted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
           ON CONFLICT(id) DO UPDATE SET tenant_id = excluded.tenant_id, plan = excluded.plan, expires_at = excluded.expires_at,
             token = excluded.token, max_devices = excluded.max_devices, updated_at = excluded.updated_at, deleted_at = NULL`,
        )
        .run(id, check.tenantId, check.plan ?? 'monthly', check.expiresAt, token.trim(), check.maxDevices, now);
      // remember tenant id so sync uses it
      this.db
        .prepare(
          'INSERT INTO settings(id, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
        )
        .run('tenant_id', JSON.stringify(check.tenantId), now);
      outbox(this.db, 'licenses', id);
      audit(this.db, actor, `license.activate.${source}`, 'licenses', id, `expires ${check.expiresAt}`);
    })();
    const status = this.status();
    this.emit('license:changed', status);
    return status;
  }

  // -------------------------------------------------------------------------
  // Online payment (Flutterwave through the Supabase Edge Functions)
  // The amount always comes from the cloud price list, never from this device.
  // -------------------------------------------------------------------------

  private cloudBase(): { url: string; key: string } {
    // Cloud settings live only in the app .env file (apps/desktop/.env).
    const url = (process.env.VRX_SUPABASE_URL || '').trim().replace(/\/$/, '');
    const key = (process.env.VRX_SUPABASE_ANON_KEY || '').trim();
    if (!url || !key) throw new Error('Cloud connection needs VRX_SUPABASE_URL and VRX_SUPABASE_ANON_KEY in the desktop .env file.');
    return { url, key };
  }

  private cloudConfig(): { url: string; key: string; tenantId: string } {
    const settings: Settings = getSettings(this.db);
    const { url, key } = this.cloudBase();
    const tenantId = (process.env.VRX_TENANT_ID || settings.tenant_id || this.status().tenantId || '').trim();
    if (!tenantId || tenantId.startsWith('trial-')) {
      throw new Error('This trial license is not linked to a pharmacy tenant yet. Ask the developer to link it before paying online.');
    }
    return { url, key, tenantId };
  }

  /** Active subscription prices (in Naira) from the cloud price list. */
  async plans(): Promise<LicensePlan[]> {
    const { url, key } = this.cloudConfig();
    const res = await fetch(`${url}/functions/v1/vitarx-license-plans`, {
      headers: { Authorization: `Bearer ${key}`, apikey: key },
    });
    const body = (await res.json().catch(() => ({}))) as { plans?: LicensePlan[]; error?: string };
    if (!res.ok || !Array.isArray(body.plans)) throw new Error(body.error || 'Could not load subscription prices.');
    return body.plans;
  }

  /** Create a Flutterwave payment link for the chosen period. Returns the link and the tx_ref. */
  async startPayment(months: number): Promise<PaymentStart> {
    if (!isPlanMonths(months)) throw new Error('Choose a valid renewal period.');
    const { url, key, tenantId } = this.cloudConfig();
    const res = await fetch(`${url}/functions/v1/vitarx-license-checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, apikey: key },
      body: JSON.stringify({ tenant_id: tenantId, months }),
    });
    const body = (await res.json().catch(() => ({}))) as { tx_ref?: string; amount?: number; currency?: string; link?: string; error?: string };
    if (!res.ok || !body.link || !body.tx_ref || !body.amount) {
      throw new Error(body.error || `Could not start the payment (HTTP ${res.status}).`);
    }
    return { tx_ref: body.tx_ref, amount: Number(body.amount), currency: body.currency || 'NGN', link: body.link };
  }

  /** Ask the server to verify the Flutterwave payment. Only a verified payment extends the license. */
  async verifyPayment(txRef: string, actor: { id: string | null; name: string; role?: string }): Promise<PaymentVerifyResult> {
    const ref = txRef.trim();
    if (!ref) throw new Error('Payment reference is missing.');
    const { url, key, tenantId } = this.cloudConfig();
    const res = await fetch(`${url}/functions/v1/vitarx-renew-license`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, apikey: key },
      body: JSON.stringify({ tenant_id: tenantId, tx_ref: ref }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      paid?: boolean; pending?: boolean; token?: string; code?: string; expires_at?: string; message?: string; error?: string;
    };
    if (res.status === 202 || body.pending) {
      return { paid: false, pending: true, message: body.message || body.error || 'Payment is not confirmed yet.' };
    }
    if (!res.ok) throw new Error(body.error || `Payment verification failed (HTTP ${res.status}).`);
    if (body.paid && body.token) {
      // Flutterwave confirmed the payment on the server. Save the code in the local license table now.
      const status = this.activate(body.token, actor, 'renewal');
      const code = body.code || body.token;
      return {
        paid: true,
        status,
        code,
        message: body.message || `Payment confirmed. License extended to ${new Date(status.expiresAt ?? Date.now()).toLocaleDateString()}. Your code was saved on this device.`,
      };
    }
    return { paid: false, pending: true, message: body.message || 'Payment is not confirmed yet.' };
  }

  /** Remove the local license after the developer removes the cloud subscription. */
  revoke(actor: { id: string | null; name: string }): LicenseStatus {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM licenses').run();
      this.db.prepare("DELETE FROM outbox WHERE table_name = 'licenses'").run();
      audit(this.db, actor, 'license.revoke.sync', 'licenses', null, 'subscription removed by developer');
    })();
    const status = this.status();
    this.emit('license:changed', status);
    return status;
  }

  private devKey(): string {
    const devKey = process.env.VRX_DEV_KEY || process.env.LICENSE_DEV_KEY || '';
    if (!devKey) throw new Error('Set VRX_DEV_KEY in the app .env file to manage subscriptions.');
    return devKey;
  }

  private async adminCall<T>(body: Record<string, unknown>): Promise<T> {
    const { url, key } = this.cloudBase();
    const res = await fetch(`${url}/functions/v1/vitarx-license-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, apikey: key, 'x-dev-key': this.devKey() },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) throw new Error(data.error || `Subscription request failed (HTTP ${res.status}).`);
    return data;
  }

  /** Developer only: all pharmacy subscriptions in the cloud. */
  async subscriptions(): Promise<SubscriptionRow[]> {
    const data = await this.adminCall<{ subscriptions?: SubscriptionRow[] }>({ action: 'list' });
    return Array.isArray(data.subscriptions) ? data.subscriptions : [];
  }

  /** Developer only: add a new subscription or edit an existing one. */
  async saveSubscription(input: SubscriptionInput): Promise<SubscriptionRow> {
    const name = String(input.name ?? '').trim();
    if (!name) throw new Error('Enter the pharmacy name.');
    const payload: Record<string, unknown> = { action: input.id ? 'update' : 'create', name };
    if (input.id) payload.id = input.id;
    if (input.admin_email !== undefined) payload.admin_email = String(input.admin_email).trim();
    if (input.max_devices !== undefined) payload.max_devices = Number(input.max_devices);
    if (input.months !== undefined && input.months !== null) {
      const m = Number(input.months);
      if (!isPlanMonths(m)) throw new Error('Choose 1, 3, 6 or 12 months.');
      payload.months = m;
    }
    if (input.expires_at) payload.expires_at = input.expires_at;
    if (input.status) payload.status = input.status;
    const data = await this.adminCall<{ subscription: SubscriptionRow; error?: string }>(payload);
    if (!data.subscription) throw new Error(data.error || 'Subscription was not saved.');
    return data.subscription;
  }

  /** Developer only: remove a subscription. Linked devices lock on the next sync. */
  async deleteSubscription(id: string): Promise<{ removed: boolean; message: string }> {
    const target = String(id ?? '').trim();
    if (!target) throw new Error('Subscription id is required.');
    const data = await this.adminCall<{ removed?: boolean; message?: string }>({ action: 'delete', id: target });
    return { removed: Boolean(data.removed), message: data.message || 'Subscription removed.' };
  }

  /** Developer only: update the cloud price list used to verify every payment. */
  async savePlans(plans: LicensePlan[]): Promise<LicensePlan[]> {
    const devKey = process.env.VRX_DEV_KEY || process.env.LICENSE_DEV_KEY || '';
    if (!devKey) throw new Error('Set VRX_DEV_KEY in the app .env file to change subscription prices.');
    const clean = (plans ?? []).map((p) => ({ months: Number(p.months), price_ngn: Number(p.price_ngn) }));
    if (clean.length === 0) throw new Error('Enter at least one plan price.');
    for (const p of clean) {
      if (!isPlanMonths(p.months)) throw new Error('Only 1, 3, 6 or 12 month plans are allowed.');
      if (!validPlanPrice(p.price_ngn)) throw new Error('Each price must be greater than zero.');
    }
    const { url, key } = this.cloudConfig();
    const res = await fetch(`${url}/functions/v1/vitarx-license-plans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, apikey: key, 'x-dev-key': devKey },
      body: JSON.stringify({ plans: clean }),
    });
    const body = (await res.json().catch(() => ({}))) as { plans?: LicensePlan[]; error?: string };
    if (!res.ok || !Array.isArray(body.plans)) throw new Error(body.error || `Could not save prices (HTTP ${res.status}).`);
    return body.plans;
  }
}
