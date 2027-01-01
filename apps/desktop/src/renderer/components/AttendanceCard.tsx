import { useEffect, useState } from 'react';
import { CalendarClock, Clock, LogIn, LogOut, ShieldCheck, Users, WifiOff } from 'lucide-react';
import { api } from '../lib/api';
import { fmtCountdown, fmtMinutes, fmtTime, shiftEndMs, shiftStartMs, workedMinutes } from '../lib/format';
import { Button, Card, EmptyState, Pill, useAction, useToast } from './ui';
import type { BusinessAttendance, MyAttendance, StaffShiftRow } from '../../shared/types';

function shiftDayLabel(date: string, today: string): string {
  if (date === today) return 'Today';
  const d = new Date(`${date}T12:00:00`);
  const t = new Date(`${today}T12:00:00`);
  const diff = Math.round((d.getTime() - t.getTime()) / 86_400_000);
  if (diff === 1) return 'Tomorrow';
  return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
}

function shiftRelative(s: StaffShiftRow, now: number, today: string): string {
  const start = shiftStartMs(s.shift_date, s.start_time);
  const end = shiftEndMs(s.shift_date, s.end_time);
  if (start > now) return `starts in ${fmtCountdown(start - now)}`;
  if (end > now) return s.shift_date === today ? 'in progress now' : `started ${fmtCountdown(now - start)} ago`;
  return 'ended';
}

/** Staff view: my assigned shift, clock in / clock out button, network check and full work schedule. */
export function MyAttendanceCard({ me, onChanged }: { me: MyAttendance; onChanged: () => void }) {
  const toast = useToast();
  const { busy, run } = useAction();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const onDuty = me.current;
  const hasShiftToday = me.todayShifts.length > 0;
  const canClock = me.onAdminNetwork;

  // All assigned work times from today onward, in time order.
  const schedule = [...me.todayShifts, ...me.upcoming]
    .reduce<StaffShiftRow[]>((list, s) => (list.some((x) => x.id === s.id) ? list : [...list, s]), [])
    .sort((a, b) => (a.shift_date + a.start_time).localeCompare(b.shift_date + b.start_time));
  const nextShift = schedule.find((s) => shiftStartMs(s.shift_date, s.start_time) > now) ?? null;
  const startedToday = me.todayShifts.filter((s) => shiftStartMs(s.shift_date, s.start_time) <= now && shiftEndMs(s.shift_date, s.end_time) > now);
  const missedStart = !onDuty && startedToday.length > 0 ? startedToday[0] : null;

  const clockIn = async () => {
    if (!canClock) return toast('You must be on the same Wi-Fi network as the admin dashboard to clock in.', 'error');
    const res = await run(() => api.rpc('attendance.clockIn', {}));
    if (res) {
      toast(res.shift ? 'Clocked in.' : 'Clocked in. No shift was assigned for today.', 'ok');
      onChanged();
    }
  };
  const clockOut = async () => {
    if (!canClock) return toast('You must be on the same Wi-Fi network as the admin dashboard to clock out.', 'error');
    const res = await run(() => api.rpc('attendance.clockOut', {}));
    if (res) {
      toast(`Clocked out. Time worked: ${fmtMinutes(res.minutes)}.`, 'ok');
      onChanged();
    }
  };

  return (
    <Card>
      <div className="card-head">
        <div>
          <div className="card-title"><Clock size={17} /> My shift &amp; clock</div>
          <div className="card-sub">See when you work next. Clock in when you start work. Clock out when you finish.</div>
        </div>
        {onDuty
          ? <Pill tone="ok">On duty since {fmtTime(onDuty.clock_in_at)}</Pill>
          : <Pill>Not clocked in</Pill>}
      </div>

      {!canClock && (
        <div className="banner warn" style={{ marginBottom: 12 }}>
          <WifiOff size={16} />
          <span className="small">
            <span className="bold">For security, sign in and out needs the same network.</span> You are not on the same Wi-Fi network as the admin dashboard. Connect to the pharmacy Wi-Fi to clock in or clock out.
          </span>
        </div>
      )}

      {onDuty && (
        <div className="banner info" style={{ marginBottom: 12 }}>
          <ShieldCheck size={16} />
          <span className="small">
            Clocked in at {fmtTime(onDuty.clock_in_at)}. Time so far: {fmtMinutes(workedMinutes(onDuty.clock_in_at, null))}.
          </span>
        </div>
      )}

      <div className="row wrap" style={{ gap: 10, alignItems: 'center', marginBottom: 12 }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          {nextShift ? (
            <div className="small" style={{ marginBottom: 4 }}>
              <span className="bold">Next shift:</span> {shiftDayLabel(nextShift.shift_date, me.today)} · {nextShift.start_time} – {nextShift.end_time}
              {nextShift.position ? ` · ${nextShift.position}` : ''}
              <span className="bold" style={{ color: 'var(--green-ink)' }}> · starts in {fmtCountdown(shiftStartMs(nextShift.shift_date, nextShift.start_time) - now)}</span>
            </div>
          ) : (
            <div className="small muted" style={{ marginBottom: 4 }}>No upcoming shift is assigned to you.</div>
          )}

          {hasShiftToday ? (
            me.todayShifts.map((s) => (
              <div key={s.id} className="small" style={{ marginBottom: 4 }}>
                <span className="bold">Today&apos;s shift:</span> {s.position || 'General'} · {s.start_time} – {s.end_time}
                {s.note ? <span className="muted"> · {s.note}</span> : null}
              </div>
            ))
          ) : (
            <div className="small muted">
              No shift assigned for today. {onDuty ? '' : 'Ask your manager or administrator to assign a shift.'}
            </div>
          )}

          {missedStart && (
            <div className="small" style={{ color: 'var(--amber-ink, #047857)', marginTop: 4 }}>
              <span className="bold">Your shift started {fmtCountdown(now - shiftStartMs(missedStart.shift_date, missedStart.start_time))} ago.</span>
              {canClock ? ' Clock in now.' : ' Join the pharmacy Wi-Fi, then clock in.'}
            </div>
          )}

          <div className="small muted" style={{ marginTop: 6 }}>
            {canClock
              ? <>Admin dashboard on this network{me.adminDeviceName ? `: ${me.adminDeviceName}` : ''}. You can clock in and out.</>
              : 'Clock in and out is locked until you join the same network as the admin dashboard.'}
          </div>
        </div>
        {onDuty ? (
          <Button variant="danger" onClick={() => void clockOut()} loading={busy} disabled={!canClock} title={canClock ? 'Clock out' : 'Join the pharmacy Wi-Fi to clock out'}><LogOut size={15} /> Clock out</Button>
        ) : (
          <Button variant="success" onClick={() => void clockIn()} loading={busy} disabled={!canClock} title={canClock ? 'Clock in' : 'Join the pharmacy Wi-Fi to clock in'}><LogIn size={15} /> Clock in</Button>
        )}
      </div>

      {me.todayRecords.length > 0 && (
        <div className="table-wrap" style={{ marginBottom: schedule.length > 0 ? 12 : 0 }}>
          <table className="data-table">
            <thead><tr><th>Clock in</th><th>Clock out</th><th className="num">Hours</th><th>Status</th></tr></thead>
            <tbody>
              {me.todayRecords.map((r) => (
                <tr key={r.id}>
                  <td className="mono">{fmtTime(r.clock_in_at)}</td>
                  <td className="mono">{r.clock_out_at ? fmtTime(r.clock_out_at) : '—'}</td>
                  <td className="num">{fmtMinutes(workedMinutes(r.clock_in_at, r.clock_out_at))}</td>
                  <td>{r.clock_out_at ? <Pill>Clocked out</Pill> : <Pill tone="ok">On duty</Pill>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {schedule.length > 0 && (
        <div>
          <div className="small muted bold" style={{ marginBottom: 6 }}>My work schedule ({schedule.length})</div>
          <div className="stack" style={{ gap: 6, maxHeight: 230, overflowY: 'auto' }}>
            {schedule.map((s) => {
              const rel = shiftRelative(s, now, me.today);
              const isNext = nextShift?.id === s.id;
              return (
                <div key={s.id} className="row between small" style={{ padding: '7px 12px', borderRadius: 12, background: 'var(--surface)' }}>
                  <span className="row"><CalendarClock size={14} /> <span className="bold">{shiftDayLabel(s.shift_date, me.today)}</span></span>
                  <span>{s.start_time} – {s.end_time}{s.position ? ` · ${s.position}` : ''}</span>
                  {isNext ? <Pill tone="ok">{rel}</Pill> : <span className="muted">{rel}</span>}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </Card>
  );
}

function ShiftDayStatus({ shift, open, hasRecord, today }: { shift: { shift_date: string }; open: boolean; hasRecord: boolean; today: string }) {
  if (open) return <Pill tone="ok">On duty</Pill>;
  if (hasRecord) return <Pill tone="info">Clocked out</Pill>;
  if (shift.shift_date < today) return <Pill tone="danger">Missed</Pill>;
  if (shift.shift_date === today) return <Pill tone="warn">Waiting to clock in</Pill>;
  return <Pill>Scheduled</Pill>;
}

/** Admin / manager / developer view: who works today, who is on duty and when staff clocked in and out. */
export function TeamAttendanceToday({ attendance, onOpen }: { attendance: BusinessAttendance; onOpen?: () => void }) {
  const a = attendance;
  const clockedOutToday = a.todayRecords.filter((r) => r.clock_out_at).length;
  const recordsByShift = (shiftId: string) => a.todayRecords.filter((r) => r.shift_id === shiftId).sort((x, y) => x.clock_in_at.localeCompare(y.clock_in_at));
  const unassignedRecords = a.todayRecords.filter((r) => !a.todayShifts.some((s) => s.id === r.shift_id));

  return (
    <Card>
      <div className="card-head">
        <div>
          <div className="card-title"><Users size={17} /> Staff attendance today</div>
          <div className="card-sub">{a.todayShifts.length} assigned · {a.onDuty.length} on duty now · {clockedOutToday} clocked out today</div>
        </div>
        {onOpen && <Button size="sm" variant="ghost" onClick={onOpen}>All shifts</Button>}
      </div>

      {a.onDuty.length > 0 && (
        <div className="row wrap" style={{ gap: 8, marginBottom: 12 }}>
          {a.onDuty.map((r) => (
            <div key={r.id} className="row" style={{ gap: 8, padding: '7px 12px', borderRadius: 14, background: 'rgba(23,163,138,0.12)' }}>
              <Pill tone="ok">On duty</Pill>
              <span className="small"><span className="bold">{r.staff_name}</span> · in at {fmtTime(r.clock_in_at)} ({fmtMinutes(workedMinutes(r.clock_in_at, null))})</span>
            </div>
          ))}
        </div>
      )}

      {a.todayShifts.length === 0 && unassignedRecords.length === 0 ? (
        <EmptyState title="No shifts assigned for today" hint="Open Staff Shifts to assign a shift to your staff." />
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Staff</th><th>Shift</th><th>Station</th><th>Clock in</th><th>Clock out</th><th className="num">Hours</th><th>Status</th></tr></thead>
            <tbody>
              {a.todayShifts.map((s) => {
                const recs = recordsByShift(s.id);
                const open = recs.find((r) => !r.clock_out_at);
                const first = recs[0];
                const last = [...recs].reverse().find((r) => r.clock_out_at);
                const minutes = recs.reduce((total, r) => total + workedMinutes(r.clock_in_at, r.clock_out_at), 0);
                return (
                  <tr key={s.id}>
                    <td><div className="strong">{s.staff_name}</div><div className="muted small">{s.staff_role === 'admin' ? 'Administrator' : s.staff_role[0].toUpperCase() + s.staff_role.slice(1)}</div></td>
                    <td className="mono">{s.start_time} – {s.end_time}</td>
                    <td>{s.position || 'General'}</td>
                    <td className="mono">{first ? fmtTime(first.clock_in_at) : '—'}</td>
                    <td className="mono">{open ? '—' : last ? fmtTime(last.clock_out_at) : '—'}</td>
                    <td className="num">{recs.length > 0 ? fmtMinutes(minutes) : '—'}</td>
                    <td><ShiftDayStatus shift={s} open={Boolean(open)} hasRecord={recs.length > 0} today={a.today} /></td>
                  </tr>
                );
              })}
              {unassignedRecords.map((r) => {
                const isOpen = !r.clock_out_at;
                return (
                  <tr key={r.id}>
                    <td><div className="strong">{r.staff_name}</div><div className="muted small">No assigned shift</div></td>
                    <td className="mono">—</td>
                    <td>{r.position || '—'}</td>
                    <td className="mono">{fmtTime(r.clock_in_at)}</td>
                    <td className="mono">{isOpen ? '—' : fmtTime(r.clock_out_at)}</td>
                    <td className="num">{fmtMinutes(workedMinutes(r.clock_in_at, r.clock_out_at))}</td>
                    <td>{isOpen ? <Pill tone="ok">On duty</Pill> : <Pill tone="info">Clocked out</Pill>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {a.nextShifts.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <div className="small muted bold" style={{ marginBottom: 6 }}>Coming up (next 7 days)</div>
          <div className="row wrap" style={{ gap: 6 }}>
            {a.nextShifts.slice(0, 8).map((s) => (
              <span key={s.id} className="pill">
                {s.staff_name} · {new Date(`${s.shift_date}T12:00:00`).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} · {s.start_time}–{s.end_time}
              </span>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}
