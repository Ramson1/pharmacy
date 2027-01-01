import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTheme, type AppTheme } from '../theme';
import { loadMyAttendance, type MyAttendanceView, type StaffShift } from '../lib/data';
import { clockViaLan, syncLanNow, type LanStatus } from '../lib/lan';

function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString([], { day: '2-digit', month: 'short' }) + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function shiftDate(dateKey: string): Date {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function dayLabel(dateKey: string, todayKey: string): string {
  const diff = Math.round((shiftDate(dateKey).getTime() - shiftDate(todayKey).getTime()) / 86_400_000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  return shiftDate(dateKey).toLocaleDateString([], { weekday: 'short', day: '2-digit', month: 'short' });
}

function countdownTo(shift: StaffShift): string {
  const [h, m] = shift.start_time.split(':').map(Number);
  const start = shiftDate(shift.shift_date);
  start.setHours(h || 0, m || 0, 0, 0);
  const [eh, em] = shift.end_time.split(':').map(Number);
  const end = shiftDate(shift.shift_date);
  end.setHours(eh || 0, em || 0, 0, 0);
  const now = Date.now();
  if (now >= start.getTime() && now <= end.getTime()) return 'On shift now';
  if (now > end.getTime()) return 'Ended';
  const mins = Math.ceil((start.getTime() - now) / 60_000);
  if (mins < 60) return `Starts in ${mins} min`;
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  if (hours < 24) return `Starts in ${hours}h${rest > 0 ? ` ${rest}m` : ''}`;
  return `Starts in ${Math.floor(hours / 24)} day${Math.floor(hours / 24) === 1 ? '' : 's'}`;
}

export default function ShiftsScreen({ staff, lan }: { staff: { id: string; name: string; role: string }; lan: LanStatus }) {
  const { theme: t } = useTheme();
  const styles = useMemo(() => makeStyles(t), [t]);
  const [data, setData] = useState<MyAttendanceView | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await loadMyAttendance(staff.id));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [staff.id]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 10000);
    return () => clearInterval(timer);
  }, [load]);

  // New shifts and clock records arrive over Wi-Fi; reload the screen when a sync lands.
  useEffect(() => {
    void load();
  }, [lan.last_sync_at, load]);

  const onDuty = Boolean(data?.current);
  const upcoming = (data?.upcoming ?? []).filter((s) => s.shift_date > (data?.today ?? ''));
  const nextShift = data?.todayShifts.find((s) => countdownTo(s) === 'On shift now') ?? upcoming[0] ?? null;

  const clock = async (action: 'in' | 'out') => {
    setMessage(null);
    setBusy(true);
    try {
      await clockViaLan(action, staff.id);
      setMessage({ tone: 'ok', text: action === 'in' ? 'Clocked in. Have a good shift.' : 'Clocked out. Hours saved.' });
      await load();
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : 'Could not save the clock record.' });
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return <View style={styles.center}><ActivityIndicator color={t.accent} /><Text style={styles.muted}>Loading your shifts…</Text></View>;
  }

  const canClock = lan.online && lan.adminOnline;

  return (
    <ScrollView
      contentContainerStyle={styles.wrap}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void syncLanNow().then(load); }} tintColor={t.accent} />}
    >
      <View style={[styles.netCard, !canClock && styles.netCardOff]}>
        <Text style={styles.netTitle}>{lan.online ? `Wi-Fi: ${lan.desktopName ?? 'desktop connected'}` : 'Wi-Fi: not connected'}</Text>
        <Text style={styles.netSub}>
          {canClock
            ? `Admin dashboard is on this Wi-Fi${lan.adminDeviceName ? ` (${lan.adminDeviceName})` : ''}. You can clock in and out.`
            : 'Clock in and out needs the admin dashboard on the same Wi-Fi network. Connect to the pharmacy Wi-Fi and wait for the sync.'}
        </Text>
        {!lan.configured && <Text style={styles.netSub}>Connect this phone to the pharmacy Wi-Fi. The app finds the admin computer by itself.</Text>}
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>{onDuty ? 'You are on duty' : 'Clock in / out'}</Text>
        {onDuty && data?.current ? (
          <Text style={styles.cardSub}>Clocked in at {when(data.current.clock_in_at)}</Text>
        ) : (
          <Text style={styles.cardSub}>Your name ({staff.name}) and the time are saved in the attendance record.</Text>
        )}
        {nextShift && (
          <View style={styles.nextBox}>
            <Text style={styles.nextLabel}>Next shift</Text>
            <Text style={styles.nextTime}>{dayLabel(nextShift.shift_date, data?.today ?? '')} · {nextShift.start_time} – {nextShift.end_time}</Text>
            <Text style={styles.nextMeta}>{nextShift.position || 'Shift'} · {countdownTo(nextShift)}</Text>
          </View>
        )}
        {message && (
          <View style={[styles.msg, message.tone === 'ok' ? { backgroundColor: `${t.mint}1f`, borderColor: `${t.mint}55` } : { backgroundColor: `${t.danger}1f`, borderColor: `${t.danger}55` }]}>
            <Text style={[styles.msgText, { color: message.tone === 'ok' ? t.mint : t.danger }]}>{message.text}</Text>
          </View>
        )}
        <Pressable
          style={[styles.primaryBtn, onDuty && styles.outBtn, (!canClock || busy) && { opacity: 0.5 }]}
          disabled={busy || !canClock}
          onPress={() => void clock(onDuty ? 'out' : 'in')}
        >
          {busy ? <ActivityIndicator color={onDuty ? t.danger : t.onAccent} /> : (
            <Text style={[styles.primaryBtnText, onDuty && { color: t.danger }]}>{onDuty ? 'Clock out' : 'Clock in'}</Text>
          )}
        </Pressable>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Today&apos;s shifts</Text>
        {(data?.todayShifts.length ?? 0) === 0 && <Text style={styles.muted}>No shift assigned for today.</Text>}
        {(data?.todayShifts ?? []).map((s) => (
          <View key={s.id} style={styles.shiftRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.shiftTime}>{s.start_time} – {s.end_time}</Text>
              <Text style={styles.shiftMeta}>{s.position || 'Shift'}{s.note ? ` · ${s.note}` : ''}</Text>
            </View>
            <Text style={styles.shiftCount}>{countdownTo(s)}</Text>
          </View>
        ))}
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Upcoming work times</Text>
        {upcoming.length === 0 && <Text style={styles.muted}>No future shifts yet. New shifts from the admin show here after the Wi-Fi sync.</Text>}
        {upcoming.map((s) => (
          <View key={s.id} style={styles.shiftRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.shiftTime}>{dayLabel(s.shift_date, data?.today ?? '')} · {s.start_time} – {s.end_time}</Text>
              <Text style={styles.shiftMeta}>{s.position || 'Shift'}{s.note ? ` · ${s.note}` : ''}</Text>
            </View>
            <Text style={styles.shiftCount}>{countdownTo(s)}</Text>
          </View>
        ))}
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Attendance today</Text>
        {(data?.todayRecords.length ?? 0) === 0 && <Text style={styles.muted}>No clock records today.</Text>}
        {(data?.todayRecords ?? []).map((r) => (
          <View key={r.id} style={styles.shiftRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.shiftTime}>In {when(r.clock_in_at)}</Text>
              <Text style={styles.shiftMeta}>{r.clock_out_at ? `Out ${when(r.clock_out_at)}` : 'Still on duty'}</Text>
            </View>
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

function makeStyles(theme: AppTheme) {
  return StyleSheet.create({
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
    muted: { color: theme.ink3, fontSize: 12.5 },
    wrap: { paddingHorizontal: 14, paddingBottom: 28, gap: 10 },
    netCard: { backgroundColor: `${theme.mint}18`, borderRadius: theme.radius, padding: 14, borderWidth: 1, borderColor: `${theme.mint}55`, gap: 3 },
    netCardOff: { backgroundColor: `${theme.danger}12`, borderColor: `${theme.danger}44` },
    netTitle: { fontWeight: '800', color: theme.ink, fontSize: 14 },
    netSub: { color: theme.ink2, fontSize: 12, marginTop: 2, lineHeight: 17 },
    card: { backgroundColor: theme.glassStrong, borderRadius: theme.radius, padding: 16, borderWidth: 1, borderColor: theme.border, shadowColor: theme.shadow, shadowOpacity: 0.14, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 4 },
    cardTitle: { fontSize: 16, fontWeight: '800', color: theme.ink },
    cardSub: { fontSize: 12, color: theme.ink3, marginTop: 2, marginBottom: 6 },
    nextBox: { marginTop: 8, padding: 12, borderRadius: theme.radiusSm, backgroundColor: theme.surfaceOn, gap: 2 },
    nextLabel: { fontSize: 11, fontWeight: '800', color: theme.ink3, letterSpacing: 0.4 },
    nextTime: { fontSize: 15, fontWeight: '800', color: theme.ink },
    nextMeta: { fontSize: 12, color: theme.ink2 },
    msg: { marginTop: 10, padding: 10, borderRadius: theme.radiusSm, borderWidth: 1 },
    msgText: { fontSize: 12.5, fontWeight: '700' },
    primaryBtn: { marginTop: 12, backgroundColor: theme.accent, borderRadius: theme.pill, paddingVertical: 13, alignItems: 'center' },
    outBtn: { backgroundColor: 'transparent', borderWidth: 1.5, borderColor: theme.danger },
    primaryBtnText: { color: theme.onAccent, fontWeight: '800', fontSize: 14.5 },
    shiftRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.inputBorder },
    shiftTime: { fontSize: 14, fontWeight: '700', color: theme.ink },
    shiftMeta: { fontSize: 11.5, color: theme.ink3, marginTop: 2 },
    shiftCount: { fontSize: 11.5, fontWeight: '700', color: theme.accent, maxWidth: 100, textAlign: 'right' },
  });
}
