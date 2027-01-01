import { useEffect, useState } from 'react';
import { Cloud, DatabaseBackup, Download, History, KeyRound, Landmark, Monitor, Moon, RotateCcw, Save, Store, Percent, Sun, Upload, Wifi } from 'lucide-react';
import { can, type Settings, type ThemeMode } from '@vitarx/core';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { fmtDateTime, timeAgo } from '../lib/format';
import { Button, Card, ConfirmDialog, EmptyState, Field, Input, PageHeader, PasswordInput, Pill, SearchInput, Segmented, Select, Textarea, Toggle, useAction, useLoad, useToast } from '../components/ui';
import BrandCredit from '../components/BrandCredit';
import type { AuditRow, BackupInfo, Bootstrap, LanMobileInfo, SyncStatus } from '../../shared/types';

type Tab = 'pharmacy' | 'bank' | 'appearance' | 'tax' | 'backup' | 'security';

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string; hint: string; Icon: typeof Sun }> = [
  { value: 'light', label: 'Light', hint: 'Soft mint glass with emerald and teal.', Icon: Sun },
  { value: 'dark', label: 'Dark', hint: 'Deep forest glass with emerald and teal accents.', Icon: Moon },
  { value: 'auto', label: 'Auto', hint: 'Follows your Windows / macOS theme.', Icon: Monitor },
];

export default function SettingsPage() {
  const { settings, refreshSettings, session } = useApp();
  const canManage = can(session.role, 'settings.manage');
  const canBackup = can(session.role, 'backup.manage');
  const canSync = can(session.role, 'sync.manage');
  const toast = useToast();
  // Staff without the settings right start on Appearance and see only Appearance and Security.
  const [tab, setTab] = useState<Tab>(() => (can(session.role, 'settings.manage') ? 'pharmacy' : 'appearance'));
  const [form, setForm] = useState<Settings>(settings);
  const [pinForm, setPinForm] = useState({ current: '', next: '', confirm: '' });
  const [managerPin, setManagerPin] = useState('');
  const [restorePath, setRestorePath] = useState<string | null>(null);
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const { busy, run } = useAction();
  const backups = useLoad<BackupInfo[]>(() => (canBackup ? api.rpc('backup.list') : Promise.resolve([])), [canBackup]);
  const lanInfo = useLoad<LanMobileInfo>(() => api.rpc('lan.info'), []);
  const syncRes = useLoad<SyncStatus | null>(() => (canSync ? api.rpc('sync.status') : Promise.resolve(null)), [canSync]);
  const sync = canSync ? syncRes.data : null;
  const auditRes = useLoad<AuditRow[]>(() => (canManage ? api.rpc('audit.list', { limit: 100 }) : Promise.resolve([])), [canManage]);
  const [auditQuery, setAuditQuery] = useState('');
  const [auditAction, setAuditAction] = useState('all');
  const auditRows = auditRes.data ?? [];
  const auditActions = [...new Set(auditRows.map((a) => a.action))].sort();
  const shownAudit = auditRows.filter((a) => {
    if (auditAction !== 'all' && a.action !== auditAction) return false;
    const q = auditQuery.trim().toLowerCase();
    return !q || a.user_name.toLowerCase().includes(q) || a.action.toLowerCase().includes(q) || a.detail.toLowerCase().includes(q);
  });

  useEffect(() => { setForm(settings); }, [settings]);
  useEffect(() => { api.rpc('app.bootstrap').then(setBoot).catch(() => {}); }, []);

  const saveSettings = async (patch: Partial<Settings>, ok = 'Settings saved.') => {
    const updated = await run(() => api.rpc('settings.save', patch as Record<string, unknown>), ok);
    if (updated) { setForm(updated); await refreshSettings(); }
  };

  const createBackup = async () => {
    const info = await run(() => api.rpc('backup.create'));
    if (info) { toast(`Backup saved: ${info.name}`, 'ok'); void backups.reload(); }
  };

  const exportBackup = async () => {
    const info = await run(() => api.rpc('backup.export'));
    if (info) { toast(`Backup exported to ${info.path}`, 'ok'); void backups.reload(); }
  };

  const exportTransfer = async () => {
    const res = await run(() => api.rpc('transfer.export'));
    if (res) toast(`Data file saved: ${res.path} (${res.rows} rows)`, 'ok');
  };

  const importTransfer = async () => {
    const res = await run(() => api.rpc('transfer.importPick'));
    if (res && !res.cancelled) {
      toast(res.message, 'ok');
      void auditRes.reload();
    }
  };

  const syncNow = async () => {
    const res = await run(() => api.rpc('sync.now'));
    if (res) {
      if (res.state === 'ok') toast('Sync finished.', 'ok');
      else toast(res.last_error || `Sync state: ${res.state}`, res.state === 'offline' ? 'info' : 'error');
      void syncRes.reload();
    }
  };

  const pickRestore = async () => {
    const res = await run(() => api.rpc('backup.restorePick'));
    if (res?.restored) { toast(res.message, 'ok'); void backups.reload(); void auditRes.reload(); }
    else if (res && !res.restored && res.message !== 'No file chosen.') toast(res.message, 'error');
  };

  const changePin = async () => {
    if (!/^\d{4,6}$/.test(pinForm.next)) return toast('New PIN must be 4 to 6 digits.', 'error');
    if (pinForm.next !== pinForm.confirm) return toast('The new PINs do not match.', 'error');
    const res = await run(() => api.rpc('auth.changePin', { currentPin: pinForm.current, newPin: pinForm.next }), 'Your PIN was changed.');
    if (res) setPinForm({ current: '', next: '', confirm: '' });
  };

  return (
    <div className="stack">
      <PageHeader
        title="Settings"
        subtitle={canManage ? 'Pharmacy profile, bank details, VAT, discount limits, backups and security.' : 'Theme, security and your PIN.'}
      />

      <div className="row wrap">
        <Segmented<Tab>
          value={tab}
          onChange={setTab}
          options={[
            ...(canManage ? [{ value: 'pharmacy' as Tab, label: 'Pharmacy' }, { value: 'bank' as Tab, label: 'Bank Details' }] : []),
            { value: 'appearance' as Tab, label: 'Appearance' },
            ...(canManage ? [{ value: 'tax' as Tab, label: 'Tax & Discounts' }] : []),
            ...(canBackup ? [{ value: 'backup' as Tab, label: 'Backup & Database' }] : []),
            { value: 'security' as Tab, label: canManage ? 'Security & Audit' : 'Security' },
          ]}
        />
      </div>

      {tab === 'pharmacy' && canManage && (
        <Card>
          <div className="card-head">
            <div><div className="card-title"><Store size={17} /> Pharmacy profile</div><div className="card-sub">Shown on receipts and printed reports. Logo: apps/desktop/src/renderer/assets/logo.png</div></div>
          </div>
          <div className="form-stack">
            <div className="form-row">
              <Field label="Pharmacy name"><Input value={form.pharmacy_name} onChange={(e) => setForm({ ...form, pharmacy_name: e.target.value })} /></Field>
              <Field label="Phone"><Input value={form.pharmacy_phone} onChange={(e) => setForm({ ...form, pharmacy_phone: e.target.value })} /></Field>
            </div>
            <Field label="Address"><Input value={form.pharmacy_address} onChange={(e) => setForm({ ...form, pharmacy_address: e.target.value })} /></Field>
            <div className="form-row">
              <Field label="Currency symbol"><Input value={form.currency_symbol} onChange={(e) => setForm({ ...form, currency_symbol: e.target.value })} /></Field>
              <Field label="Dispensing sections" hint="Comma separated. Used for section labels on dispensing tickets."><Input value={form.dispensing_stations} onChange={(e) => setForm({ ...form, dispensing_stations: e.target.value })} /></Field>
            </div>
            <Field label="Receipt footer message"><Textarea value={form.receipt_footer} onChange={(e) => setForm({ ...form, receipt_footer: e.target.value })} /></Field>
            <div className="form-row">
              <Field label="Automatic backup reminder (hours)" hint="Shown on the Backup tab when older than this."><Input type="number" min={1} value={form.auto_backup_hours} onChange={(e) => setForm({ ...form, auto_backup_hours: Number(e.target.value) || 24 })} /></Field>
            </div>
            <div className="row"><span className="spacer" /><Button variant="edit" loading={busy} onClick={() => void saveSettings({
              pharmacy_name: form.pharmacy_name, pharmacy_phone: form.pharmacy_phone, pharmacy_address: form.pharmacy_address,
              currency_symbol: form.currency_symbol, dispensing_stations: form.dispensing_stations, receipt_footer: form.receipt_footer, auto_backup_hours: form.auto_backup_hours,
            })}><Save size={15} /> Save profile</Button></div>
          </div>
        </Card>
      )}

      {tab === 'bank' && canManage && (
        <Card>
          <div className="card-head">
            <div><div className="card-title"><Landmark size={17} /> Pharmacy bank details</div><div className="card-sub">Shown to staff as the payment option when a patient pays by bank transfer.</div></div>
          </div>
          <div className="form-stack">
            <div className="form-row">
              <Field label="Bank name"><Input value={form.shop_bank_name} onChange={(e) => setForm({ ...form, shop_bank_name: e.target.value })} placeholder="e.g. Zenith Bank" /></Field>
              <Field label="Account name"><Input value={form.shop_bank_account_name} onChange={(e) => setForm({ ...form, shop_bank_account_name: e.target.value })} placeholder="e.g. VitaRx Pharmacy" /></Field>
            </div>
            <Field label="Account number"><Input value={form.shop_bank_account_number} onChange={(e) => setForm({ ...form, shop_bank_account_number: e.target.value })} placeholder="e.g. 0123456789" /></Field>
            <div className="row"><span className="spacer" /><Button variant="edit" loading={busy} onClick={() => void saveSettings({
              shop_bank_name: form.shop_bank_name, shop_bank_account_name: form.shop_bank_account_name, shop_bank_account_number: form.shop_bank_account_number,
            })}><Save size={15} /> Save bank details</Button></div>
          </div>
        </Card>
      )}

      {tab === 'appearance' && (
        <Card>
          <div className="card-head">
            <div><div className="card-title"><Sun size={17} /> Theme</div><div className="card-sub">Choose light mode, dark mode, or auto mode to follow your system setting. This choice is saved for all staff on this computer.</div></div>
          </div>
          <div className="grid-3">
            {THEME_OPTIONS.map(({ value, label, hint, Icon }) => {
              const active = (form.theme ?? 'light') === value;
              return (
                <button
                  key={value}
                  type="button"
                  className={`profile-btn ${active ? 'on' : ''}`}
                  style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 8, padding: '16px 16px' }}
                  onClick={() => void saveSettings({ theme: value }, `${label} mode saved.`)}
                >
                  <div className="avatar" style={{ width: 40, height: 40 }}><Icon size={19} /></div>
                  <div>
                    <div className="bold">{label}{active ? ' · selected' : ''}</div>
                    <div className="muted small">{hint}</div>
                  </div>
                </button>
              );
            })}
          </div>
          <div className="muted small" style={{ marginTop: 12 }}>Auto mode changes with the system theme while the app is open.</div>
        </Card>
      )}

      {tab === 'tax' && canManage && (
        <Card>
          <div className="card-head"><div><div className="card-title"><Percent size={17} /> Tax, VAT & Discounts</div><div className="card-sub">Applied to every sale in the Point of Sale</div></div></div>
          <div className="form-stack">
            <div className="form-row">
              <Field label="VAT rate (%)"><Input type="number" min={0} max={50} step={0.5} value={form.vat_rate} onChange={(e) => setForm({ ...form, vat_rate: Number(e.target.value) })} /></Field>
              <Field label="Cashier discount limit (₦)" hint="Above this limit, a manager PIN is needed. Cashiers have no discount right by default."><Input type="number" min={0} value={form.discount_limit_cashier} onChange={(e) => setForm({ ...form, discount_limit_cashier: Number(e.target.value) || 0 })} /></Field>
            </div>
            <div className="row"><Toggle checked={form.prices_include_vat} onChange={(v) => setForm({ ...form, prices_include_vat: v })} /><div><div className="small bold">Medicine prices already include VAT</div><div className="muted small">VAT is extracted from the price instead of added on top.</div></div></div>
            <div className="row"><span className="spacer" /><Button variant="edit" loading={busy} onClick={() => void saveSettings({ vat_rate: form.vat_rate, prices_include_vat: form.prices_include_vat, discount_limit_cashier: form.discount_limit_cashier })}><Save size={15} /> Save tax and discount rules</Button></div>
          </div>
        </Card>
      )}

      {tab === 'backup' && canBackup && (
        <div className="stack">
          <Card>
            <div className="card-head">
              <div><div className="card-title"><Upload size={17} /> Offline data transfer file</div><div className="card-sub">No internet or Wi-Fi? Carry the data in a file. Export on this device, then import the file on another device.</div></div>
              <div className="row">
                <Button variant="success" loading={busy} onClick={() => void exportTransfer()}><Download size={15} /> Export data file</Button>
                <Button variant="edit" loading={busy} onClick={() => void importTransfer()}><Upload size={15} /> Import data file</Button>
              </div>
            </div>
            <div className="muted small">
              The file is a .json file with the pharmacy business data: staff, menu, patients, sales, prescriptions, stock and stock movements, dispensing tickets, chat, shifts and clock records. Import merges with the data already on this computer; it does not wipe it. Imported changes are queued to sync onward when the computer connects again. Keep the file private.
            </div>
          </Card>
          <Card>
            <div className="card-head">
              <div><div className="card-title"><DatabaseBackup size={17} /> Local database & backups</div><div className="card-sub">Database file: <span className="mono">{boot?.app.userData ?? '…'}</span></div></div>
              <div className="row">
                <Button variant="success" loading={busy} onClick={() => void createBackup()}><DatabaseBackup size={15} /> Create backup</Button>
                <Button onClick={() => void exportBackup()}><Download size={15} /> Export to file / flash drive…</Button>
                <Button variant="ghost" onClick={() => void pickRestore()}><Upload size={15} /> Restore from file…</Button>
              </div>
            </div>
            {backups.data && backups.data.length > 0 && (() => {
              const latest = new Date(backups.data[0].mtime).getTime();
              const hours = (Date.now() - latest) / 3600_000;
              return hours > settings.auto_backup_hours ? <div className="banner warn">Last backup was {timeAgo(backups.data[0].mtime)}. Create a fresh backup or export one to a flash drive.</div> : null;
            })()}
            {backups.data && backups.data.length > 0 ? (
              <div className="table-wrap" style={{ marginTop: 10 }}>
                <table className="data-table">
                  <thead><tr><th>Backup file</th><th>Created</th><th className="num">Size</th><th></th></tr></thead>
                  <tbody>
                    {backups.data.map((b) => (
                      <tr key={b.path}>
                        <td className="mono small">{b.name}</td>
                        <td>{fmtDateTime(b.mtime)}</td>
                        <td className="num">{(b.size / 1024).toFixed(0)} KB</td>
                        <td><div className="row-actions"><Button size="sm" variant="ghost" onClick={() => setRestorePath(b.path)}><RotateCcw size={13} /> Restore</Button></div></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <EmptyState title="No backups yet" hint="Create a backup now, then export a copy to a flash drive regularly." />}
          </Card>
          <div className="banner info">Restoring replaces the current database. The app makes a safety backup of the current data first. Keep a recent export outside this computer.</div>
          {/* keep linter quiet about unused Select import in some builds */}
          <span style={{ display: 'none' }}><Select><option /></Select></span>
        </div>
      )}

      {tab === 'security' && (
        <div className="grid-2">
          <Card>
            <div className="card-head"><div><div className="card-title"><KeyRound size={17} /> Change my PIN</div><div className="card-sub">Signed in as {session.name}</div></div></div>
            <div className="form-stack">
              <Field label="Current PIN"><PasswordInput inputMode="numeric" maxLength={6} value={pinForm.current} onChange={(e) => setPinForm({ ...pinForm, current: e.target.value.replace(/\D/g, '') })} /></Field>
              <div className="form-row">
                <Field label="New PIN (4 to 6 digits)"><PasswordInput inputMode="numeric" maxLength={6} value={pinForm.next} onChange={(e) => setPinForm({ ...pinForm, next: e.target.value.replace(/\D/g, '') })} /></Field>
                <Field label="Confirm new PIN"><PasswordInput inputMode="numeric" maxLength={6} value={pinForm.confirm} onChange={(e) => setPinForm({ ...pinForm, confirm: e.target.value.replace(/\D/g, '') })} /></Field>
              </div>
              <div className="row"><span className="spacer" /><Button variant="edit" loading={busy} onClick={() => void changePin()}><Save size={15} /> Change PIN</Button></div>
            </div>
          </Card>
          {canManage && <Card>
            <div className="card-head"><div><div className="card-title"><KeyRound size={17} /> Manager PIN for void and refund</div><div className="card-sub">Used to void or refund a sale. Leave empty to allow any admin or manager staff PIN.</div></div></div>
            <div className="form-stack">
              <Field label="New manager PIN (4 to 6 digits)"><PasswordInput inputMode="numeric" maxLength={6} value={managerPin} onChange={(e) => setManagerPin(e.target.value.replace(/\D/g, ''))} placeholder="••••" /></Field>
              <div className="row"><span className="spacer" /><Button variant="edit" loading={busy} onClick={async () => {
                if (managerPin && !/^\d{4,6}$/.test(managerPin)) return toast('Manager PIN must be 4 to 6 digits.', 'error');
                const res = await run(() => api.rpc('settings.save', { manager_pin: managerPin }), managerPin ? 'Manager PIN saved.' : 'Manager PIN cleared.');
                if (res) { setManagerPin(''); toast('Manager PIN updated.', 'ok'); }
              }}><Save size={15} /> Save manager PIN</Button></div>
            </div>
          </Card>}
          {canManage && <Card>
            <div className="card-head"><div><div className="card-title"><History size={17} /> Audit trail</div><div className="card-sub">Sensitive actions: voids, refunds, staff, license, backups, settings</div></div><Button size="sm" variant="ghost" onClick={() => void auditRes.reload()}>Refresh</Button></div>
            <div className="row wrap" style={{ gap: 8, marginBottom: 10 }}>
              <SearchInput value={auditQuery} onChange={setAuditQuery} placeholder="Search audit by staff, action or detail…" />
              <Select value={auditAction} onChange={(e) => setAuditAction(e.target.value)} style={{ width: 190 }} aria-label="Filter audit by action">
                <option value="all">All actions</option>
                {auditActions.map((a) => <option key={a} value={a}>{a}</option>)}
              </Select>
            </div>
            {auditRows.length === 0 ? <EmptyState title="No audit records yet" /> : shownAudit.length === 0 ? <EmptyState title="No audit records match" hint="Change the search or filter." /> : (
              <div className="table-wrap" style={{ maxHeight: 320, overflowY: 'auto' }}>
                <table className="data-table">
                  <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Detail</th></tr></thead>
                  <tbody>
                    {shownAudit.map((a) => (
                      <tr key={a.id}>
                        <td className="muted small">{fmtDateTime(a.created_at)}</td>
                        <td>{a.user_name}</td>
                        <td><Pill>{a.action}</Pill></td>
                        <td className="muted small">{a.detail || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>}
        </div>
      )}

      {canSync && (
        <Card>
          <div className="card-head">
            <div><div className="card-title"><Cloud size={17} /> Online sync</div><div className="card-sub">Send your changes to the cloud and get changes from other devices.</div></div>
            <Button variant="ghost" loading={busy} onClick={() => void syncNow()}><Cloud size={15} /> Sync now</Button>
          </div>
          {sync && (
            <div className="row wrap" style={{ gap: 8 }}>
              <span className="muted small">State</span>
              <Pill tone={sync.state === 'ok' ? 'ok' : sync.state === 'error' ? 'danger' : sync.state === 'disabled' ? '' : 'warn'}>{sync.state}</Pill>
              {sync.last_error && sync.state !== 'ok' && <span className="muted small">{sync.last_error}</span>}
            </div>
          )}
        </Card>
      )}

      <Card>
        <div className="card-head">
          <div><div className="card-title"><Wifi size={17} /> Staff phones over Wi-Fi</div><div className="card-sub">Enter one of these addresses in the VitaRx Staff app on the phone. The phone must be on the same Wi-Fi network. Staff open the phone app, go to Settings → Pharmacy Wi-Fi, and use “Connect to this address”. Staff profiles, shifts, clock in / out, dispensing tickets and stock sync both ways and are saved on the phone.</div></div>
          <Button size="sm" variant="ghost" onClick={() => void lanInfo.reload()}>Refresh</Button>
        </div>
        {lanInfo.data && lanInfo.data.port > 0 && lanInfo.data.addresses.length > 0 ? (
          <div className="row wrap" style={{ gap: 8 }}>
            {lanInfo.data.addresses.map((a) => <Pill key={a}>{`${a}:${lanInfo.data!.port}`}</Pill>)}
          </div>
        ) : (
          <div className="muted small">Wi-Fi sharing is not ready yet. Check that this computer is connected to the Wi-Fi network.</div>
        )}
      </Card>

      <BrandCredit style={{ alignSelf: 'center' }} />
      <div className="muted small">VitaRx Pharmacy OS v{boot?.app.version ?? '0.1.0'} · {boot?.app.platform ?? ''} · data stays on this computer</div>

      <ConfirmDialog
        open={Boolean(restorePath)}
        title="Restore database"
        message="Restore this backup? The current data will be replaced (a safety backup is made first)."
        confirmLabel="Restore" danger busy={busy}
        onClose={() => setRestorePath(null)}
        onConfirm={async () => {
          const res = await run(() => api.rpc('backup.restorePath', { path: restorePath! }));
          setRestorePath(null);
          if (res?.restored) { toast(res.message, 'ok'); void backups.reload(); void auditRes.reload(); }
          else if (res) toast(res.message, 'error');
        }}
      />
    </div>
  );
}
