import { useEffect, useState } from 'react';
import { Cloud, KeyRound, Monitor, Pencil, Plus, RefreshCw, ShieldCheck, UserX, WifiOff } from 'lucide-react';
import { can, type Role, type SyncStatus } from '@vitarx/core';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { fmtDateTime, timeAgo } from '../lib/format';
import { Button, Card, ConfirmDialog, EmptyState, Field, Input, Modal, PageHeader, PasswordInput, Pill, SearchInput, Select, Toggle, useAction, useLoad, useToast } from '../components/ui';
import type { StaffRow } from '../../shared/types';

const ROLE_OPTIONS: Array<{ value: Role; label: string; hint: string }> = [
  { value: 'admin', label: 'Administrator', hint: 'Full access (same rights as a manager)' },
  { value: 'manager', label: 'Manager', hint: 'Full access (same rights as the administrator)' },
  { value: 'cashier', label: 'Cashier', hint: 'POS, patients, shift' },
  { value: 'storekeeper', label: 'Storekeeper', hint: 'Prescriptions, orders, ready alerts' },
  { value: 'pharmacist', label: 'Pharmacist', hint: 'Dispensing tickets only' },
];

export default function Staff() {
  const { session } = useApp();
  const toast = useToast();
  const staffRes = useLoad(() => api.rpc('staff.list'), []);
  const syncRes = useLoad<SyncStatus>(() => api.rpc('sync.status'), []);
  const [edit, setEdit] = useState<{ id?: string; name: string; username: string; role: Role; phone: string; pin: string; active: boolean } | null>(null);
  const [pinFor, setPinFor] = useState<StaffRow | null>(null);
  const [newPin, setNewPin] = useState('');
  const [removeTarget, setRemoveTarget] = useState<StaffRow | null>(null);
  const { busy, run } = useAction();
  const canManage = can(session.role, 'staff.manage');
  const canSync = can(session.role, 'sync.manage');
  const sync = syncRes.data;
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [deviceQuery, setDeviceQuery] = useState('');
  const allStaff = staffRes.data?.staff ?? [];
  const allDevices = staffRes.data?.devices ?? [];
  const staff = allStaff.filter((u) => {
    if (roleFilter !== 'all' && u.role !== roleFilter) return false;
    if (statusFilter === 'active' && !u.active) return false;
    if (statusFilter === 'disabled' && u.active) return false;
    const q = query.trim().toLowerCase();
    return !q || u.name.toLowerCase().includes(q) || u.username.toLowerCase().includes(q) || u.phone.includes(q);
  });
  const devices = allDevices.filter((d) => {
    const q = deviceQuery.trim().toLowerCase();
    return !q || d.name.toLowerCase().includes(q) || d.kind.toLowerCase().includes(q) || d.platform.toLowerCase().includes(q);
  });

  useEffect(() => {
    const t = setInterval(() => { void staffRes.reload(); void syncRes.reload(); }, 30_000);
    return () => clearInterval(t);
  }, [staffRes, syncRes]);

  const save = async () => {
    if (!edit) return;
    if (!edit.name.trim()) return toast('Enter the staff name.', 'error');
    if (!/^[a-z0-9._-]{3,}$/.test(edit.username.trim().toLowerCase())) return toast('Username needs 3+ letters, numbers or . _ -', 'error');
    if (!edit.id && !/^\d{4,6}$/.test(edit.pin)) return toast('Set a 4 to 6 digit PIN.', 'error');
    if (edit.pin && !/^\d{4,6}$/.test(edit.pin)) return toast('PIN must be 4 to 6 digits.', 'error');
    const res = await run(() => api.rpc('staff.save', {
      id: edit.id, name: edit.name.trim(), username: edit.username.trim().toLowerCase(), role: edit.role, phone: edit.phone.trim(),
      pin: edit.pin || undefined, active: edit.active,
    }), edit.id ? 'Staff member updated.' : 'Staff member created.');
    if (res) { setEdit(null); void staffRes.reload(); }
  };

  const savePin = async () => {
    if (!pinFor) return;
    if (!/^\d{4,6}$/.test(newPin)) return toast('PIN must be 4 to 6 digits.', 'error');
    const res = await run(() => api.rpc('staff.setPin', { id: pinFor.id, pin: newPin }), `PIN reset for ${pinFor.name}.`);
    if (res) { setPinFor(null); setNewPin(''); void staffRes.reload(); }
  };

  const syncNow = async () => {
    const res = await run(() => api.rpc('sync.now'));
    if (res) {
      if (res.state === 'ok') toast('Sync finished.', 'ok');
      else toast(res.last_error || `Sync state: ${res.state}`, res.state === 'offline' ? 'info' : 'error');
      void syncRes.reload();
    }
  };

  const deviceTone = (lastSync: string | null): '' | 'ok' | 'warn' | 'danger' => {
    if (!lastSync) return 'danger';
    const age = Date.now() - new Date(lastSync).getTime();
    if (age < 15 * 60_000) return 'ok';
    if (age < 24 * 3600_000) return 'warn';
    return 'danger';
  };

  const onlineDevices = devices.filter((d) => d.last_sync_at && Date.now() - new Date(d.last_sync_at).getTime() < 15 * 60_000).length;

  return (
    <div className="stack">
      <PageHeader
        title="Staff & Devices"
        subtitle="Only the administrator creates staff and assigns roles. Track which devices are synced."
        actions={canManage ? <Button variant="success" onClick={() => setEdit({ name: '', username: '', role: 'cashier', phone: '', pin: '', active: true })}><Plus size={15} /> Create staff</Button> : undefined}
      />
      {!canManage && <div className="banner info"><ShieldCheck size={15} /> You can view staff and devices. Only the administrator can create or change staff.</div>}

      <Card>
        <div className="card-head">
          <div>
            <div className="card-title"><ShieldCheck size={17} /> Staff accounts</div>
            <div className="card-sub">{staff.length} account{staff.length === 1 ? '' : 's'} · roles control what each person can open</div>
          </div>
        </div>
        <div className="row wrap" style={{ gap: 8, marginBottom: 10 }}>
          <SearchInput value={query} onChange={setQuery} placeholder="Search staff by name, username or phone…" />
          <Select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} style={{ width: 170 }} aria-label="Filter staff by role">
            <option value="all">All roles</option>
            {ROLE_OPTIONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </Select>
          <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} style={{ width: 150 }} aria-label="Filter staff by status">
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="disabled">Disabled</option>
          </Select>
          <span className="pill info">{staff.length} of {allStaff.length}</span>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Name</th><th>Role</th><th>Username</th><th>Phone</th><th>Status</th><th>Last login</th><th></th></tr></thead>
            <tbody>
              {staff.map((u) => (
                <tr key={u.id}>
                  <td><div className="strong">{u.name}{u.id === session.id && <span className="muted small"> (you)</span>}</div></td>
                  <td><Pill tone={u.role === 'admin' ? 'info' : ''}>{ROLE_OPTIONS.find((r) => r.value === u.role)?.label ?? u.role}</Pill></td>
                  <td className="mono">{u.username}</td>
                  <td className="muted">{u.phone || '—'}</td>
                  <td>{u.active ? <Pill tone="ok">Active</Pill> : <Pill tone="danger">Disabled</Pill>}</td>
                  <td className="muted small">{u.last_login_at ? timeAgo(u.last_login_at) : 'never'}</td>
                  <td>
                    {canManage && (
                      <div className="row-actions">
                        <Button size="sm" variant="edit" title="Edit" onClick={() => setEdit({ id: u.id, name: u.name, username: u.username, role: u.role, phone: u.phone, pin: '', active: u.active === 1 })}><Pencil size={14} /></Button>
                        <Button size="sm" variant="edit" title="Reset PIN" onClick={() => { setPinFor(u); setNewPin(''); }}><KeyRound size={14} /></Button>
                        <Button size="sm" variant="danger" title="Deactivate" disabled={u.id === session.id} onClick={() => setRemoveTarget(u)}><UserX size={14} /></Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <div className="card-head">
          <div>
            <div className="card-title"><Monitor size={17} /> Devices & sync status</div>
            <div className="card-sub">
              {devices.length} device{devices.length === 1 ? '' : 's'} linked{canSync ? ` · ${onlineDevices} synced in the last 15 minutes` : ''}
              {canSync ? (sync?.enabled ? (sync.online ? ' · cloud online' : ' · no internet (working offline)') : ' · cloud sync is off') : ''}
            </div>
          </div>
          <div className="row">
            <Button size="sm" variant="ghost" onClick={() => { void syncRes.reload(); void staffRes.reload(); }}><RefreshCw size={14} /> Refresh</Button>
            {canSync && <Button size="sm" onClick={() => void syncNow()} loading={busy}><Cloud size={14} /> Sync now</Button>}
          </div>
        </div>
        {canSync && sync?.last_error && sync.enabled && <div className="banner warn" style={{ marginBottom: 10 }}>Sync note: {sync.last_error}</div>}
        <div className="row wrap" style={{ gap: 8, marginBottom: 10 }}>
          <SearchInput value={deviceQuery} onChange={setDeviceQuery} placeholder="Search devices by name, kind or platform…" />
          <span className="pill info">{devices.length} of {allDevices.length}</span>
        </div>
        {devices.length === 0 ? <EmptyState title="No devices found" hint="Change the search or clear the filters." /> : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Device</th><th>Kind</th><th>Platform</th><th>Last sync</th><th>Last seen</th><th>Status</th></tr></thead>
              <tbody>
                {devices.map((d) => (
                  <tr key={d.id}>
                    <td>
                      <div className="strong">{d.name}{d.id === sync?.device_id && <span className="muted small"> (this device)</span>}</div>
                      <div className="muted small mono">{d.id.slice(0, 8)}</div>
                    </td>
                    <td><Pill>{ROLE_OPTIONS.find((r) => r.value === d.kind)?.label ?? d.kind}</Pill></td>
                    <td className="muted">{d.platform}</td>
                    <td>{d.last_sync_at ? <span title={fmtDateTime(d.last_sync_at)}>{timeAgo(d.last_sync_at)}</span> : 'never'}</td>
                    <td className="muted small">{fmtDateTime(d.last_seen_at)}</td>
                    <td>
                      {!canSync
                        ? <Pill>Registered</Pill>
                        : !sync?.enabled
                          ? <Pill><WifiOff size={11} /> Local only</Pill>
                          : <Pill tone={deviceTone(d.last_sync_at)}>{deviceTone(d.last_sync_at) === 'ok' ? 'Synced' : deviceTone(d.last_sync_at) === 'warn' ? 'Stale' : 'Not synced'}</Pill>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Create / edit staff */}
      <Modal
        open={Boolean(edit)}
        onClose={() => setEdit(null)}
        title={edit?.id ? 'Edit staff member' : 'Create staff member'}
        subtitle="Only the administrator can create staff and assign roles."
        footer={<><Button variant="ghost" onClick={() => setEdit(null)}>Cancel</Button><Button variant={edit?.id ? 'edit' : 'success'} loading={busy} onClick={() => void save()}>{edit?.id ? 'Save changes' : 'Create staff'}</Button></>}
      >
        {edit && (
          <div className="form-stack">
            <div className="form-row">
              <Field label="Full name"><Input autoFocus value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="e.g. Chidi Okeke" /></Field>
              <Field label="Username"><Input value={edit.username} onChange={(e) => setEdit({ ...edit, username: e.target.value })} placeholder="chidi" /></Field>
            </div>
            <div className="form-row">
              <Field label="Role" hint={ROLE_OPTIONS.find((r) => r.value === edit.role)?.hint}>
                <Select value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value as Role })}>
                  {ROLE_OPTIONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                </Select>
              </Field>
              <Field label="Phone (optional)"><Input value={edit.phone} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} /></Field>
            </div>
            <Field label={edit.id ? 'New PIN (leave blank to keep current)' : 'PIN (4 to 6 digits)'}>
              <PasswordInput inputMode="numeric" maxLength={6} value={edit.pin} onChange={(e) => setEdit({ ...edit, pin: e.target.value.replace(/\D/g, '') })} placeholder="••••" />
            </Field>
            <div className="row"><Toggle checked={edit.active} onChange={(v) => setEdit({ ...edit, active: v })} /><span className="small bold">Account active (can sign in)</span></div>
          </div>
        )}
      </Modal>

      {/* Reset PIN */}
      <Modal
        open={Boolean(pinFor)}
        onClose={() => setPinFor(null)}
        title={`Reset PIN · ${pinFor?.name ?? ''}`}
        footer={<><Button variant="ghost" onClick={() => setPinFor(null)}>Cancel</Button><Button variant="edit" loading={busy} onClick={() => void savePin()}>Set new PIN</Button></>}
      >
        <Field label="New PIN (4 to 6 digits)">
          <PasswordInput inputMode="numeric" maxLength={6} autoFocus value={newPin} onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))} placeholder="••••" />
        </Field>
      </Modal>

      <ConfirmDialog
        open={Boolean(removeTarget)}
        title="Deactivate staff member"
        message={removeTarget ? `Deactivate ${removeTarget.name}? They will no longer be able to sign in. Past sales stay linked to them.` : ''}
        confirmLabel="Deactivate" danger busy={busy}
        onClose={() => setRemoveTarget(null)}
        onConfirm={async () => {
          const res = await run(() => api.rpc('staff.delete', { id: removeTarget!.id }), 'Staff member deactivated.');
          if (res !== undefined) { setRemoveTarget(null); void staffRes.reload(); }
        }}
      />
    </div>
  );
}
