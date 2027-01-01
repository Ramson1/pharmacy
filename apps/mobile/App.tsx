import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { Ionicons } from '@expo/vector-icons';
import {
  ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, useColorScheme, View,
} from 'react-native';
import { SafeAreaProvider, initialWindowMetrics, useSafeAreaInsets } from 'react-native-safe-area-context';
import { ThemeContext, darkTheme, lightTheme, type AppTheme, type ThemeMode } from './src/theme';
import { cloudEnabled } from './src/lib/supabase';
import { getLicenseExpiry, loadProfiles, type StaffProfile } from './src/lib/data';
import { getDb, getState, setState } from './src/lib/local-db';
import { initOrderNotifications, notifyNewOrder } from './src/lib/notify';
import { startSync, type MobileSyncStatus } from './src/lib/sync';
import { autoConnectDesktop, configureDesktop, getLanHost, getLanStatus, loginViaLan, loginViaLanDev, startLanSync, type LanStatus } from './src/lib/lan';
import DispensingScreen from './src/screens/DispensingScreen';
import PrescriptionsScreen from './src/screens/PrescriptionsScreen';
import InventoryScreen from './src/screens/InventoryScreen';
import ShiftsScreen from './src/screens/ShiftsScreen';
import SettingsScreen from './src/screens/SettingsScreen';
import DesktopToolsScreen, { PosScreen } from './src/screens/DesktopToolsScreen';
import OnboardingTour from './src/screens/OnboardingTour';
import UpdateModal from './src/screens/UpdateModal';
import BrandCredit from './src/components/BrandCredit';

type Tab = 'pharmacist' | 'prescriptions' | 'inventory' | 'shifts' | 'tools' | 'settings' | 'pos';
const TAB_TITLE: Record<Tab, string> = { pharmacist: 'Dispensing Tickets', prescriptions: 'Prescriptions', inventory: 'Inventory', shifts: 'My Shift', tools: 'Desktop Tools', settings: 'Settings', pos: 'New Order' };
// Admin and manager share the same rights. The developer also gets these tools.
const TOOLS_ROLES = ['admin', 'manager', 'dev'];
// Counter and owners can take orders from the phone.
const POS_ROLES = ['admin', 'manager', 'dev', 'cashier'];
type IconName = ComponentProps<typeof Ionicons>['name'];
const TABS: Array<{ key: Tab; icon: IconName; label: string }> = [
  { key: 'tools', icon: 'construct-outline', label: 'Tools' },
  { key: 'pos', icon: 'cart-outline', label: 'Order' },
  { key: 'pharmacist', icon: 'medkit-outline', label: 'Dispensing' },
  { key: 'prescriptions', icon: 'document-text-outline', label: 'Rx' },
  { key: 'inventory', icon: 'cube-outline', label: 'Stock' },
  { key: 'shifts', icon: 'time-outline', label: 'Shift' },
  { key: 'settings', icon: 'settings-outline', label: 'Settings' },
];
interface DemoStaff { id: string; name: string; role: 'pharmacist' | 'storekeeper' }

const DEMO_STAFF: DemoStaff[] = [
  { id: 'demo-dispensing', name: 'Dispensing Lead', role: 'pharmacist' },
  { id: 'demo-storekeeper', name: 'Floor Storekeeper', role: 'storekeeper' },
];

const EMPTY_SYNC: MobileSyncStatus = { enabled: false, online: false, syncing: false, last_sync_at: null, pending: 0, error: null };
const EMPTY_LAN: LanStatus = {
  host: '', configured: false, online: false, desktopName: null, adminOnline: false, adminDeviceName: null, last_sync_at: null, error: null,
};
const THEME_KEY = 'theme';
const SESSION_KEY = 'session';
const MODES: ThemeMode[] = ['light', 'dark', 'auto'];

function roleLabel(role: string): string {
  if (role === 'admin') return 'Administrator';
  if (role === 'manager') return 'Manager';
  if (role === 'cashier') return 'Cashier';
  if (role === 'storekeeper') return 'Storekeeper';
  if (role === 'pharmacist') return 'Dispensing staff';
  return role;
}

function syncLabel(c: MobileSyncStatus, l: LanStatus): string {
  const parts: string[] = [];
  if (l.configured) parts.push(l.online ? `Wi-Fi: ${l.desktopName ?? 'desktop'}` : 'Wi-Fi offline');
  if (c.enabled) parts.push(c.syncing ? 'Syncing…' : c.pending > 0 ? `Online · ${c.pending} queued` : 'Online synced');
  else if (!l.configured) parts.push('Offline mode');
  if (!l.online && c.pending > 0) parts.push(`${c.pending} queued`);
  if (!c.enabled && l.configured && !l.online) parts.push('working locally');
  return parts.join(' · ');
}

function AppInner() {
  const insets = useSafeAreaInsets();
  const safeStyle = { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right };
  const systemScheme = useColorScheme();
  const [mode, setModeState] = useState<ThemeMode>('auto');
  const [staff, setStaff] = useState<{ id: string; name: string; role: string } | null>(null);
  const [profiles, setProfiles] = useState<StaffProfile[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [nameQuery, setNameQuery] = useState('');
  const [nameOpen, setNameOpen] = useState(false);
  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [devOpen, setDevOpen] = useState(false);
  const [devPassword, setDevPassword] = useState('');
  const [showDevPassword, setShowDevPassword] = useState(false);
  const logoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>('pharmacist');
  const [sync, setSync] = useState<MobileSyncStatus>(EMPTY_SYNC);
  const [lan, setLan] = useState<LanStatus>(EMPTY_LAN);
  const [finding, setFinding] = useState(false);
  const [manualHost, setManualHost] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [licenseExpired, setLicenseExpired] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);

  // Alert on new dispensing tickets saved on this phone (from the desktop, cloud or another phone).
  useEffect(() => {
    if (!staff) return;
    void initOrderNotifications();
    let alive = true;
    const seen = new Set<string>();
    const startMs = Date.now() - 15000;
    const check = async () => {
      try {
        const db = await getDb();
        const rows = await db.getAllAsync<{ id: string; table_name: string | null; section: string; items_json: string; created_at: string | null }>(
          "SELECT id, table_name, section, items_json, created_at FROM kot WHERE deleted_at IS NULL ORDER BY created_at ASC",
        );
        if (!alive) return;
        const fresh = rows.filter((r) => !seen.has(r.id));
        for (const r of fresh) seen.add(r.id);
        for (const r of fresh) {
          const created = r.created_at ? Date.parse(r.created_at) : 0;
          if (!Number.isFinite(created) || created < startMs) continue;
          let items: Array<{ name: string; qty: number; size?: string }> = [];
          try { items = JSON.parse(r.items_json) as Array<{ name: string; qty: number; size?: string }>; } catch { /* ignore bad items */ }
          const summary = items.map((i) => `${i.qty}× ${i.name}${i.size ? ` (${i.size})` : ''}`).join(', ');
          void notifyNewOrder(`New dispensing order · ${r.table_name ?? 'Walk-in sale'}`, `${r.section} · ${summary || 'New ticket'}`);
        }
      } catch { /* keep checking */ }
    };
    void check();
    const timer = setInterval(() => void check(), 3000);
    return () => { alive = false; clearInterval(timer); };
  }, [staff?.id]);

  // First launch: show the onboarding tour. Staff can play it again from Settings.
  useEffect(() => {
    void getState('onboarding_done').then((done) => { if (done !== '1') setTourOpen(true); }).catch(() => {});
  }, []);
  const finishTour = () => {
    setTourOpen(false);
    void setState('onboarding_done', '1').catch(() => {});
  };

  // Load the saved theme mode and staff session once.
  useEffect(() => {
    void getState(THEME_KEY).then((saved) => {
      if (saved === 'light' || saved === 'dark' || saved === 'auto') setModeState(saved);
    }).catch(() => {});
    void getState(SESSION_KEY).then((saved) => {
      if (!saved) return;
      try {
        const s = JSON.parse(saved) as { id?: string; name?: string; role?: string };
        if (s.id && s.name && s.role) setStaff({ id: s.id, name: s.name, role: s.role });
      } catch { /* ignore a bad saved session */ }
    }).catch(() => {});
  }, []);

  const setMode = (next: ThemeMode) => {
    setModeState(next);
    void setState(THEME_KEY, next).catch(() => {});
  };

  const resolved: 'light' | 'dark' = mode === 'auto' ? (systemScheme === 'dark' ? 'dark' : 'light') : mode;
  const t: AppTheme = resolved === 'dark' ? darkTheme : lightTheme;
  const styles = useMemo(() => makeStyles(t), [t]);

  const demoMode = profiles.length === 0;
  const selectedDemo = DEMO_STAFF.find((s) => s.id === selectedId) ?? null;
  const selectedProfile = profiles.find((p) => p.id === selectedId) ?? null;
  const staffPool: Array<{ id: string; name: string; role: string }> = demoMode ? DEMO_STAFF : profiles;
  const nameMatches = staffPool.filter((s) => s.name.toLowerCase().includes(nameQuery.trim().toLowerCase()));

  const pickStaff = (id: string, name: string) => {
    setSelectedId(id);
    setNameQuery(name);
    setNameOpen(false);
    setError(null);
  };

  useEffect(() => {
    if (!staff) return;
    if (TOOLS_ROLES.includes(staff.role)) setTab('tools');
    else if (staff.role === 'cashier') setTab('pos');
    else if (staff.role === 'pharmacist') setTab('pharmacist');
    else if (staff.role === 'storekeeper') setTab('prescriptions');
    else setTab('shifts');
  }, [staff]);

  // Signed-in staff must still exist on the synced staff list. Demo profiles are local only.
  useEffect(() => {
    if (!staff || staff.role === 'dev' || profiles.length === 0 || staff.id.startsWith('demo-')) return;
    if (!profiles.some((p) => p.id === staff.id)) {
      setStaff(null);
      void setState(SESSION_KEY, '').catch(() => {});
    }
  }, [profiles, staff]);

  // Staff list for the sign-in screen. It comes from the desktop over Wi-Fi (or cloud).
  useEffect(() => {
    if (staff) return;
    const refresh = async () => {
      try {
        const list = await loadProfiles();
        setProfiles(list);
        setSelectedId((cur) => (list.some((p) => p.id === cur) ? cur : ''));
      } catch { /* keep the previous list */ }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 4000);
    return () => clearInterval(timer);
  }, [staff]);

  // Background sync (cloud + Wi-Fi desktop) and license cache check. All devices lock together when the tenant license expires.
  useEffect(() => {
    const stopCloud = startSync(setSync);
    const stopLan = startLanSync(setLan);
    const checkLicense = async () => {
      try {
        const expiresAt = await getLicenseExpiry();
        setLicenseExpired(Boolean(expiresAt) && new Date(expiresAt as string).getTime() <= Date.now());
      } catch { /* keep the previous state */ }
    };
    void checkLicense();
    const timer = setInterval(() => void checkLicense(), 30_000);
    // Find the admin computer on the Wi-Fi this phone is connected to. No address typing.
    const tryFind = () => { if (!getLanStatus().online) void autoConnectDesktop(); };
    const firstFind = setTimeout(tryFind, 600);
    const findTimer = setInterval(tryFind, 20000);
    return () => { stopCloud(); stopLan(); clearInterval(timer); clearTimeout(firstFind); clearInterval(findTimer); };
  }, []);

  const findDesktop = async () => {
    setError(null);
    setFinding(true);
    try {
      const next = await autoConnectDesktop();
      if (next.error) setError(next.error);
    } finally {
      setFinding(false);
    }
  };

  const connectManual = async () => {
    setError(null);
    if (!manualHost.trim()) {
      setError('Enter the Wi-Fi address shown on the admin computer.');
      return;
    }
    setManualBusy(true);
    try {
      const next = await configureDesktop(manualHost);
      if (next.error) setError(next.error);
      else setManualHost(next.host);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not connect to that address.');
    } finally {
      setManualBusy(false);
    }
  };

  const signIn = async () => {
    setError(null);
    if (!/^\d{4,6}$/.test(pin)) return setError('Enter your 4 to 6 digit PIN.');
    if (demoMode) {
      setBusy(true);
      // No desktop connected yet: sample profiles sign in with any PIN so the screens can be reviewed offline.
      await new Promise((r) => setTimeout(r, 250));
      setBusy(false);
      if (!selectedDemo) { setBusy(false); return setError('Choose your name from the drop-down list.'); }
      const s = { id: selectedDemo.id, name: selectedDemo.name, role: selectedDemo.role };
      setStaff(s);
      void setState(SESSION_KEY, JSON.stringify(s)).catch(() => {});
      return;
    }
    if (!selectedProfile) return setError('Choose your name from the drop-down list.');
    let host = await getLanHost();
    if (!host) {
      setBusy(true);
      try { await autoConnectDesktop(); } finally { setBusy(false); }
      host = await getLanHost();
    }
    if (!host) return setError('Admin computer not found on this Wi-Fi. Connect this phone to the pharmacy Wi-Fi and keep the admin computer open.');
    setBusy(true);
    try {
      const user = await loginViaLan(selectedProfile.id, pin);
      const s = { id: user.id, name: user.name, role: user.role };
      await setState(SESSION_KEY, JSON.stringify(s));
      setStaff(s);
      setPin('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign in failed. Check the PIN and the Wi-Fi.');
    } finally {
      setBusy(false);
    }
  };

  const cancelLogoTimer = () => {
    if (logoTimer.current) {
      clearTimeout(logoTimer.current);
      logoTimer.current = null;
    }
  };
  const startLogoTimer = () => {
    cancelLogoTimer();
    logoTimer.current = setTimeout(() => {
      logoTimer.current = null;
      setDevOpen(true);
      setError(null);
    }, 5000);
  };

  const devSignIn = async () => {
    setError(null);
    if (!devPassword) return setError('Enter the developer password.');
    setBusy(true);
    try {
      const user = await loginViaLanDev(devPassword);
      const s = { id: user.id, name: user.name, role: user.role };
      await setState(SESSION_KEY, JSON.stringify(s));
      setStaff(s);
      setPin('');
      setDevPassword('');
      setShowDevPassword(false);
      setDevOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Developer sign in failed.');
    } finally {
      setBusy(false);
    }
  };

  const signOut = () => {
    setStaff(null);
    setPin('');
    setShowPin(false);
    setDevOpen(false);
    setDevPassword('');
    setShowDevPassword(false);
    setError(null);
    void setState(SESSION_KEY, '').catch(() => {});
    void setState('desktop_token', '').catch(() => {});
  };

  const themeRow = (label = true) => (
    <View style={styles.themeRow}>
      {label && <Text style={styles.themeLabel}>Theme</Text>}
      {MODES.map((m) => (
        <Pressable key={m} onPress={() => setMode(m)} style={[styles.themeChip, mode === m && styles.themeChipOn]}>
          <Text style={[styles.themeChipText, mode === m && styles.themeChipTextOn]}>
            {m === 'light' ? 'Light' : m === 'dark' ? 'Dark' : 'Auto'}
          </Text>
        </Pressable>
      ))}
    </View>
  );

  const ctx = { theme: t, mode, setMode };

  // Expired license: the developer keeps full access. Admin and manager see only the License page. Other staff are locked out.
  const licenseLocked = licenseExpired && staff?.role !== 'dev';
  const licenseAdminOnly = licenseLocked && (staff?.role === 'admin' || staff?.role === 'manager');

  if (licenseLocked && !licenseAdminOnly) {
    return (
      <ThemeContext.Provider value={ctx}>
        <View style={[styles.root, safeStyle]}>
          <StatusBar style={t.statusBar} />
          <View style={styles.lockWrap}>
            <View style={styles.hero}>
              <View style={styles.heroLogoWrap}>
                <Image source={require('./assets/logo.png')} style={styles.heroLogo} resizeMode="contain" />
              </View>
              <Text style={styles.heroTitle}>Subscription expired</Text>
              <Text style={styles.heroSub}>
                This device is locked. Ask the admin to renew the pharmacy subscription. The app unlocks after the next sync.
              </Text>
            </View>
            <View style={styles.bodyPad}>
              {themeRow()}
              <BrandCredit />
            </View>
          </View>
        </View>
      </ThemeContext.Provider>
    );
  }

  if (!staff) {
    return (
      <ThemeContext.Provider value={ctx}>
        <View style={[styles.root, safeStyle]}>
          <StatusBar style={t.statusBar} />
          <ScrollView contentContainerStyle={styles.loginWrap} keyboardShouldPersistTaps="handled">
            {devOpen ? (
              <>
                <View style={styles.hero}>
                  <View style={styles.heroLogoWrap}>
                    <Image source={require('./assets/logo.png')} style={styles.heroLogo} resizeMode="contain" />
                  </View>
                  <Text style={styles.heroTitle}>VitaRx Staff</Text>
                  <Text style={styles.heroSub}>Developer sign in</Text>
                </View>
                <View style={styles.bodyPad}>
                  <View style={styles.card}>
                    <Text style={styles.cardLabel}>Developer access</Text>
                    <Text style={styles.wifiSub}>Enter the developer password from the desktop .env file (VRX_DEV_PASSWORD).</Text>
                    <View style={[styles.pinRow, { marginTop: 8 }]}>
                      <TextInput
                        style={[styles.input, styles.nameInput, { flex: 1, marginTop: 0 }]}
                        placeholder="Developer password"
                        placeholderTextColor={t.ink3}
                        autoCapitalize="none"
                        autoCorrect={false}
                        secureTextEntry={!showDevPassword}
                        value={devPassword}
                        onChangeText={setDevPassword}
                        onSubmitEditing={() => void devSignIn()}
                      />
                      <Pressable onPress={() => setShowDevPassword((v) => !v)} style={styles.showPinBtn} accessibilityLabel={showDevPassword ? 'Hide password' : 'Show password'}>
                        <Text style={styles.showPinText}>{showDevPassword ? 'Hide' : 'Show'}</Text>
                      </Pressable>
                    </View>
                    {error && <Text style={styles.error}>{error}</Text>}
                    <Pressable style={[styles.primaryBtn, busy && { opacity: 0.6 }]} disabled={busy} onPress={() => void devSignIn()}>
                      {busy ? <ActivityIndicator color={t.onAccent} /> : <Text style={styles.primaryBtnText}>Developer sign in</Text>}
                    </Pressable>
                    <Pressable onPress={() => { cancelLogoTimer(); setDevOpen(false); setDevPassword(''); setShowDevPassword(false); setError(null); }} style={styles.backBtn} accessibilityLabel="Go back to staff sign in">
                      <Text style={styles.backBtnText}>Go back</Text>
                    </Pressable>
                  </View>
                  {themeRow()}
                </View>
              </>
            ) : (
              <>
                <View style={styles.hero}>
                  <Pressable onPressIn={startLogoTimer} onPressOut={cancelLogoTimer} delayLongPress={5000} accessibilityLabel="VitaRx logo. Hold for 5 seconds for developer access.">
                    <View style={styles.heroLogoWrap}>
                      <Image source={require('./assets/logo.png')} style={styles.heroLogo} resizeMode="contain" />
                    </View>
                  </Pressable>
                  <Text style={styles.heroTitle}>VitaRx Staff</Text>
                  <Text style={styles.heroSub}>Dispensing &amp; floor app · {syncLabel(sync, lan)}</Text>
                </View>

                <View style={styles.bodyPad}>
                  <View style={styles.card}>
                    <Text style={styles.cardLabel}>Who are you?</Text>
                    <TextInput
                      style={[styles.input, styles.nameInput]}
                      placeholder="Type your name to search…"
                      placeholderTextColor={t.ink3}
                      autoCorrect={false}
                      value={nameQuery}
                      onChangeText={(v) => { setNameQuery(v); setSelectedId(''); setNameOpen(true); }}
                      onFocus={() => setNameOpen(true)}
                    />
                    {nameOpen && (
                      <View style={styles.dropdown}>
                        {nameMatches.length === 0 && (
                          <Text style={styles.noMatch}>No staff name matches “{nameQuery.trim()}”.</Text>
                        )}
                        {nameMatches.map((s) => (
                          <Pressable
                            key={s.id}
                            onPress={() => pickStaff(s.id, s.name)}
                            style={[styles.profile, selectedId === s.id && styles.profileOn]}
                          >
                            <View style={styles.avatar}><Text style={styles.avatarText}>{s.name.slice(0, 1)}</Text></View>
                            <View style={{ flex: 1 }}>
                              <Text style={styles.profileName}>{s.name}</Text>
                              <Text style={styles.profileRole}>{roleLabel(s.role)}</Text>
                            </View>
                          </Pressable>
                        ))}
                      </View>
                    )}
                    <View style={styles.pinRow}>
                      <TextInput
                        style={[styles.input, styles.pinInput]}
                        placeholder="PIN"
                        placeholderTextColor={t.ink3}
                        keyboardType="number-pad"
                        secureTextEntry={!showPin}
                        maxLength={6}
                        value={pin}
                        onChangeText={(v) => setPin(v.replace(/\D/g, ''))}
                        onSubmitEditing={() => void signIn()}
                      />
                      <Pressable onPress={() => setShowPin((v) => !v)} style={styles.showPinBtn} accessibilityLabel={showPin ? 'Hide PIN' : 'Show PIN'}>
                        <Text style={styles.showPinText}>{showPin ? 'Hide' : 'Show'}</Text>
                      </Pressable>
                    </View>
                    {error && <Text style={styles.error}>{error}</Text>}
                    <Pressable style={[styles.primaryBtn, busy && { opacity: 0.6 }]} disabled={busy} onPress={() => void signIn()}>
                      {busy ? <ActivityIndicator color={t.onAccent} /> : <Text style={styles.primaryBtnText}>Sign in</Text>}
                    </Pressable>
                    <Text style={styles.hint}>
                      {demoMode
                        ? 'No desktop connected yet. These sample profiles sign in with any 4 to 6 digit PIN. Connect the pharmacy Wi-Fi below to load the real staff, shifts and tickets.'
                        : 'Staff list, shifts, clock records and stock come from the admin computer on the same Wi-Fi and are saved on this phone.'}
                    </Text>
                  </View>

                  <View style={styles.card}>
                    <Text style={styles.cardLabel}>Pharmacy Wi-Fi</Text>
                    <Text style={styles.wifiSub}>The app finds the admin computer on the Wi-Fi this phone is using now. You do not need to type an address.</Text>
                    <Pressable style={[styles.primaryBtn, finding && { opacity: 0.6 }]} disabled={finding} onPress={() => void findDesktop()}>
                      {finding ? <ActivityIndicator color={t.onAccent} /> : <Text style={styles.primaryBtnText}>{lan.configured ? 'Find admin computer again' : 'Find admin computer'}</Text>}
                    </Pressable>
                    <Text style={styles.wifiSub}>Or type the Wi-Fi address shown on the admin computer (for example 192.168.1.5:47832). Find it in the admin app: Settings → Staff phones over Wi-Fi.</Text>
                    <TextInput
                      style={[styles.input, styles.nameInput, { marginTop: 8 }]}
                      placeholder="Wi-Fi address"
                      placeholderTextColor={t.ink3}
                      autoCapitalize="none"
                      autoCorrect={false}
                      value={manualHost}
                      onChangeText={setManualHost}
                      onSubmitEditing={() => void connectManual()}
                    />
                    <Pressable style={[styles.primaryBtn, manualBusy && { opacity: 0.6 }]} disabled={manualBusy} onPress={() => void connectManual()}>
                      {manualBusy ? <ActivityIndicator color={t.onAccent} /> : <Text style={styles.primaryBtnText}>Connect to this address</Text>}
                    </Pressable>
                    <Text style={[styles.wifiState, lan.online ? { color: t.mint } : { color: t.ink3 }]}>
                      {lan.online
                        ? `Connected to ${lan.desktopName ?? 'desktop'}${lan.adminOnline ? ' · Admin dashboard on this Wi-Fi' : ' · Admin not signed in on this Wi-Fi'}`
                        : finding ? 'Looking for the admin computer on this Wi-Fi…' : lan.error ?? (lan.configured ? 'Admin computer not reachable now.' : 'Looking for the admin computer on this Wi-Fi…')}
                    </Text>
                  </View>
                  {themeRow()}
                  <BrandCredit />
                </View>
              </>
            )}
          </ScrollView>
        </View>
        <OnboardingTour visible={tourOpen} onClose={finishTour} />
      </ThemeContext.Provider>
    );
  }

  if (licenseAdminOnly && staff) {
    return (
      <ThemeContext.Provider value={ctx}>
        <View style={[styles.root, safeStyle]}>
          <StatusBar style={t.statusBar} />
          <View style={styles.header}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.headerTitle}>License</Text>
              <Text style={styles.headerSub}>{staff.name} · {roleLabel(staff.role)}</Text>
            </View>
            <Pressable onPress={signOut} style={styles.showPinBtn} accessibilityLabel="Sign out">
              <Text style={styles.showPinText}>Sign out</Text>
            </Pressable>
          </View>
          <View style={styles.expiredBanner}>
            <Text style={styles.expiredBannerText}>Subscription expired. Renew in License to unlock all devices.</Text>
          </View>
          <View style={{ flex: 1 }}>
            <DesktopToolsScreen staff={{ id: staff.id, name: staff.name, role: staff.role }} lan={lan} lockedToLicense />
          </View>
          <BrandCredit compact />
        </View>
      </ThemeContext.Provider>
    );
  }

  const isOwner = TOOLS_ROLES.includes(staff.role);
  const canPos = POS_ROLES.includes(staff.role);

  return (
    <ThemeContext.Provider value={ctx}>
      <View style={[styles.root, safeStyle]}>
        <StatusBar style={t.statusBar} />
        <View style={styles.header}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.headerTitle}>{TAB_TITLE[tab]}</Text>
            <Text style={styles.headerSub}>{staff.name} · {roleLabel(staff.role)} · {syncLabel(sync, lan)}</Text>
          </View>
          <View style={styles.headerLogoWrap}>
            <Image source={require('./assets/logo.png')} style={styles.headerLogo} resizeMode="contain" />
          </View>
        </View>

        <View style={{ flex: 1 }}>
          {tab === 'pos' && canPos && <PosScreen staff={{ id: staff.id, name: staff.name, role: staff.role }} lan={lan} />}
          {tab === 'pharmacist' && <DispensingScreen />}
          {tab === 'prescriptions' && <PrescriptionsScreen />}
          {tab === 'inventory' && <InventoryScreen staff={{ id: staff.id, name: staff.name, role: staff.role }} />}
          {tab === 'shifts' && <ShiftsScreen staff={{ id: staff.id, name: staff.name, role: staff.role }} lan={lan} />}
          {tab === 'tools' && isOwner && <DesktopToolsScreen staff={{ id: staff.id, name: staff.name, role: staff.role }} lan={lan} />}
          {tab === 'settings' && <SettingsScreen staff={{ id: staff.id, name: staff.name, role: staff.role }} lan={lan} sync={sync} onSignOut={signOut} onShowTour={() => setTourOpen(true)} />}
        </View>

        <BrandCredit compact />
        <View style={styles.tabBar}>
          {TABS.filter((item) => (item.key !== 'tools' || isOwner) && (item.key !== 'pos' || canPos)).map((item) => {
            const on = tab === item.key;
            return (
              <Pressable
                key={item.key}
                style={[styles.tab, on && styles.tabOn]}
                onPress={() => setTab(item.key)}
                accessibilityLabel={TAB_TITLE[item.key]}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
              >
                <Ionicons name={item.icon} size={20} color={on ? t.onAccent : t.ink3} />
                <Text style={[styles.tabText, on && styles.tabTextOn]} numberOfLines={1}>{item.label}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      <OnboardingTour visible={tourOpen} onClose={finishTour} />
    </ThemeContext.Provider>
  );
}

export default function App() {
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <AppInner />
      <UpdateModal />
    </SafeAreaProvider>
  );
}

function makeStyles(theme: AppTheme) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: theme.bg },
    loginWrap: { flexGrow: 1, paddingBottom: 28 },
    lockWrap: { flex: 1, paddingTop: 24 },
    expiredBanner: { backgroundColor: `${theme.danger}18`, borderColor: `${theme.danger}55`, borderWidth: 1, borderRadius: 12, marginHorizontal: 14, marginVertical: 8, padding: 10 },
    expiredBannerText: { color: theme.danger, fontSize: 12.5, fontWeight: '700', textAlign: 'center' },
    bodyPad: { paddingHorizontal: 18 },

    /* Green hero panel at the top of the sign-in and lock screens */
    hero: {
      backgroundColor: theme.pepper, borderRadius: 24, marginHorizontal: 16, marginTop: 12, marginBottom: 16,
      paddingVertical: 26, paddingHorizontal: 20, alignItems: 'center',
    },
    heroLogoWrap: { backgroundColor: '#ffffff', borderRadius: 18, padding: 6, marginBottom: 12 },
    heroLogo: { width: 96, height: 68 },
    heroTitle: { fontSize: 23, fontWeight: '800', color: '#ffffff', textAlign: 'center', letterSpacing: -0.5 },
    heroSub: { fontSize: 12.5, color: 'rgba(255,255,255,0.82)', textAlign: 'center', marginTop: 5, lineHeight: 18 },

    /* Signed-in header: green band */
    header: {
      flexDirection: 'row', alignItems: 'center', gap: 12,
      backgroundColor: theme.pepper, paddingHorizontal: 18, paddingTop: 14, paddingBottom: 16,
      borderBottomLeftRadius: 22, borderBottomRightRadius: 22, marginBottom: 6,
    },
    headerLogoWrap: { backgroundColor: '#ffffff', borderRadius: 12, padding: 4 },
    headerLogo: { width: 54, height: 40 },
    headerTitle: { fontSize: 20, fontWeight: '800', color: '#ffffff', letterSpacing: -0.4 },
    headerSub: { fontSize: 11.5, color: 'rgba(255,255,255,0.8)', marginTop: 2 },

    /* Cards */
    card: {
      backgroundColor: theme.glassStrong, borderRadius: theme.radius, padding: 18,
      borderWidth: 1, borderColor: theme.border,
      shadowColor: theme.shadow, shadowOpacity: 0.06, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 2,
      marginBottom: 12,
    },
    cardLabel: { fontSize: 11, fontWeight: '800', color: theme.accent, marginBottom: 8, letterSpacing: 0.8, textTransform: 'uppercase' },

    /* Profile rows */
    profile: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: theme.radiusSm, backgroundColor: theme.surface, marginBottom: 8, borderWidth: 1, borderColor: 'transparent' },
    profileOn: { borderColor: theme.accent, backgroundColor: theme.surfaceOn },
    avatar: { width: 34, height: 34, borderRadius: 10, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center' },
    avatarText: { color: theme.onAccent, fontWeight: '800' },
    profileName: { fontWeight: '700', color: theme.ink },
    profileRole: { fontSize: 12, color: theme.ink3 },

    /* Inputs */
    input: {
      backgroundColor: theme.inputBg, borderRadius: theme.radiusSm, paddingHorizontal: 14, paddingVertical: 12,
      fontSize: 16, color: theme.ink, marginTop: 8, textAlign: 'center', letterSpacing: 4,
      borderWidth: 1, borderColor: theme.inputBorder,
    },
    nameInput: { letterSpacing: 0.3, fontSize: 15, marginTop: 0, textAlign: 'left' },
    pinRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    pinInput: { flex: 1 },
    showPinBtn: { paddingHorizontal: 14, paddingVertical: 12, borderRadius: 12, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border },
    showPinText: { fontSize: 12.5, fontWeight: '700', color: theme.ink2 },
    dropdown: { marginTop: 8, gap: 0 },
    noMatch: { fontSize: 12.5, color: theme.ink3, paddingVertical: 10, textAlign: 'center' },
    error: { color: theme.danger, marginTop: 8, fontSize: 12.5, textAlign: 'center', fontWeight: '600' },

    /* Buttons */
    primaryBtn: {
      marginTop: 12, backgroundColor: theme.accent, borderRadius: 12, paddingVertical: 14, alignItems: 'center',
      shadowColor: theme.shadow, shadowOpacity: 0.2, shadowRadius: 10, shadowOffset: { width: 0, height: 6 }, elevation: 3,
    },
    primaryBtnText: { color: theme.onAccent, fontWeight: '800', fontSize: 15 },
    backBtn: { marginTop: 10, paddingVertical: 11, alignItems: 'center', borderRadius: 12, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border },
    backBtnText: { fontSize: 13, fontWeight: '700', color: theme.ink2 },
    hint: { fontSize: 11.5, color: theme.ink3, textAlign: 'center', marginTop: 12, lineHeight: 16 },
    wifiSub: { fontSize: 11.5, color: theme.ink3, lineHeight: 16, marginBottom: 2 },
    wifiState: { fontSize: 12, fontWeight: '700', marginTop: 10, textAlign: 'center' },

    /* Theme chips */
    themeRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 16 },
    themeLabel: { fontSize: 12, color: theme.ink3, marginRight: 4 },
    themeChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: theme.pill, backgroundColor: theme.glass, borderWidth: 1, borderColor: theme.border },
    themeChipOn: { backgroundColor: theme.accent, borderColor: theme.accent },
    themeChipText: { fontSize: 12, fontWeight: '700', color: theme.ink3 },
    themeChipTextOn: { color: theme.onAccent },

    /* Bottom navigation: white bar, green active tab with label */
    tabBar: {
      flexDirection: 'row', marginHorizontal: 12, marginBottom: 10, marginTop: 4, padding: 6, borderRadius: 20,
      backgroundColor: theme.glassStrong, borderWidth: 1, borderColor: theme.border, gap: 3,
      shadowColor: theme.shadow, shadowOpacity: 0.1, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 4,
    },
    tab: { flex: 1, paddingVertical: 7, alignItems: 'center', justifyContent: 'center', borderRadius: 14, gap: 2 },
    tabOn: { backgroundColor: theme.tabOnBg },
    tabText: { fontWeight: '700', color: theme.ink3, fontSize: 9.5, letterSpacing: 0.1 },
    tabTextOn: { color: theme.onAccent },
  });
}
