import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { useTheme, type AppTheme, type ThemeMode } from '../theme';
import { loadAttendanceHistory, type AttendanceHistoryRow } from '../lib/data';
import {
  callDesktop, configureDesktop, connectToDesktop, discoverDesktops, getDeviceIp, getLanHost, syncLanNow,
  type DiscoveredDesktop, type LanStatus,
} from '../lib/lan';
import { syncNow, type MobileSyncStatus } from '../lib/sync';
import { exportDataFile, importDataFile } from '../lib/transfer';
import BrandCredit from '../components/BrandCredit';

const MODES: ThemeMode[] = ['light', 'dark', 'auto'];
const MODE_LABEL: Record<ThemeMode, string> = { light: 'Light', dark: 'Dark', auto: 'Auto' };

function roleLabel(role: string): string {
  if (role === 'admin') return 'Administrator';
  if (role === 'manager') return 'Manager';
  if (role === 'cashier') return 'Cashier';
  if (role === 'storekeeper') return 'Storekeeper';
  if (role === 'pharmacist') return 'Dispensing staff';
  return role;
}

function when(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString([], { day: '2-digit', month: 'short', year: 'numeric' }) + ' ' +
    d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function duration(minutes: number | null): string {
  if (minutes === null) return 'Still on duty';
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h} h${m > 0 ? ` ${m} m` : ''}`;
}

export default function SettingsScreen({
  staff, lan, sync, onSignOut, onShowTour,
}: {
  staff: { id: string; name: string; role: string };
  lan: LanStatus;
  sync: MobileSyncStatus;
  onSignOut: () => void;
  onShowTour: () => void;
}) {
  const { theme: t, mode, setMode } = useTheme();
  const styles = useMemo(() => makeStyles(t), [t]);

  const [history, setHistory] = useState<AttendanceHistoryRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [networks, setNetworks] = useState<DiscoveredDesktop[]>([]);
  const [scanning, setScanning] = useState(false);
  const [connecting, setConnecting] = useState('');
  const [deviceIp, setDeviceIp] = useState('');
  const [savedHost, setSavedHost] = useState('');
  const [manualHost, setManualHost] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [transferBusy, setTransferBusy] = useState<'' | 'export' | 'import'>('');
  const [managerPin, setManagerPin] = useState('');
  const [showManagerPin, setShowManagerPin] = useState(false);
  const [managerPinBusy, setManagerPinBusy] = useState(false);

  const loadHistory = useCallback(async () => {
    try {
      setHistory(await loadAttendanceHistory(staff.id));
    } finally {
      setHistoryLoading(false);
    }
  }, [staff.id]);

  const scan = useCallback(async () => {
    setScanning(true);
    setNotice(null);
    try {
      const [ip, saved] = await Promise.all([getDeviceIp(), getLanHost()]);
      setDeviceIp(ip);
      setSavedHost(saved);
      await discoverDesktops((list) => setNetworks(list));
    } finally {
      setScanning(false);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
    const timer = setInterval(() => void loadHistory(), 15000);
    return () => clearInterval(timer);
  }, [loadHistory, lan.last_sync_at]);

  useEffect(() => {
    void scan();
  }, [scan]);

  const connect = async (net: DiscoveredDesktop) => {
    const key = `${net.host}:${net.port}`;
    setConnecting(key);
    setNotice(null);
    try {
      const next = await connectToDesktop(net.host, net.port);
      setSavedHost(next.host);
      if (next.error) setNotice({ tone: 'error', text: next.error });
      else setNotice({ tone: 'ok', text: `Connected to ${next.desktopName ?? 'admin computer'}.` });
    } finally {
      setConnecting('');
    }
  };

  const connectManual = async () => {
    setManualBusy(true);
    setNotice(null);
    try {
      const next = await configureDesktop(manualHost);
      setSavedHost(next.host);
      if (next.error) setNotice({ tone: 'error', text: next.error });
      else setNotice({ tone: 'ok', text: `Connected to ${next.desktopName ?? 'admin computer'}.` });
    } catch (e) {
      setNotice({ tone: 'error', text: e instanceof Error ? e.message : 'Could not connect to that address.' });
    } finally {
      setManualBusy(false);
    }
  };

  const syncEverything = async () => {
    setSyncingNow(true);
    setNotice(null);
    try {
      await syncLanNow();
      await syncNow();
      await loadHistory();
      setNotice({ tone: 'ok', text: 'Sync finished.' });
    } finally {
      setSyncingNow(false);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([loadHistory(), scan()]);
    } finally {
      setRefreshing(false);
    }
  };

  const exportData = async () => {
    setTransferBusy('export');
    setNotice(null);
    try {
      const res = await exportDataFile();
      setNotice({
        tone: 'ok',
        text: res.shared
          ? `Data file ready with ${res.rows} rows. Choose where to save or send it.`
          : `Data file saved on this phone with ${res.rows} rows. Sharing is not available here.`,
      });
    } catch (e) {
      setNotice({ tone: 'error', text: e instanceof Error ? e.message : 'Could not export the data file.' });
    } finally {
      setTransferBusy('');
    }
  };

  const importData = async () => {
    setTransferBusy('import');
    setNotice(null);
    try {
      const res = await importDataFile();
      if (res.cancelled) return;
      setNotice({ tone: 'ok', text: res.message });
      await loadHistory();
    } catch (e) {
      setNotice({ tone: 'error', text: e instanceof Error ? e.message : 'Could not import the data file.' });
    } finally {
      setTransferBusy('');
    }
  };

  const onlineText = !sync.enabled
    ? 'Online sync is off. Add the Supabase values to apps/mobile/.env.'
    : sync.syncing
      ? 'Syncing…'
      : sync.pending > 0
        ? `${sync.pending} change${sync.pending === 1 ? '' : 's'} waiting to upload`
        : sync.online
          ? 'In sync with the cloud database'
          : 'Cloud not reachable. Changes are saved on this phone.';
  const onlineOk = sync.enabled && sync.online && !sync.error && sync.pending === 0;

  return (
    <ScrollView
      contentContainerStyle={styles.wrap}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={t.accent} />}
    >
      <View style={styles.card}>
        <View style={styles.profileRow}>
          <View style={styles.avatar}><Text style={styles.avatarText}>{staff.name.slice(0, 1).toUpperCase()}</Text></View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.name}>{staff.name}</Text>
            <Text style={styles.meta}>{roleLabel(staff.role)} · signed in on this phone</Text>
          </View>
        </View>
        <Pressable style={styles.tourBtn} onPress={onShowTour}>
          <Text style={styles.tourBtnText}>Play the app tour again</Text>
        </Pressable>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Theme</Text>
        <Text style={styles.cardSub}>Choose light mode, dark mode, or auto to follow your phone setting.</Text>
        <View style={styles.chips}>
          {MODES.map((m) => (
            <Pressable key={m} onPress={() => setMode(m)} style={[styles.chip, mode === m && styles.chipOn]}>
              <Text style={[styles.chipText, mode === m && styles.chipTextOn]}>{MODE_LABEL[m]}</Text>
            </Pressable>
          ))}
        </View>
      </View>

      {(staff.role === 'admin' || staff.role === 'manager' || staff.role === 'dev') && (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Manager PIN (void / refund)</Text>
          <Text style={styles.cardSub}>Set a PIN only the manager knows. Leave empty to allow any admin or manager staff PIN.</Text>
          <View style={styles.pinRow}>
            <TextInput
              style={[styles.input, styles.pinInput]}
              placeholder="New manager PIN (4 to 6 digits)"
              placeholderTextColor={t.ink3}
              value={managerPin}
              onChangeText={(v) => setManagerPin(v.replace(/\D/g, ''))}
              keyboardType="number-pad"
              secureTextEntry={!showManagerPin}
            />
            <Pressable onPress={() => setShowManagerPin((v) => !v)} style={styles.pinEyeBtn} accessibilityLabel={showManagerPin ? 'Hide manager PIN' : 'Show manager PIN'}>
              <Text style={styles.pinEyeText}>{showManagerPin ? 'Hide' : 'Show'}</Text>
            </Pressable>
          </View>
          <Pressable
            style={[styles.secondaryBtn, managerPinBusy && { opacity: 0.6 }]}
            disabled={managerPinBusy}
            onPress={async () => {
              if (managerPin && !/^\d{4,6}$/.test(managerPin)) {
                setNotice({ tone: 'error', text: 'Manager PIN must be 4 to 6 digits.' });
                return;
              }
              setManagerPinBusy(true);
              try {
                await callDesktop('settings.save', { manager_pin: managerPin });
                setManagerPin('');
                setNotice({ tone: 'ok', text: 'Manager PIN updated.' });
              } catch (e) {
                setNotice({ tone: 'error', text: e instanceof Error ? e.message : 'Could not save manager PIN.' });
              } finally {
                setManagerPinBusy(false);
              }
            }}
          >
            <Text style={styles.secondaryBtnText}>Save manager PIN</Text>
          </Pressable>
        </View>
      )}

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Sync status</Text>
        <View style={styles.row}>
          <View style={[styles.dot, { backgroundColor: onlineOk ? t.mint : sync.error ? t.danger : t.accent }]} />
          <View style={{ flex: 1 }}>
            <Text style={styles.rowTitle}>Online (Supabase)</Text>
            <Text style={styles.rowMeta}>{onlineText}</Text>
            {sync.enabled && <Text style={styles.rowMeta}>Last online sync: {when(sync.last_sync_at)}</Text>}
            {sync.error && <Text style={[styles.rowMeta, { color: t.danger }]}>{sync.error}</Text>}
          </View>
        </View>
        <View style={styles.divider} />
        <View style={styles.row}>
          <View style={[styles.dot, { backgroundColor: lan.online ? t.mint : t.accent }]} />
          <View style={{ flex: 1 }}>
            <Text style={styles.rowTitle}>Pharmacy Wi-Fi</Text>
            <Text style={styles.rowMeta}>
              {lan.online
                ? `Connected to ${lan.desktopName ?? 'admin computer'}${lan.adminOnline ? ' · Admin dashboard online' : ' · Admin dashboard not signed in'}`
                : lan.error ?? (lan.configured ? 'Admin computer not reachable now.' : 'Looking for the admin computer…')}
            </Text>
            {lan.online && <Text style={styles.rowMeta}>Last Wi-Fi sync: {when(lan.last_sync_at)}</Text>}
            {!!deviceIp && <Text style={styles.rowMeta}>This phone: {deviceIp}{lan.host ? ` · Admin: ${lan.host}` : ''}</Text>}
          </View>
        </View>
        <Pressable style={[styles.secondaryBtn, syncingNow && { opacity: 0.6 }]} disabled={syncingNow} onPress={() => void syncEverything()}>
          {syncingNow ? <ActivityIndicator color={t.accent} /> : <Text style={styles.secondaryBtnText}>Sync now</Text>}
        </Pressable>
      </View>

      <View style={styles.card}>
        <View style={styles.cardHead}>
          <View style={{ flex: 1 }}>
            <Text style={styles.cardTitle}>Available networks</Text>
            <Text style={styles.cardSub}>Pharmacy computers found on the Wi-Fi this phone is using now.</Text>
          </View>
          <Pressable style={styles.smallBtn} onPress={() => void scan()} disabled={scanning}>
            <Text style={styles.smallBtnText}>{scanning ? 'Scanning…' : 'Scan again'}</Text>
          </Pressable>
        </View>
        <Text style={styles.cardSub}>Or type the Wi-Fi address shown on the admin computer (for example 192.168.1.5:47832). Find it in the admin app: Settings → Staff phones over Wi-Fi.</Text>
        <TextInput
          style={styles.input}
          placeholder="Wi-Fi address"
          placeholderTextColor={t.ink3}
          autoCapitalize="none"
          autoCorrect={false}
          value={manualHost}
          onChangeText={setManualHost}
          onSubmitEditing={() => void connectManual()}
        />
        <Pressable style={[styles.secondaryBtn, manualBusy && { opacity: 0.6 }]} disabled={manualBusy} onPress={() => void connectManual()}>
          {manualBusy ? <ActivityIndicator color={t.accent} /> : <Text style={styles.secondaryBtnText}>Connect to this address</Text>}
        </Pressable>
        {!deviceIp && !scanning && (
          <Text style={styles.muted}>This phone is not on a Wi-Fi network. Connect to the pharmacy Wi-Fi first.</Text>
        )}
        {scanning && networks.length === 0 && (
          <View style={styles.scanningRow}>
            <ActivityIndicator color={t.accent} />
            <Text style={styles.muted}>Looking for pharmacy computers on this Wi-Fi…</Text>
          </View>
        )}
        {!scanning && networks.length === 0 && !!deviceIp && (
          <Text style={styles.muted}>No pharmacy computer answered. Open the desktop app and make sure both devices use the same Wi-Fi.</Text>
        )}
        {networks.map((net) => {
          const key = `${net.host}:${net.port}`;
          const connected = lan.online && (lan.host === key || savedHost === key);
          return (
            <View key={key} style={[styles.netRow, connected && { borderColor: `${t.mint}66` }]}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.rowTitle}>{net.deviceName || 'Admin computer'}</Text>
                <Text style={styles.rowMeta}>{net.host}:{net.port}</Text>
                <Text style={styles.rowMeta}>
                  {net.adminOnline
                    ? `Admin dashboard online${net.adminDeviceName ? ` (${net.adminDeviceName})` : ''}`
                    : 'Admin dashboard not signed in'}
                </Text>
              </View>
              <Pressable
                style={[styles.connectBtn, connected && { backgroundColor: `${t.mint}22`, borderColor: `${t.mint}66` }]}
                disabled={connecting === key}
                onPress={() => void connect(net)}
              >
                <Text style={[styles.connectBtnText, connected && { color: t.mint }]}>
                  {connecting === key ? '…' : connected ? 'Connected' : 'Connect'}
                </Text>
              </Pressable>
            </View>
          );
        })}
        {notice && (
          <View style={[styles.msg, notice.tone === 'ok' ? { backgroundColor: `${t.mint}1f`, borderColor: `${t.mint}55` } : { backgroundColor: `${t.danger}1f`, borderColor: `${t.danger}55` }]}>
            <Text style={[styles.msgText, { color: notice.tone === 'ok' ? t.mint : t.danger }]}>{notice.text}</Text>
          </View>
        )}
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Offline data transfer</Text>
        <Text style={styles.cardSub}>
          No internet or Wi-Fi? Export all data as a file. Open the file on another device and import it there. Import merges with the data on the device and does not wipe it. Keep the file private.
        </Text>
        <View style={styles.transferRow}>
          <Pressable style={[styles.exportBtn, transferBusy !== '' && { opacity: 0.6 }]} disabled={transferBusy !== ''} onPress={() => void exportData()}>
            {transferBusy === 'export' ? <ActivityIndicator color="#fff" /> : <Text style={styles.exportBtnText}>Export data file</Text>}
          </Pressable>
          <Pressable style={[styles.importBtn, transferBusy !== '' && { opacity: 0.6 }]} disabled={transferBusy !== ''} onPress={() => void importData()}>
            {transferBusy === 'import' ? <ActivityIndicator color={t.onAccent} /> : <Text style={styles.importBtnText}>Import data file</Text>}
          </Pressable>
        </View>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>My attendance</Text>
        <Text style={styles.cardSub}>All your clock in and clock out records saved on this phone.</Text>
        {historyLoading && <ActivityIndicator color={t.accent} style={{ marginTop: 8 }} />}
        {!historyLoading && history.length === 0 && <Text style={styles.muted}>No attendance records yet.</Text>}
        {history.map((r) => (
          <View key={r.id} style={styles.attRow}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.rowTitle}>{when(r.clock_in_at).split(' ').slice(0, 3).join(' ')}</Text>
              <Text style={styles.rowMeta}>In {new Date(r.clock_in_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}{r.clock_out_at ? ` · Out ${new Date(r.clock_out_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}</Text>
              {!!(r.clock_in_note || r.clock_out_note) && <Text style={styles.rowMeta}>{r.clock_in_note}{r.clock_out_note ? ` · ${r.clock_out_note}` : ''}</Text>}
            </View>
            <Text style={[styles.duration, { color: r.minutes === null ? t.accent : t.ink2 }]}>{duration(r.minutes)}</Text>
          </View>
        ))}
      </View>

      <BrandCredit />
      <Pressable style={styles.signOutBtn} onPress={onSignOut}>
        <Text style={styles.signOutText}>Sign out</Text>
      </Pressable>
    </ScrollView>
  );
}

function makeStyles(theme: AppTheme) {
  return StyleSheet.create({
    wrap: { paddingHorizontal: 14, paddingBottom: 28, gap: 10 },
    card: { backgroundColor: theme.glassStrong, borderRadius: theme.radius, padding: 16, borderWidth: 1, borderColor: theme.border, shadowColor: theme.pepper, shadowOpacity: 0.12, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 4 },
    cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
    cardTitle: { fontSize: 16, fontWeight: '800', color: theme.ink },
    cardSub: { fontSize: 12, color: theme.ink3, marginTop: 2, marginBottom: 8, lineHeight: 17 },
    profileRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    avatar: { width: 52, height: 52, borderRadius: 18, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center' },
    avatarText: { color: '#fff', fontWeight: '800', fontSize: 22 },
    name: { fontSize: 19, fontWeight: '800', color: theme.ink },
    meta: { fontSize: 12, color: theme.ink3, marginTop: 2 },
    chips: { flexDirection: 'row', gap: 8, marginTop: 4 },
    chip: { flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: theme.pill, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border },
    chipOn: { backgroundColor: theme.yellow, borderColor: theme.yellow2 },
    chipText: { fontSize: 13, fontWeight: '700', color: theme.ink3 },
    chipTextOn: { color: theme.onYellow },
    row: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 6 },
    dot: { width: 10, height: 10, borderRadius: 5, marginTop: 5 },
    rowTitle: { fontSize: 14, fontWeight: '700', color: theme.ink },
    rowMeta: { fontSize: 11.5, color: theme.ink3, marginTop: 2, lineHeight: 16 },
    divider: { height: StyleSheet.hairlineWidth, backgroundColor: theme.inputBorder, marginVertical: 6 },
    muted: { fontSize: 12.5, color: theme.ink3, lineHeight: 18 },
    secondaryBtn: { marginTop: 10, backgroundColor: theme.surfaceOn, borderRadius: theme.pill, paddingVertical: 11, alignItems: 'center', borderWidth: 1, borderColor: theme.border },
    secondaryBtnText: { color: theme.ink, fontWeight: '800', fontSize: 13.5 },
    smallBtn: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: theme.pill, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border },
    smallBtnText: { fontSize: 12, fontWeight: '700', color: theme.ink2 },
    scanningRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
    netRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 10, borderRadius: theme.radiusSm, borderWidth: 1, borderColor: 'transparent', marginTop: 6, backgroundColor: theme.surface },
    connectBtn: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: theme.pill, backgroundColor: theme.accent, borderWidth: 1, borderColor: theme.accent },
    connectBtnText: { fontSize: 12, fontWeight: '800', color: theme.onAccent },
    msg: { marginTop: 10, padding: 10, borderRadius: theme.radiusSm, borderWidth: 1 },
    msgText: { fontSize: 12.5, fontWeight: '700' },
    attRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.inputBorder },
    duration: { fontSize: 12, fontWeight: '800', maxWidth: 100, textAlign: 'right' },
    tourBtn: { marginTop: 12, alignSelf: 'flex-start', paddingHorizontal: 12, paddingVertical: 8, borderRadius: theme.pill, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border },
    tourBtnText: { fontSize: 12.5, fontWeight: '700', color: theme.ink2 },
    transferRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
    exportBtn: { flex: 1, alignItems: 'center', paddingVertical: 12, borderRadius: theme.pill, backgroundColor: theme.mint },
    exportBtnText: { fontSize: 13.5, fontWeight: '800', color: '#fff' },
    importBtn: { flex: 1, alignItems: 'center', paddingVertical: 12, borderRadius: theme.pill, backgroundColor: theme.accent },
    importBtnText: { fontSize: 13.5, fontWeight: '800', color: theme.onAccent },
    input: { backgroundColor: theme.surface, borderRadius: theme.pill, borderWidth: 1, borderColor: theme.border, paddingHorizontal: 14, paddingVertical: 11, color: theme.ink, fontSize: 14, marginTop: 4 },
    pinRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    pinInput: { flex: 1 },
    pinEyeBtn: { marginTop: 4, paddingHorizontal: 14, paddingVertical: 11, borderRadius: theme.pill, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border },
    pinEyeText: { fontSize: 12.5, fontWeight: '700', color: theme.ink2 },
    signOutBtn: { marginTop: 4, borderRadius: theme.pill, paddingVertical: 14, alignItems: 'center', borderWidth: 1.5, borderColor: theme.danger, backgroundColor: 'transparent' },
    signOutText: { color: theme.danger, fontWeight: '800', fontSize: 14.5 },
  });
}
