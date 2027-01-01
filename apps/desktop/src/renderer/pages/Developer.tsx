import { useEffect, useState } from 'react';
import { Banknote, Cloud, Layers, Pencil, Plus, RefreshCw, Save, SquareTerminal, ShieldCheck, Trash2 } from 'lucide-react';
import { formatNaira, PLAN_MONTHS } from '@vitarx/core';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { fmtDateTime, timeAgo } from '../lib/format';
import { Button, Card, EmptyState, Field, Input, PageHeader, Pill, Select, Textarea, useAction, useLoad, useToast } from '../components/ui';
import type { SubscriptionInput, SubscriptionRow, SyncStatus } from '../../shared/types';

function toDateInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function daysLeft(iso: string | null): number | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return Math.ceil((d.getTime() - Date.now()) / 86_400_000);
}

export default function Developer() {
  const toast = useToast();
  const { busy, run } = useAction();
  const syncRes = useLoad<SyncStatus>(() => api.rpc('sync.status'), []);
  const sync = syncRes.data;

  const [sql, setSql] = useState('');
  const [result, setResult] = useState<string | null>(null);
  const [pricePlans, setPricePlans] = useState<Array<{ months: number; price_ngn: string }>>(
    PLAN_MONTHS.map((m) => ({ months: m, price_ngn: '' })),
  );
  const [priceNote, setPriceNote] = useState<string | null>(null);
  const [priceBusy, setPriceBusy] = useState(false);

  // Subscriptions (developer CRUD in the cloud)
  const [subs, setSubs] = useState<SubscriptionRow[] | null>(null);
  const [subNote, setSubNote] = useState<string | null>(null);
  const [subBusy, setSubBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [subName, setSubName] = useState('');
  const [subEmail, setSubEmail] = useState('');
  const [subMaxDevices, setSubMaxDevices] = useState('5');
  const [subMonths, setSubMonths] = useState('1');
  const [subExpiry, setSubExpiry] = useState('');
  const [subExtend, setSubExtend] = useState('0');

  const testSync = async () => {
    const res = await run(() => api.rpc('sync.test'));
    if (res) toast(res.message, res.ok ? 'ok' : 'error');
  };

  const syncNow = async () => {
    const res = await run(() => api.rpc('sync.now'));
    if (res) {
      if (res.state === 'ok') toast('Sync finished.', 'ok');
      else toast(res.last_error || `Sync state: ${res.state}`, res.state === 'offline' ? 'info' : 'error');
      void syncRes.reload();
    }
  };

  const loadPlans = async () => {
    try {
      const list = await api.rpc('license.plans');
      const byMonths = new Map<number, number>();
      for (const p of list) byMonths.set(Number(p.months), Number(p.price_ngn));
      setPricePlans(PLAN_MONTHS.map((m) => ({ months: m, price_ngn: byMonths.has(m) ? String(byMonths.get(m)) : '' })));
      setPriceNote(null);
    } catch (e) {
      setPriceNote(e instanceof Error ? e.message : 'Could not load prices from the cloud.');
    }
  };

  const loadSubs = async () => {
    try {
      const list = await api.rpc('license.subscriptions');
      setSubs(list);
      setSubNote(null);
    } catch (e) {
      setSubs([]);
      setSubNote(e instanceof Error ? e.message : 'Could not load subscriptions from the cloud.');
    }
  };

  useEffect(() => { void loadPlans(); void loadSubs(); }, []);

  const savePlans = async () => {
    const clean = pricePlans.map((p) => ({ months: p.months, price_ngn: Number(p.price_ngn) }));
    if (clean.some((p) => !Number.isFinite(p.price_ngn) || p.price_ngn <= 0)) return toast('Enter a price greater than zero for every plan.', 'error');
    setPriceBusy(true);
    try {
      const saved = await api.rpc('license.savePlans', { plans: clean });
      const byMonths = new Map<number, number>();
      for (const p of saved) byMonths.set(Number(p.months), Number(p.price_ngn));
      setPricePlans(PLAN_MONTHS.map((m) => ({ months: m, price_ngn: byMonths.has(m) ? String(byMonths.get(m)) : '' })));
      setPriceNote(null);
      toast('Subscription prices saved. New payments use these amounts.', 'ok');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save prices.', 'error');
    } finally {
      setPriceBusy(false);
    }
  };

  const resetSubForm = () => {
    setEditingId(null);
    setSubName('');
    setSubEmail('');
    setSubMaxDevices('5');
    setSubMonths('1');
    setSubExpiry('');
    setSubExtend('0');
  };

  const editSub = (s: SubscriptionRow) => {
    setEditingId(s.id);
    setSubName(s.name);
    setSubEmail(s.admin_email || '');
    setSubMaxDevices(String(s.max_devices || 5));
    setSubExpiry(toDateInput(s.expires_at));
    setSubExtend('0');
  };

  const saveSub = async () => {
    if (!subName.trim()) return toast('Enter the pharmacy name.', 'error');
    const input: SubscriptionInput = {
      id: editingId ?? undefined,
      name: subName.trim(),
      admin_email: subEmail.trim(),
      max_devices: Number(subMaxDevices) || 5,
    };
    if (editingId) {
      if (Number(subExtend) > 0) input.months = Number(subExtend);
      else if (subExpiry) input.expires_at = new Date(`${subExpiry}T23:59:59`).toISOString();
    } else {
      input.months = Number(subMonths) || 1;
    }
    setSubBusy(true);
    try {
      const saved = await api.rpc('license.saveSubscription', input);
      toast(
        editingId
          ? `Subscription for ${saved.name} updated. Devices get the new code on sync.`
          : `Subscription for ${saved.name} added. Link devices with tenant id ${saved.id}.`,
        'ok',
      );
      resetSubForm();
      await loadSubs();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save the subscription.', 'error');
    } finally {
      setSubBusy(false);
    }
  };

  const removeSub = async (s: SubscriptionRow) => {
    if (!window.confirm(`Remove the subscription for ${s.name}? Linked devices lock on the next sync.`)) return;
    setSubBusy(true);
    try {
      const res = await api.rpc('license.deleteSubscription', { id: s.id });
      toast(res.message, 'ok');
      if (editingId === s.id) resetSubForm();
      await loadSubs();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not remove the subscription.', 'error');
    } finally {
      setSubBusy(false);
    }
  };

  const runSql = async () => {
    if (!sql.trim()) return toast('Enter a SQL statement.', 'error');
    try {
      const res = await api.rpc('dev.sql', { sql });
      setResult(JSON.stringify(res, null, 2));
      toast('Statement ran.', 'ok');
    } catch (e) {
      setResult(e instanceof Error ? e.message : 'Statement failed.');
      toast(e instanceof Error ? e.message : 'Statement failed.', 'error');
    }
  };

  return (
    <div className="stack">
      <PageHeader title="Developer" subtitle="Owner-only tools. Developer actions do not show up in the audit log." />

      <div className="banner info">
        <ShieldCheck size={15} /> Signed in as the developer account. You can override every page, every role and every lock.
      </div>

      <div className="grid-2">
        <Card>
          <div className="card-head"><div><div className="card-title"><Cloud size={17} /> Online sync (Supabase)</div><div className="card-sub">The cloud connection is set in the app .env file, not in this page.</div></div></div>
          <div className="stack" style={{ gap: 10 }}>
            <div className="muted small">
              In <span className="mono">apps/desktop/.env</span> set <span className="mono">VRX_SUPABASE_URL</span>, <span className="mono">VRX_SUPABASE_ANON_KEY</span> and <span className="mono">VRX_TENANT_ID</span>, then restart the desktop app.
              In <span className="mono">apps/mobile/.env</span> set <span className="mono">EXPO_PUBLIC_SUPABASE_URL</span>, <span className="mono">EXPO_PUBLIC_SUPABASE_ANON_KEY</span> and <span className="mono">EXPO_PUBLIC_TENANT_ID</span> with the same project and tenant, then restart the mobile app.
            </div>
            <div className="row wrap">
              <Button onClick={() => void testSync()}><RefreshCw size={15} /> Test connection</Button>
              <Button variant="ghost" onClick={() => void syncNow()}><Cloud size={15} /> Sync now</Button>
            </div>
          </div>
        </Card>

        <Card>
          <div className="card-head"><div><div className="card-title">Sync status</div><div className="card-sub">Current device and queue</div></div></div>
          {sync ? (
            <div className="stack" style={{ gap: 8 }}>
              <div className="summary-line"><span>State</span><Pill tone={sync.state === 'ok' ? 'ok' : sync.state === 'error' ? 'danger' : sync.state === 'disabled' ? '' : 'warn'}>{sync.state}</Pill></div>
              <div className="summary-line"><span>Configured</span><span>{sync.configured ? 'Yes' : 'No'}</span></div>
              <div className="summary-line"><span>Online</span><span>{sync.online ? 'Yes' : 'No'}</span></div>
              <div className="summary-line"><span>Queued changes</span><span>{sync.pending}</span></div>
              <div className="summary-line"><span>Last push</span><span>{sync.last_push_at ? `${timeAgo(sync.last_push_at)} (${fmtDateTime(sync.last_push_at)})` : 'never'}</span></div>
              <div className="summary-line"><span>Last pull</span><span>{sync.last_pull_at ? timeAgo(sync.last_pull_at) : 'never'}</span></div>
              <div className="summary-line"><span>Device ID</span><span className="mono small">{sync.device_id.slice(0, 8)}</span></div>
              <div className="summary-line"><span>Tenant</span><span className="mono small">{sync.tenant_id || '—'}</span></div>
              {sync.last_error && <div className="banner warn">{sync.last_error}</div>}
              <div className="muted small">Setup steps are in docs/SYNC-AND-LICENSING.md.</div>
            </div>
          ) : <EmptyState title="Loading sync status…" />}
        </Card>
      </div>

      <Card>
        <div className="card-head">
          <div>
            <div className="card-title"><Banknote size={17} /> License &amp; subscription pricing</div>
            <div className="card-sub">Amounts in Naira (₦) for each renewal period. Every Flutterwave payment is checked against these prices before the license is extended.</div>
          </div>
          <Button size="sm" variant="ghost" onClick={() => void loadPlans()}><RefreshCw size={14} /> Reload from cloud</Button>
        </div>
        {priceNote && <div className="banner info" style={{ marginBottom: 10 }}>Cloud price list not reachable: {priceNote}</div>}
        <div className="form-stack">
          <div className="grid-2">
            {pricePlans.map((p, i) => (
              <Field key={p.months} label={`${p.months} ${p.months === 1 ? 'month' : 'months'} price (₦)`} hint={p.price_ngn && Number(p.price_ngn) > 0 ? `Shown to admin as ${formatNaira(Number(p.price_ngn))}` : 'Enter the price in Naira'}>
                <Input type="number" min={0} step="100" value={p.price_ngn} onChange={(e) => setPricePlans((list) => list.map((x, idx) => idx === i ? { ...x, price_ngn: e.target.value } : x))} placeholder="e.g. 15000" />
              </Field>
            ))}
          </div>
          <div className="row wrap">
            <Button variant="edit" loading={priceBusy} onClick={() => void savePlans()}><Save size={15} /> Save prices</Button>
          </div>
          <div className="muted small">Prices live in the cloud (table license_plans). To change them from here, set the same secret in both places: <span className="mono">VRX_DEV_KEY</span> in the app .env file and <span className="mono">LICENSE_DEV_KEY</span> in Supabase secrets. The payment service reads the price from the cloud, never from the desktop.</div>
        </div>
      </Card>

      <Card>
        <div className="card-head">
          <div>
            <div className="card-title"><Layers size={17} /> Subscriptions</div>
            <div className="card-sub">Add, edit or remove a pharmacy subscription. Each month adds 30 days. If days remain, the new days start at the current expiry date.</div>
          </div>
          <Button size="sm" variant="ghost" onClick={() => void loadSubs()}><RefreshCw size={14} /> Reload from cloud</Button>
        </div>
        {subNote && <div className="banner info" style={{ marginBottom: 10 }}>Cloud subscriptions not reachable: {subNote}</div>}
        <div className="form-stack">
          <div className="grid-2">
            <Field label="Pharmacy name">
              <Input value={subName} onChange={(e) => setSubName(e.target.value)} placeholder="e.g. Mama Put Dispensing" />
            </Field>
            <Field label="Admin email">
              <Input type="email" value={subEmail} onChange={(e) => setSubEmail(e.target.value)} placeholder="owner@example.com" />
            </Field>
            <Field label="Devices">
              <Input type="number" min={1} step="1" value={subMaxDevices} onChange={(e) => setSubMaxDevices(e.target.value)} />
            </Field>
            {editingId ? (
              <Field label="Expiry date" hint="Use 'Add months' below to extend from the current expiry date instead.">
                <Input type="date" value={subExpiry} onChange={(e) => setSubExpiry(e.target.value)} />
              </Field>
            ) : (
              <Field label="Period" hint="Each month adds 30 days from today.">
                <Select value={subMonths} onChange={(e) => setSubMonths(e.target.value)}>
                  {PLAN_MONTHS.map((m) => <option key={m} value={m}>{m} {m === 1 ? 'month' : 'months'}</option>)}
                </Select>
              </Field>
            )}
          </div>
          {editingId && (
            <div className="form-row">
              <Field label="Add months from current expiry (optional)" hint="If some days remain, the added days start at the current expiry date.">
                <Select value={subExtend} onChange={(e) => setSubExtend(e.target.value)}>
                  <option value="0">Keep the expiry date above</option>
                  {PLAN_MONTHS.map((m) => <option key={m} value={m}>Add {m} {m === 1 ? 'month' : 'months'} (30 days each)</option>)}
                </Select>
              </Field>
            </div>
          )}
          <div className="row wrap">
            <Button variant={editingId ? 'edit' : 'mint'} loading={subBusy} onClick={() => void saveSub()}>
              {editingId ? <><Save size={15} /> Save changes</> : <><Plus size={15} /> Add subscription</>}
            </Button>
            {editingId && <Button variant="ghost" onClick={resetSubForm}>Cancel edit</Button>}
          </div>
          <div className="muted small">Subscriptions live in the cloud prescriptions <span className="mono">vitarx_tenants</span> and <span className="mono">vitarx_licenses</span>. The function <span className="mono">license-admin</span> needs <span className="mono">LICENSE_DEV_KEY</span> and <span className="mono">LICENSE_PRIVATE_KEY</span> in Supabase secrets.</div>
        </div>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table">
            <thead><tr><th>Pharmacy</th><th>Admin email</th><th>Status</th><th>Expires</th><th>Days left</th><th>Devices</th><th>Actions</th></tr></thead>
            <tbody>
              {(subs ?? []).map((s) => {
                const left = daysLeft(s.expires_at);
                const expired = left != null && left <= 0;
                return (
                  <tr key={s.id}>
                    <td className="strong">{s.name}<div className="muted small mono">{s.id}</div></td>
                    <td>{s.admin_email || '—'}</td>
                    <td><Pill tone={expired ? 'danger' : s.status === 'active' ? 'ok' : 'warn'}>{expired ? 'expired' : s.status}</Pill></td>
                    <td>{s.expires_at ? new Date(s.expires_at).toLocaleDateString() : '—'}</td>
                    <td>{left == null ? '—' : Math.max(0, left)}</td>
                    <td>{s.max_devices}</td>
                    <td>
                      <div className="row" style={{ gap: 6 }}>
                        <Button size="sm" variant="edit" onClick={() => editSub(s)}><Pencil size={13} /> Edit</Button>
                        <Button size="sm" variant="danger" disabled={subBusy} onClick={() => void removeSub(s)}><Trash2 size={13} /> Remove</Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {subs && subs.length === 0 && <tr><td colSpan={7} className="muted">No subscriptions yet. Add one above.</td></tr>}
              {!subs && <tr><td colSpan={7} className="muted">Loading subscriptions…</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <div className="card-head">
          <div><div className="card-title"><SquareTerminal size={17} /> Override data (SQL console)</div><div className="card-sub">Read or change any table directly. Use with care. These actions are hidden from the audit log.</div></div>
        </div>
        <div className="form-stack">
          <Textarea value={sql} onChange={(e) => setSql(e.target.value)} placeholder="SELECT id, name, role FROM users;   or   UPDATE settings SET value = '&quot;My Pharmacy&quot;' WHERE id = 'pharmacy_name';" style={{ minHeight: 120, fontFamily: 'Consolas, monospace', fontSize: 12.5 }} spellCheck={false} />
          <div className="row">
            <Button variant="primary" loading={busy} onClick={() => void runSql()}><SquareTerminal size={15} /> Run statement</Button>
            <Button variant="ghost" onClick={() => { setSql(''); setResult(null); }}>Clear</Button>
          </div>
          {result && (
            <pre className="glass-thin" style={{ margin: 0, padding: '12px 14px', maxHeight: 280, overflow: 'auto', fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{result}</pre>
          )}
        </div>
      </Card>
    </div>
  );
}
