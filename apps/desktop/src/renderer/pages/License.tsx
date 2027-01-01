import { useState } from 'react';
import { BadgeCheck, CreditCard, KeyRound, ShieldAlert } from 'lucide-react';
import { can } from '@vitarx/core';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { fmtDate, timeAgo } from '../lib/format';
import { Button, Card, Field, Input, PageHeader, Pill, useAction, useLoad, useToast } from '../components/ui';
import { SubscriptionPay } from '../components/SubscriptionPay';
import type { DeviceRow } from '../../shared/types';

export default function License() {
  const { session, license, refreshLicense } = useApp();
  const toast = useToast();
  const [code, setCode] = useState('');
  const [lastMessage, setLastMessage] = useState<string | null>(null);
  const { busy, run } = useAction();
  const devices = useLoad<DeviceRow[]>(() => api.rpc('staff.list').then((r) => r.devices).catch(() => []), []);
  const canManage = can(session.role, 'license.manage');

  const activate = async () => {
    if (!code.trim()) return toast('Paste the renewal code first.', 'error');
    const res = await run(() => api.rpc('license.activate', { code: code.trim() }));
    if (res) { setCode(''); setLastMessage('Renewal code accepted. This device is unlocked.'); await refreshLicense(); toast('License activated.', 'ok'); }
  };

  const tone = license.state === 'active' ? 'ok' : license.state === 'expiring' ? 'warn' : 'danger';

  return (
    <div className="stack">
      <PageHeader title="License & Subscription" subtitle="Monthly subscription. Renew online with Flutterwave; all linked devices unlock together." />

      {lastMessage && <div className="banner info"><BadgeCheck size={16} /> {lastMessage}</div>}

      <div className="grid-2">
        <Card>
          <div className="card-head">
            <div><div className="card-title"><KeyRound size={17} /> Subscription status</div><div className="card-sub">Verified offline from a signed license token</div></div>
            <Pill tone={tone}>{license.state}</Pill>
          </div>
          <div className="stack" style={{ gap: 7 }}>
            <div className="summary-line"><span>Plan</span><span className="bold">{license.plan === 'trial' ? 'Free trial' : license.plan ?? '—'}</span></div>
            <div className="summary-line"><span>Valid until</span><span className="bold">{fmtDate(license.expiresAt)}</span></div>
            <div className="summary-line"><span>Days remaining</span><span className="bold">{license.daysLeft}</span></div>
            <div className="summary-line"><span>Device allowance</span><span>{license.maxDevices} device{license.maxDevices === 1 ? '' : 's'}</span></div>
            <div className="summary-line"><span>Tenant</span><span className="mono small">{license.tenantId ?? '—'}</span></div>
            <div className="summary-line"><span>Token</span><span>{license.tokenValid ? <Pill tone="ok">Signature valid</Pill> : <Pill tone="danger">Invalid</Pill>}</span></div>
            {license.error && <div className="banner danger"><ShieldAlert size={15} /> {license.error}</div>}
            {license.state === 'expiring' && <div className="banner warn">Your subscription ends in {license.daysLeft} day{license.daysLeft === 1 ? '' : 's'}. Renew now to avoid locking every device.</div>}
            {license.state === 'expired' && <div className="banner danger">Expired. Pay online below or enter a renewal code to unlock.</div>}
          </div>
        </Card>

        <Card>
          <div className="card-head"><div><div className="card-title">Enter renewal code</div><div className="card-sub">Any device can accept the code from a renewal (admin device or another phone).</div></div></div>
          <div className="form-stack">
            <Field label="Renewal code (starts with vrx1.)">
              <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="vrx1.…" spellCheck={false} />
            </Field>
            <Button variant="primary" loading={busy} disabled={!canManage && license.state !== 'expired'} onClick={() => void activate()}><KeyRound size={15} /> Activate code</Button>
            {!canManage && <div className="muted small">Only the administrator can apply a renewal code while the license is active.</div>}
          </div>
        </Card>
      </div>

      <Card>
        <div className="card-head">
          <div>
            <div className="card-title"><CreditCard size={17} /> Pay subscription with Flutterwave {canManage ? '' : '(admin only)'}</div>
            <div className="card-sub">Price is set by the developer. Payment is verified by Flutterwave before the license is extended.</div>
          </div>
        </div>
        {canManage ? (
          <SubscriptionPay />
        ) : (
          <div className="banner info">Only the administrator can renew the subscription online.</div>
        )}
      </Card>

      <Card>
        <div className="card-head">
          <div><div className="card-title">Linked devices</div><div className="card-sub">Devices unlock and lock together through the shared license. Sync status is shown under Staff & Devices.</div></div>
          <Button size="sm" variant="ghost" onClick={() => void devices.reload()}>Refresh</Button>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Device</th><th>Kind</th><th>Last sync</th></tr></thead>
            <tbody>
              {(devices.data ?? []).map((d) => (
                <tr key={d.id}><td className="strong">{d.name}</td><td>{d.kind}</td><td>{d.last_sync_at ? timeAgo(d.last_sync_at) : 'never'}</td></tr>
              ))}
              {(devices.data ?? []).length === 0 && <tr><td colSpan={3} className="muted">No devices recorded yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
