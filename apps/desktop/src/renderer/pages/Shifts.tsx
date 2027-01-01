import { useEffect, useMemo, useState } from 'react';
import { CalendarClock, Clock, Pencil, Plus, Trash2, UserCheck, Wifi, WifiOff, XCircle } from 'lucide-react';
import { can, defaultShiftPresets } from '@vitarx/core';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { dateKey, fmtMinutes, fmtTime, todayKey, workedMinutes } from '../lib/format';
import { Button, Card, ConfirmDialog, EmptyState, Field, Input, Modal, PageHeader, Pill, SearchInput, Segmented, Select, useAction, useLoad, useToast } from '../components/ui';
import type { ClockRecordWithMeta, ShiftBoard, ShiftPreset, StaffRow, StaffShiftWithMeta } from '../../shared/types';

const POSITIONS = ['Front counter / Cashier', 'Dispensary / Pharmacist', 'Retail Shelf', 'Store Room', 'Cold Room', 'Controlled Drugs', 'Cleaning', 'General'];

const ROLE_LABEL: Record<string, string> = {
  admin: 'Administrator', manager: 'Manager', cashier: 'Cashier', storekeeper: 'Storekeeper', pharmacist: 'Pharmacist',
};

const WEEKDAYS: Array<{ value: number; label: string }> = [
  { value: 1, label: 'Mon' }, { value: 2, label: 'Tue' }, { value: 3, label: 'Wed' }, { value: 4, label: 'Thu' },
  { value: 5, label: 'Fri' }, { value: 6, label: 'Sat' }, { value: 0, label: 'Sun' },
];

type ShiftViewStatus = 'scheduled' | 'waiting' | 'on_duty' | 'clocked_out' | 'missed' | 'cancelled';
type ScheduleMode = 'single' | 'multiple' | 'weekly' | 'daily';

/** Shift time chosen for one date in the Multiple dates option. */
interface DateShiftTime {
  presetId: string;
  startTime: string;
  endTime: string;
}

/** One shift time with its own set of days or dates. For example: Morning on Mon, Wed and Fri. */
interface ShiftBlock {
  /** Id of the selected shift time preset, or '' for a custom time. */
  presetId: string;
  startTime: string;
  endTime: string;
  mode: ScheduleMode;
  date: string;
  extraDates: string[];
  /** In Multiple dates: true = all dates use the block time. false = pick the time for each date. */
  sameTime: boolean;
  /** In Multiple dates with sameTime = false: the shift time for each date. */
  dateTimes: Record<string, DateShiftTime>;
  weekdays: number[];
  rangeFrom: string;
  rangeTo: string;
}

interface ShiftForm {
  id?: string;
  userId: string;
  position: string;
  note: string;
  /** For an edit there is one block. For a new shift there is one block per shift time. */
  blocks: ShiftBlock[];
}

/** All dates that one shift block will create shifts for. */
function blockDates(b: ShiftBlock): string[] {
  if (b.mode === 'single') return b.date ? [b.date] : [];
  if (b.mode === 'multiple') return [...new Set(b.extraDates)].sort();
  const from = new Date(`${b.rangeFrom}T00:00:00`);
  const to = new Date(`${b.rangeTo}T00:00:00`);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to < from) return [];
  const out: string[] = [];
  const d = new Date(from);
  for (let i = 0; i < 400 && d <= to; i++) {
    if (b.mode === 'daily' || b.weekdays.includes(d.getDay())) out.push(dateKey(d));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

/** The shift time for one date in Multiple dates. Falls back to the block time. */
function dateTimeOf(b: ShiftBlock, date: string): DateShiftTime {
  return b.dateTimes[date] ?? { presetId: b.presetId, startTime: b.startTime, endTime: b.endTime };
}

/**
 * Split one block into assignments with one time each. In Multiple dates with different times,
 * dates with the same time are grouped so each group needs one `shifts.assignMany` call.
 */
function blockAssignments(b: ShiftBlock): Array<{ dates: string[]; startTime: string; endTime: string }> {
  const dates = blockDates(b);
  if (dates.length === 0) return [];
  if (b.mode === 'multiple' && !b.sameTime) {
    const groups = new Map<string, string[]>();
    for (const d of dates) {
      const t = dateTimeOf(b, d);
      const key = `${t.startTime}|${t.endTime}`;
      const list = groups.get(key);
      if (list) list.push(d); else groups.set(key, [d]);
    }
    return [...groups.entries()].map(([key, list]) => {
      const [startTime, endTime] = key.split('|');
      return { dates: list, startTime, endTime };
    });
  }
  return [{ dates, startTime: b.startTime, endTime: b.endTime }];
}

function newBlock(presets: ShiftPreset[], index: number): ShiftBlock {
  const p = presets[index % presets.length];
  return {
    presetId: p?.id ?? '', startTime: p?.startTime ?? '09:00', endTime: p?.endTime ?? '17:00',
    mode: 'single', date: todayKey(), extraDates: [], sameTime: true, dateTimes: {}, weekdays: [1, 2, 3, 4, 5],
    rangeFrom: todayKey(), rangeTo: todayKey(6),
  };
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function shortDate(key: string): string {
  return new Date(`${key}T12:00:00`).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
}

function shiftSummary(s: StaffShiftWithMeta, records: ClockRecordWithMeta[], today: string) {
  const recs = records.filter((r) => r.shift_id === s.id).sort((a, b) => a.clock_in_at.localeCompare(b.clock_in_at));
  const open = recs.find((r) => !r.clock_out_at) ?? null;
  const lastOut = [...recs].reverse().find((r) => r.clock_out_at) ?? null;
  const minutes = recs.reduce((total, r) => total + workedMinutes(r.clock_in_at, r.clock_out_at), 0);
  let status: ShiftViewStatus;
  if (s.status === 'cancelled') status = 'cancelled';
  else if (open) status = 'on_duty';
  else if (recs.length > 0) status = 'clocked_out';
  else if (s.shift_date < today) status = 'missed';
  else if (s.shift_date === today) status = 'waiting';
  else status = 'scheduled';
  return { recs, open, firstIn: recs[0] ?? null, lastOut, minutes, status };
}

function StatusPill({ status }: { status: ShiftViewStatus }) {
  if (status === 'on_duty') return <Pill tone="ok">On duty</Pill>;
  if (status === 'clocked_out') return <Pill tone="info">Clocked out</Pill>;
  if (status === 'missed') return <Pill tone="danger">Missed</Pill>;
  if (status === 'waiting') return <Pill tone="warn">Waiting to clock in</Pill>;
  if (status === 'cancelled') return <Pill>Cancelled</Pill>;
  return <Pill>Scheduled</Pill>;
}

export default function Shifts() {
  const { session } = useApp();
  const canAssign = can(session.role, 'shifts.assign');
  const toast = useToast();
  const [from, setFrom] = useState(todayKey(-6));
  const [to, setTo] = useState(todayKey());
  const [staffFilter, setStaffFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [form, setForm] = useState<ShiftForm | null>(null);
  const [presetDraft, setPresetDraft] = useState<ShiftPreset[] | null>(null);
  const [cancelTarget, setCancelTarget] = useState<StaffShiftWithMeta | null>(null);
  const { busy, run } = useAction();
  const boardRes = useLoad<ShiftBoard>(() => api.rpc('shifts.board', { from, to }), [from, to]);
  const staffRes = useLoad(() => (canAssign ? api.rpc('staff.list') : Promise.resolve(null)), [canAssign]);
  const board = boardRes.data;
  const today = board?.today ?? todayKey();
  const presets = board?.presets ?? defaultShiftPresets();
  const staff: StaffRow[] = useMemo(() => (staffRes.data?.staff ?? []).filter((s) => s.active === 1 && s.role !== 'dev'), [staffRes.data]);

  useEffect(() => {
    const t = setInterval(() => { void boardRes.reload(); }, 30_000);
    return () => clearInterval(t);
  }, [boardRes]);

  const q = query.trim().toLowerCase();
  const shiftRows = useMemo(
    () => (board?.shifts ?? []).map((s) => ({ shift: s, ...shiftSummary(s, board?.records ?? [], today) })),
    [board, today],
  );
  const filteredShifts = shiftRows.filter(({ shift, status }) => {
    if (staffFilter !== 'all' && shift.user_id !== staffFilter) return false;
    if (statusFilter !== 'all' && status !== statusFilter) return false;
    return !q || shift.staff_name.toLowerCase().includes(q) || ROLE_LABEL[shift.staff_role]?.toLowerCase().includes(q)
      || shift.position.toLowerCase().includes(q) || shift.note.toLowerCase().includes(q)
      || shift.shift_date.includes(q) || shift.assigned_by_name.toLowerCase().includes(q);
  });
  const filteredRecords = (board?.records ?? []).filter((r) => {
    if (staffFilter !== 'all' && r.user_id !== staffFilter) return false;
    return !q || r.staff_name.toLowerCase().includes(q) || ROLE_LABEL[r.staff_role]?.toLowerCase().includes(q)
      || (r.position ?? '').toLowerCase().includes(q) || (r.clock_in_note ?? '').toLowerCase().includes(q) || (r.clock_out_note ?? '').toLowerCase().includes(q);
  });

  const scheduledToday = shiftRows.filter(({ shift, status }) => shift.shift_date === today && status !== 'cancelled').length;
  const waitingToday = shiftRows.filter(({ shift, status }) => shift.shift_date === today && status === 'waiting').length;
  const clockedOutToday = (board?.records ?? []).filter((r) => r.clock_out_at && new Date(r.clock_in_at).toDateString() === new Date().toDateString()).length;

  const preview = form ? form.blocks.flatMap((block) => blockAssignments(block)) : [];
  const previewTotal = preview.reduce((n, p) => n + p.dates.length, 0);

  const openAssign = () => {
    setForm({
      userId: staff[0]?.id ?? '', position: '', note: '',
      blocks: [newBlock(presets, 0)],
    });
  };
  const openEdit = (s: StaffShiftWithMeta) => {
    const match = presets.find((p) => p.startTime === s.start_time && p.endTime === s.end_time);
    setForm({
      id: s.id, userId: s.user_id, position: s.position, note: s.note,
      blocks: [{
        presetId: match?.id ?? '', startTime: s.start_time, endTime: s.end_time,
        mode: 'single', date: s.shift_date, extraDates: [], sameTime: true, dateTimes: {}, weekdays: [], rangeFrom: s.shift_date, rangeTo: s.shift_date,
      }],
    });
  };

  const patchBlock = (index: number, patch: Partial<ShiftBlock>) => {
    if (!form) return;
    setForm({ ...form, blocks: form.blocks.map((b, i) => (i === index ? { ...b, ...patch } : b)) });
  };
  const addBlock = () => {
    if (!form || form.blocks.length >= 8) return;
    setForm({ ...form, blocks: [...form.blocks, newBlock(presets, form.blocks.length)] });
  };
  const removeBlock = (index: number) => {
    if (!form || form.blocks.length <= 1) return;
    setForm({ ...form, blocks: form.blocks.filter((_, i) => i !== index) });
  };
  const addBlockDate = (index: number, date: string) => {
    if (!form || !date) return;
    const b = form.blocks[index];
    if (b.extraDates.includes(date)) return toast('That date is already in the list.', 'info');
    patchBlock(index, {
      extraDates: [...b.extraDates, date].sort(),
      dateTimes: { ...b.dateTimes, [date]: dateTimeOf(b, date) },
    });
  };
  const removeBlockDate = (index: number, date: string) => {
    if (!form) return;
    const b = form.blocks[index];
    const dateTimes = { ...b.dateTimes };
    delete dateTimes[date];
    patchBlock(index, { extraDates: b.extraDates.filter((d) => d !== date), dateTimes });
  };
  const patchBlockDateTime = (index: number, date: string, patch: Partial<DateShiftTime>) => {
    if (!form) return;
    const b = form.blocks[index];
    patchBlock(index, { dateTimes: { ...b.dateTimes, [date]: { ...dateTimeOf(b, date), ...patch } } });
  };
  const setBlockSameTime = (index: number, same: boolean) => {
    if (!form) return;
    const b = form.blocks[index];
    if (same) { patchBlock(index, { sameTime: true }); return; }
    const dateTimes = { ...b.dateTimes };
    for (const d of b.extraDates) {
      if (!dateTimes[d]) dateTimes[d] = dateTimeOf(b, d);
    }
    patchBlock(index, { sameTime: false, dateTimes });
  };
  const toggleBlockWeekday = (index: number, day: number) => {
    if (!form) return;
    const b = form.blocks[index];
    patchBlock(index, { weekdays: b.weekdays.includes(day) ? b.weekdays.filter((d) => d !== day) : [...b.weekdays, day] });
  };

  const editPresetRow = (index: number, patch: Partial<ShiftPreset>) => {
    setPresetDraft((list) => (list ? list.map((p, i) => (i === index ? { ...p, ...patch } : p)) : list));
  };
  const savePresets = async () => {
    if (!presetDraft) return;
    const res = await run(() => api.rpc('shifts.savePresets', { presets: presetDraft.map((p) => ({ ...p, name: p.name.trim() })) }), 'Shift times saved.');
    if (res) { setPresetDraft(null); void boardRes.reload(); }
  };

  const save = async () => {
    if (!form) return;
    if (!form.userId) return toast('Choose a staff member.', 'error');
    const position = form.position.trim();
    const note = form.note.trim();
    if (form.id) {
      const b = form.blocks[0];
      if (!TIME_RE.test(b.startTime) || !TIME_RE.test(b.endTime)) return toast('Enter a start time and an end time.', 'error');
      if (b.endTime <= b.startTime) return toast('The end time must be after the start time.', 'error');
      if (!b.date) return toast('Choose the shift date.', 'error');
      const res = await run(() => api.rpc('shifts.save', {
        id: form.id, userId: form.userId, date: b.date, startTime: b.startTime, endTime: b.endTime, position, note,
      }), 'Shift updated.');
      if (res) { setForm(null); void boardRes.reload(); }
      return;
    }
    for (let i = 0; i < form.blocks.length; i++) {
      const b = form.blocks[i];
      const label = `Shift ${i + 1}`;
      if (b.mode === 'multiple' && !b.sameTime) {
        if (b.extraDates.length === 0) return toast(`${label}: choose at least one date.`, 'error');
        for (const d of b.extraDates) {
          const t = dateTimeOf(b, d);
          if (!TIME_RE.test(t.startTime) || !TIME_RE.test(t.endTime)) return toast(`${label} (${shortDate(d)}): enter a start time and an end time.`, 'error');
          if (t.endTime <= t.startTime) return toast(`${label} (${shortDate(d)}): the end time must be after the start time.`, 'error');
        }
        continue;
      }
      if (!TIME_RE.test(b.startTime) || !TIME_RE.test(b.endTime)) return toast(`${label}: enter a start time and an end time.`, 'error');
      if (b.endTime <= b.startTime) return toast(`${label}: the end time must be after the start time.`, 'error');
      if (blockDates(b).length === 0) {
        return toast(b.mode === 'weekly' && b.weekdays.length === 0 ? `${label}: pick at least one day of the week.` : `${label}: choose at least one date.`, 'error');
      }
    }
    const blocks = form.blocks;
    const result = await run(async () => {
      let created = 0;
      const skipped: Array<{ date: string; reason: string }> = [];
      for (const b of blocks) {
        for (const a of blockAssignments(b)) {
          const res = await api.rpc('shifts.assignMany', {
            userId: form.userId, dates: a.dates, startTime: a.startTime, endTime: a.endTime, position, note,
          });
          created += res.created;
          skipped.push(...res.skipped);
        }
      }
      return { created, skipped };
    });
    if (!result) return;
    if (result.created > 0) {
      const skippedNote = result.skipped.length > 0 ? ` ${result.skipped.length} date${result.skipped.length === 1 ? '' : 's'} skipped: ${result.skipped[0].reason}` : '';
      toast(`${result.created} shift${result.created === 1 ? '' : 's'} assigned.${skippedNote}`, result.skipped.length > 0 ? 'info' : 'ok');
      setForm(null);
      void boardRes.reload();
    } else {
      toast(`No shifts were assigned. ${result.skipped[0]?.reason ?? 'Check the dates.'}`, 'error');
    }
  };

  const cancelShift = async () => {
    if (!cancelTarget) return;
    const res = await run(() => api.rpc('shifts.cancel', { id: cancelTarget.id }), 'Shift cancelled.');
    if (res !== undefined) { setCancelTarget(null); void boardRes.reload(); }
  };

  return (
    <div className="stack">
      <PageHeader
        title={canAssign ? 'Staff Shifts & Attendance' : 'My Shifts & Attendance'}
        subtitle={canAssign
          ? 'Give each staff member one or more shift times, and pick the days or dates for each time. For example: Morning on Mon, Wed, Fri and Afternoon on Tue, Thu. See who is on duty and when staff clocked in and out.'
          : 'See your assigned shifts and your clock in and clock out records. The admin or a manager assigns shifts.'}
        actions={canAssign ? <>
          <Button variant="edit" onClick={() => setPresetDraft(presets.map((p) => ({ ...p })))}><Clock size={15} /> Edit shift times</Button>
          <Button variant="success" onClick={openAssign} disabled={staff.length === 0}><Plus size={15} /> Assign shift</Button>
        </> : undefined}
      />

      {board && (
        <div className={`banner ${board.adminNetwork.online ? 'info' : 'warn'}`}>
          {board.adminNetwork.online ? <Wifi size={16} /> : <WifiOff size={16} />}
          <span className="small">
            {board.adminNetwork.online
              ? <>Admin dashboard is on this network{board.adminNetwork.deviceName ? `: ${board.adminNetwork.deviceName}` : ''}. Staff on this network can clock in and out.</>
              : <>No admin dashboard is found on this network. Staff must be on the same Wi-Fi network as the admin dashboard to clock in or out.</>}
          </span>
        </div>
      )}

      <Card>
        <div className="row wrap" style={{ gap: 12, alignItems: 'flex-end' }}>
          <Field label="From"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 160 }} /></Field>
          <Field label="To"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ width: 160 }} /></Field>
          <div className="row wrap" style={{ gap: 6, marginLeft: 'auto' }}>
            <Button size="sm" variant="ghost" onClick={() => { setFrom(todayKey()); setTo(todayKey()); }}>Today</Button>
            <Button size="sm" variant="ghost" onClick={() => { setFrom(todayKey(-6)); setTo(todayKey()); }}>7 days</Button>
            <Button size="sm" variant="ghost" onClick={() => { setFrom(todayKey(-29)); setTo(todayKey()); }}>30 days</Button>
          </div>
        </div>
      </Card>

      <div className="stat-grid">
        <div className="card stat">
          <div className="stat-icon"><CalendarClock size={18} /></div>
          <div className="stat-label">Assigned today</div>
          <div className="stat-value">{scheduledToday}</div>
          <div className="stat-hint">{waitingToday} waiting to clock in</div>
        </div>
        <div className="card stat">
          <div className="stat-icon" style={{ background: 'linear-gradient(135deg,#10b981,#047857)' }}><UserCheck size={18} /></div>
          <div className="stat-label">On duty now</div>
          <div className="stat-value">{board?.onDuty.length ?? 0}</div>
          <div className="stat-hint">clocked in and not yet clocked out</div>
        </div>
        <div className="card stat">
          <div className="stat-icon" style={{ background: 'linear-gradient(135deg,#0d9488,#065f46)' }}><Clock size={18} /></div>
          <div className="stat-label">Clocked out today</div>
          <div className="stat-value">{clockedOutToday}</div>
          <div className="stat-hint">completed clock in to clock out</div>
        </div>
      </div>

      <div className="card row wrap" style={{ gap: 8, alignItems: 'center' }}>
        <SearchInput value={query} onChange={setQuery} placeholder={canAssign ? 'Search by staff, station, note, date…' : 'Search by station, note, date…'} />
        {canAssign && (
          <Select value={staffFilter} onChange={(e) => setStaffFilter(e.target.value)} style={{ width: 190 }} aria-label="Filter by staff">
            <option value="all">All staff</option>
            {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        )}
        <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} style={{ width: 180 }} aria-label="Filter by shift status">
          <option value="all">All statuses</option>
          <option value="scheduled">Scheduled</option>
          <option value="waiting">Waiting to clock in</option>
          <option value="on_duty">On duty</option>
          <option value="clocked_out">Clocked out</option>
          <option value="missed">Missed</option>
          <option value="cancelled">Cancelled</option>
        </Select>
        <span className="pill info">{filteredShifts.length} of {shiftRows.length} shifts</span>
        {(query || staffFilter !== 'all' || statusFilter !== 'all') && (
          <Button size="sm" variant="ghost" onClick={() => { setQuery(''); setStaffFilter('all'); setStatusFilter('all'); }}>Clear filters</Button>
        )}
      </div>

      <Card>
        <div className="card-head">
          <div>
            <div className="card-title"><CalendarClock size={17} /> Assigned shifts</div>
                                        <div className="card-sub">{canAssign ? 'Shifts given to staff by the administrator or a manager' : 'Shifts given to you by the administrator or a manager'}</div>
          </div>
        </div>
        {boardRes.loading && !board ? (
          <div className="empty">Loading shifts…</div>
        ) : shiftRows.length === 0 ? (
          <EmptyState title={canAssign ? 'No shifts assigned in this period' : 'No shifts assigned to you in this period'} hint={canAssign ? 'Click Assign shift to give a staff member a work shift.' : 'Ask your admin or manager to assign your shift.'} />
        ) : filteredShifts.length === 0 ? (
          <EmptyState title="No shifts match the filters" hint="Change the date range, staff, status or search text." />
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>Staff</th><th>Date</th><th>Time</th><th>Station</th><th>Clock in</th><th>Clock out</th><th className="num">Hours</th><th>Status</th><th>Assigned by</th><th></th></tr>
              </thead>
              <tbody>
                {filteredShifts.map(({ shift: s, firstIn, lastOut, minutes, status }) => (
                  <tr key={s.id}>
                    <td>
                      <div className="strong">{s.staff_name}</div>
                      <div className="muted small">{ROLE_LABEL[s.staff_role] ?? s.staff_role}</div>
                    </td>
                    <td className="mono">{s.shift_date}</td>
                    <td className="mono">{s.start_time} – {s.end_time}</td>
                    <td>{s.position || 'General'}{s.note ? <div className="muted small">{s.note}</div> : null}</td>
                    <td className="mono">{firstIn ? fmtTime(firstIn.clock_in_at) : '—'}</td>
                    <td className="mono">{status === 'on_duty' ? '—' : lastOut ? fmtTime(lastOut.clock_out_at) : '—'}</td>
                    <td className="num">{firstIn ? fmtMinutes(minutes) : '—'}</td>
                    <td><StatusPill status={status} /></td>
                    <td className="muted small">{s.assigned_by_name || '—'}</td>
                    <td>
                      {canAssign && s.status !== 'cancelled' && (
                        <div className="row-actions">
                          <Button size="sm" variant="edit" title="Edit shift" onClick={() => openEdit(s)}><Pencil size={14} /></Button>
                          <Button size="sm" variant="danger" title="Cancel shift" disabled={status === 'on_duty'} onClick={() => setCancelTarget(s)}><XCircle size={14} /></Button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <div className="card-head">
          <div>
            <div className="card-title"><Clock size={17} /> Clock in &amp; clock out records</div>
            <div className="card-sub">{filteredRecords.length} record{filteredRecords.length === 1 ? '' : 's'} in this period · staff clock themselves in and out from their dashboard on the same network as the admin dashboard</div>
          </div>
        </div>
        {filteredRecords.length === 0 ? (
          <EmptyState title="No clock records in this period" hint="Records appear when staff clock in from their dashboard." />
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>Staff</th><th>Date</th><th>Assigned shift</th><th>Clock in</th><th>Clock out</th><th className="num">Hours</th><th>Status</th><th>Note</th></tr>
              </thead>
              <tbody>
                {filteredRecords.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <div className="strong">{r.staff_name}</div>
                      <div className="muted small">{ROLE_LABEL[r.staff_role] ?? r.staff_role}</div>
                    </td>
                    <td className="mono">{new Date(r.clock_in_at).toLocaleDateString([], { day: '2-digit', month: 'short', year: 'numeric' })}</td>
                    <td className="mono small">{r.shift_date ? `${r.start_time} – ${r.end_time}` : 'No assigned shift'}</td>
                    <td className="mono">{fmtTime(r.clock_in_at)}</td>
                    <td className="mono">{r.clock_out_at ? fmtTime(r.clock_out_at) : '—'}</td>
                    <td className="num">{fmtMinutes(workedMinutes(r.clock_in_at, r.clock_out_at))}</td>
                    <td>{r.clock_out_at ? <Pill tone="info">Clocked out</Pill> : <Pill tone="ok">On duty</Pill>}</td>
                    <td className="muted small">{[r.clock_in_note, r.clock_out_note].filter(Boolean).join(' · ') || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={Boolean(form)}
        onClose={() => setForm(null)}
        title={form?.id ? 'Edit shift' : 'Assign a shift'}
        subtitle={`Assigned by ${session.name}. ${form?.id ? 'Change the time, station or note.' : 'The shift appears on the staff dashboard at once.'}`}
        wide={!form?.id}
        footer={<><Button variant="ghost" onClick={() => setForm(null)}>Cancel</Button><Button variant={form?.id ? 'edit' : 'success'} loading={busy} onClick={() => void save()}>{form?.id ? 'Save changes' : previewTotal > 1 ? `Assign ${previewTotal} shifts` : 'Assign shift'}</Button></>}
      >
        {form && (
          <div className="form-stack">
            <div className="form-row">
              <Field label="Staff member">
                <Select value={form.userId} onChange={(e) => setForm({ ...form, userId: e.target.value })}>
                  <option value="">Choose staff…</option>
                  {staff.map((s) => <option key={s.id} value={s.id}>{s.name} · {ROLE_LABEL[s.role] ?? s.role}</option>)}
                </Select>
              </Field>
              {form.id && <Field label="Date"><Input type="date" value={form.blocks[0].date} onChange={(e) => patchBlock(0, { date: e.target.value })} /></Field>}
            </div>

            {!form.id && (
              <div className="muted small">
                Add each shift time for this staff member. For each shift time, pick the days or dates it applies to.
                For example: Morning on Mon, Wed and Fri. Afternoon on Tue and Thu. Evening on Sat.
                With Multiple dates, you can pick a shift time for each date, or use one shift time for all dates.
              </div>
            )}

            {form.blocks.map((b, i) => (
              <div key={i} className="card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                {!form.id && (
                  <div className="row between" style={{ alignItems: 'center' }}>
                    <div className="strong">Shift {i + 1}</div>
                    <Button size="sm" variant="danger" disabled={form.blocks.length <= 1} title="Remove this shift time" onClick={() => removeBlock(i)}><Trash2 size={14} /> Remove</Button>
                  </div>
                )}

                {!(b.mode === 'multiple' && !b.sameTime) && (
                  <>
                    <Field label="Shift time" hint="Pick Morning, Afternoon, Evening or another saved shift time. Or type a custom start and end time.">
                      <div className="row wrap" style={{ gap: 6 }}>
                        {presets.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            className={`btn btn-sm ${b.presetId === p.id ? 'btn-primary' : 'btn-glass'}`}
                            aria-pressed={b.presetId === p.id}
                            onClick={() => patchBlock(i, { presetId: p.id, startTime: p.startTime, endTime: p.endTime })}
                          >
                            {p.name} <span className="mono small">{p.startTime} – {p.endTime}</span>
                          </button>
                        ))}
                        <button
                          type="button"
                          className={`btn btn-sm ${b.presetId === '' ? 'btn-primary' : 'btn-glass'}`}
                          aria-pressed={b.presetId === ''}
                          onClick={() => patchBlock(i, { presetId: '' })}
                        >Custom time</button>
                      </div>
                    </Field>
                    <div className="form-row">
                      <Field label="Start time"><Input type="time" value={b.startTime} onChange={(e) => patchBlock(i, { startTime: e.target.value, presetId: '' })} /></Field>
                      <Field label="End time"><Input type="time" value={b.endTime} onChange={(e) => patchBlock(i, { endTime: e.target.value, presetId: '' })} /></Field>
                    </div>
                  </>
                )}

                {form.id ? null : (
                  <>
                    <Field label="Which days or dates is this shift?">
                      <Segmented<ScheduleMode>
                        value={b.mode}
                        onChange={(mode) => patchBlock(i, { mode })}
                        options={[
                          { value: 'weekly', label: 'Days of week' },
                          { value: 'single', label: 'One date' },
                          { value: 'multiple', label: 'Multiple dates' },
                          { value: 'daily', label: 'Every day' },
                        ]}
                      />
                    </Field>

                    {b.mode === 'single' ? (
                      <Field label="Date"><Input type="date" value={b.date} onChange={(e) => patchBlock(i, { date: e.target.value })} style={{ maxWidth: 200 }} /></Field>
                    ) : b.mode === 'multiple' ? (
                      <>
                        <Field label="Shift time for these dates" hint="Use one shift time for all dates, or pick a shift time for each date.">
                          <Segmented<'same' | 'perDay'>
                            value={b.sameTime ? 'same' : 'perDay'}
                            onChange={(v) => setBlockSameTime(i, v === 'same')}
                            options={[
                              { value: 'same', label: 'Same time for all dates' },
                              { value: 'perDay', label: 'Pick time for each date' },
                            ]}
                          />
                        </Field>
                        <Field label="Dates" hint={b.sameTime ? 'Add each date this shift time applies to. You can add many dates.' : 'Add each date, then pick the shift time for that date.'}>
                          <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
                            <Input type="date" value={b.date} onChange={(e) => patchBlock(i, { date: e.target.value })} style={{ width: 180 }} />
                            <Button size="sm" variant="success" onClick={() => addBlockDate(i, b.date)}><Plus size={14} /> Add date</Button>
                          </div>
                          {b.extraDates.length > 0 && (b.sameTime ? (
                            <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                              {b.extraDates.map((d) => (
                                <span key={d} className="pill info" style={{ gap: 6 }}>
                                  {shortDate(d)}
                                  <button type="button" className="btn btn-danger btn-icon btn-sm" title={`Remove ${d}`} aria-label={`Remove ${d}`} onClick={() => removeBlockDate(i, d)}><XCircle size={12} /></button>
                                </span>
                              ))}
                            </div>
                          ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                              {b.extraDates.map((d) => {
                                const t = dateTimeOf(b, d);
                                return (
                                  <div key={d} className="card" style={{ padding: 10, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end' }}>
                                    <span className="pill info" style={{ alignSelf: 'center' }}>{shortDate(d)}</span>
                                    <Field label="Shift time">
                                      <Select
                                        value={t.presetId}
                                        aria-label={`Shift time for ${d}`}
                                        style={{ width: 150 }}
                                        onChange={(e) => {
                                          const p = presets.find((x) => x.id === e.target.value);
                                          if (p) patchBlockDateTime(i, d, { presetId: p.id, startTime: p.startTime, endTime: p.endTime });
                                          else patchBlockDateTime(i, d, { presetId: '' });
                                        }}
                                      >
                                        {presets.map((p) => <option key={p.id} value={p.id}>{p.name} {p.startTime} – {p.endTime}</option>)}
                                        <option value="">Custom time</option>
                                      </Select>
                                    </Field>
                                    <Field label="Start">
                                      <Input type="time" value={t.startTime} onChange={(e) => patchBlockDateTime(i, d, { presetId: '', startTime: e.target.value })} style={{ width: 120 }} />
                                    </Field>
                                    <Field label="End">
                                      <Input type="time" value={t.endTime} onChange={(e) => patchBlockDateTime(i, d, { presetId: '', endTime: e.target.value })} style={{ width: 120 }} />
                                    </Field>
                                    <Button size="sm" variant="danger" title={`Remove ${d}`} aria-label={`Remove ${d}`} onClick={() => removeBlockDate(i, d)}><XCircle size={14} /></Button>
                                  </div>
                                );
                              })}
                            </div>
                          ))}
                        </Field>
                      </>
                    ) : (
                      <>
                        {b.mode === 'weekly' && (
                          <Field label="Days of the week" hint="Pick every day of the week this shift time applies to.">
                            <div className="row wrap" style={{ gap: 6 }}>
                              {WEEKDAYS.map((d) => (
                                <button
                                  key={d.value}
                                  type="button"
                                  className={`btn btn-sm ${b.weekdays.includes(d.value) ? 'btn-primary' : 'btn-glass'}`}
                                  aria-pressed={b.weekdays.includes(d.value)}
                                  onClick={() => toggleBlockWeekday(i, d.value)}
                                >{d.label}</button>
                              ))}
                            </div>
                          </Field>
                        )}
                        <div className="form-row">
                          <Field label={b.mode === 'daily' ? 'From date' : 'Repeat from'}><Input type="date" value={b.rangeFrom} onChange={(e) => patchBlock(i, { rangeFrom: e.target.value })} /></Field>
                          <Field label="Until date"><Input type="date" value={b.rangeTo} onChange={(e) => patchBlock(i, { rangeTo: e.target.value })} /></Field>
                        </div>
                      </>
                    )}
                  </>
                )}
              </div>
            ))}

            {!form.id && (
              <div>
                <Button size="sm" variant="success" disabled={form.blocks.length >= 8} onClick={addBlock}>
                  <Plus size={14} /> Add shift time for other days
                </Button>
              </div>
            )}

            {!form.id && (
              <div className="banner info">
                <CalendarClock size={16} />
                <span className="small">
                  {previewTotal === 0
                    ? 'Choose at least one date for each shift time.'
                    : `Creates ${previewTotal} shift${previewTotal === 1 ? '' : 's'}: ${preview.map((p) => `${p.startTime}–${p.endTime} on ${p.dates.length === 1 ? shortDate(p.dates[0]) : `${p.dates.length} days (${shortDate(p.dates[0])} to ${shortDate(p.dates[p.dates.length - 1])})`}`).join(' · ')}. Dates that already have a shift for this staff member are skipped.`}
                </span>
              </div>
            )}

            <Field label="Station / position (optional)" hint="For example Dispensary, Front counter, Retail Shelf or Store Room.">
              <Input list="shift-positions" value={form.position} onChange={(e) => setForm({ ...form, position: e.target.value })} placeholder="General" />
              <datalist id="shift-positions">
                {POSITIONS.map((p) => <option key={p} value={p} />)}
              </datalist>
            </Field>
            <Field label="Note (optional)" hint="For example: opening shift, weekend cover.">
              <Input value={form.note} maxLength={300} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="Add a note for the staff member" />
            </Field>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(presetDraft)}
        onClose={() => setPresetDraft(null)}
        title="Shift times"
        subtitle="Set the start and end time for each shift. Staff shifts use these times when the admin picks a shift time."
        footer={<><Button variant="ghost" onClick={() => setPresetDraft(null)}>Cancel</Button><Button variant="edit" loading={busy} onClick={() => void savePresets()}>Save shift times</Button></>}
      >
        {presetDraft && (
          <div className="form-stack">
            {presetDraft.map((p, i) => (
              <div key={p.id} className="row wrap" style={{ gap: 8, alignItems: 'flex-end' }}>
                <Field label={i === 0 ? 'Shift name' : ''}><Input value={p.name} maxLength={30} onChange={(e) => editPresetRow(i, { name: e.target.value })} placeholder="Morning" style={{ width: 150 }} /></Field>
                <Field label={i === 0 ? 'Start time' : ''}><Input type="time" value={p.startTime} onChange={(e) => editPresetRow(i, { startTime: e.target.value })} style={{ width: 130 }} /></Field>
                <Field label={i === 0 ? 'End time' : ''}><Input type="time" value={p.endTime} onChange={(e) => editPresetRow(i, { endTime: e.target.value })} style={{ width: 130 }} /></Field>
                <Button size="sm" variant="danger" title={`Remove ${p.name || 'shift time'}`} disabled={presetDraft.length <= 1} onClick={() => setPresetDraft(presetDraft.filter((_, idx) => idx !== i))}><Trash2 size={14} /></Button>
              </div>
            ))}
            <div>
              <Button size="sm" variant="success" disabled={presetDraft.length >= 8} onClick={() => setPresetDraft([...presetDraft, { id: `preset-${Date.now()}`, name: '', startTime: '09:00', endTime: '17:00' }])}><Plus size={14} /> Add shift time</Button>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        title="Cancel shift"
        message={cancelTarget ? `Cancel the shift for ${cancelTarget.staff_name} on ${cancelTarget.shift_date} (${cancelTarget.start_time} – ${cancelTarget.end_time})? The staff member will see it as cancelled. Clock records stay in the log.` : ''}
        confirmLabel="Cancel shift" danger busy={busy}
        onClose={() => setCancelTarget(null)}
        onConfirm={() => void cancelShift()}
      />
    </div>
  );
}
