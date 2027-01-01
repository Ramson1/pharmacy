import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ClipboardList, Boxes, CalendarClock, Pill, Cloud, CloudOff, Code2, KeyRound, LayoutDashboard, LogOut, MessageCircle, Monitor, Moon, PanelLeftClose,
  PanelLeftOpen, Receipt, Settings, ShieldCheck, ShoppingCart, Sun, TrendingUp, Users, Utensils, Wallet, WifiOff, type LucideIcon,
} from 'lucide-react';
import { can, roleUsesArea, stockStatus, type Permission, type Role, type SyncStatus, type Settings as SettingsType, type ThemeMode } from '@vitarx/core';
import type { LicenseStatus } from '@vitarx/core/license';
import { api } from './lib/api';
import { AppContext, ROLE_AVATAR, type AppContextValue, type PageKey } from './lib/app-context';
import { timeAgo } from './lib/format';
import { applyTheme } from './lib/theme';
import { notifyNewOrder } from './lib/notify';
import { Button, ToastProvider } from './components/ui';
import UpdateModal from './components/UpdateModal';
import BrandCredit from './components/BrandCredit';
import logo from './assets/logo.png';
import Login from './pages/Login';
import LockScreen from './pages/LockScreen';
import Dashboard from './pages/Dashboard';
import Pos from './pages/Pos';
import Sales from './pages/Sales';
import Dispensing from './pages/Dispensing';
import Chat from './pages/Chat';
import Prescriptions from './pages/Prescriptions';
import Patients from './pages/Patients';
import Catalog from './pages/Catalog';
import Inventory from './pages/Inventory';
import Expenses from './pages/Expenses';
import Reports from './pages/Reports';
import Shifts from './pages/Shifts';
import Staff from './pages/Staff';
import SettingsPage from './pages/Settings';
import License from './pages/License';
import Developer from './pages/Developer';
import type { SessionUser } from '../shared/types';

interface NavItem { key: PageKey; label: string; icon: LucideIcon; perm?: Permission; devOnly?: boolean }
interface NavGroup { section: string; items: NavItem[] }

const NAV: NavGroup[] = [
  {
    section: 'Service',
    items: [
      { key: 'dashboard', label: 'Overview', icon: LayoutDashboard },
      { key: 'pos', label: 'Point of Sale', icon: ShoppingCart, perm: 'pos.sell' },
      { key: 'sales', label: 'Sales & Receipts', icon: Receipt, perm: 'pos.sell' },
      { key: 'pharmacist', label: 'Dispensing Queue', icon: Pill, perm: 'dispensing.view' },
      { key: 'chat', label: 'Team Chat', icon: MessageCircle, perm: 'chat.use' },
      // Prescriptions and Menu open for all roles. Staff without the manage right see them read-only.
      { key: 'prescriptions', label: 'Prescriptions', icon: ClipboardList },
      { key: 'patients', label: 'Patients', icon: Users, perm: 'patients.view' },
    ],
  },
  {
    section: 'Manage',
    items: [
      { key: 'catalog', label: 'Drug Catalog', icon: Pill },
      { key: 'inventory', label: 'Inventory', icon: Boxes, perm: 'inventory.view' },
      { key: 'expenses', label: 'Expenses', icon: Wallet, perm: 'expenses.manage' },
      { key: 'reports', label: 'Reports', icon: TrendingUp, perm: 'reports.view' },
      // Every role sees this screen. Staff without shifts.assign see only their own shifts.
      { key: 'shifts', label: 'Staff Shifts', icon: CalendarClock },
    ],
  },
  {
    section: 'System',
    items: [
      { key: 'staff', label: 'Staff & Devices', icon: ShieldCheck, perm: 'devices.view' },
      // Every role sees Settings: theme and own PIN for all, full settings for owners.
      { key: 'settings', label: 'Settings', icon: Settings },
      { key: 'license', label: 'License', icon: KeyRound, perm: 'license.manage' },
    ],
  },
  {
    section: 'Owner',
    items: [
      { key: 'developer', label: 'Developer', icon: Code2, devOnly: true },
    ],
  },
];

const PAGE_TITLES: Record<PageKey, string> = {
  dashboard: 'Overview', pos: 'Point of Sale', sales: 'Sales & Receipts', pharmacist: 'Dispensing Queue', chat: 'Team Chat', prescriptions: 'Prescriptions',
  patients: 'Patients & Continuous Treatment', catalog: 'Drug Catalog', inventory: 'Inventory',
  expenses: 'Expenses', reports: 'Reports & Analytics', shifts: 'Staff Shifts & Attendance', staff: 'Staff & Devices', settings: 'Settings', license: 'License & Subscription',
  developer: 'Developer',
};

function Backdrop() {
  return (
    <div className="backdrop" aria-hidden />
  );
}

function Shell() {
  const [settings, setSettings] = useState<SettingsType | null>(null);
  const [license, setLicense] = useState<LicenseStatus | null>(null);
  const [session, setSession] = useState<SessionUser | null>(null);
  const [page, setPage] = useState<PageKey>('dashboard');
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [kotCount, setKotCount] = useState(0);
  const [invAlerts, setInvAlerts] = useState(0);
  const [chatNew, setChatNew] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('mf.sidebar');
      if (saved === '0') return false;
      if (saved === '1') return true;
    } catch { /* storage not available */ }
    return typeof window === 'undefined' ? true : window.innerWidth >= 1024;
  });
  const sessionRef = useRef<SessionUser | null>(null);
  sessionRef.current = session;
  const knownKots = useRef<Set<string> | null>(null);

  const refreshKot = useCallback(async (announce = false) => {
    const s = sessionRef.current;
    if (!s || !can(s.role, 'dispensing.view')) return;
    try {
      const list = await api.rpc('kot.list');
      setKotCount(list.filter((k) => k.status === 'pending' || k.status === 'preparing').length);
      const known = knownKots.current;
      if (known === null) {
        knownKots.current = new Set(list.map((k) => k.id));
      } else {
        const fresh = list.filter((k) => !known.has(k.id));
        for (const k of fresh) known.add(k.id);
        if (announce) {
          for (const k of fresh) {
            let items: Array<{ name: string; qty: number; size?: string }> = [];
            try { items = JSON.parse(k.items_json) as Array<{ name: string; qty: number; size?: string }>; } catch { /* ignore bad items */ }
            const summary = items.map((i) => `${i.qty}× ${i.name}${i.size ? ` (${i.size})` : ''}`).join(', ');
            void notifyNewOrder(`New dispensing order · ${k.table_name ?? 'Walk-in sale'}`, `${k.section} · ${summary || 'New ticket'}`);
          }
        }
      }
    } catch { /* license locked or offline */ }
  }, []);

  const refreshInventoryAlerts = useCallback(async () => {
    const s = sessionRef.current;
    if (!s || !can(s.role, 'inventory.view')) { setInvAlerts(0); return; }
    try {
      const inv = await api.rpc('inventory.list');
      setInvAlerts(inv.items.filter((i) => stockStatus(i.qty, i.low_stock) !== 'ok' && roleUsesArea(s.role, i.area)).length);
    } catch { /* license locked or offline */ }
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const b = await api.rpc('app.bootstrap');
        const sess = await api.rpc('auth.session');
        if (!alive) return;
        setSettings(b.settings); setLicense(b.license); setSession(sess);
        if (sess) { const st = await api.rpc('sync.status').catch(() => null); if (alive) setSync(st); void refreshKot(); void refreshInventoryAlerts(); }
      } catch (e) {
        if (alive) setBootError(e instanceof Error ? e.message : 'Could not start the app.');
      }
    })();
    const off = api.onEvent((name, payload) => {
      if (name === 'license:changed') setLicense(payload as LicenseStatus);
      else if (name === 'sync:changed') setSync(payload as SyncStatus);
      else if (name === 'chat:changed') { setChatNew(true); }
      else if (name === 'data:changed') {
        if ((payload as { entity?: string } | null)?.entity === 'settings') {
          void api.rpc('settings.get').then(setSettings).catch(() => { /* ignore */ });
        }
        void refreshKot(true); void refreshInventoryAlerts();
      }
      else if (name === 'kot:changed') { void refreshKot(true); void refreshInventoryAlerts(); }
    });
    const timer = setInterval(async () => {
      if (!sessionRef.current) return;
      try { setSync(await api.rpc('sync.status')); } catch { /* ignore */ }
      void refreshKot(true);
    }, 20_000);
    return () => { alive = false; off(); clearInterval(timer); };
  }, [refreshKot, refreshInventoryAlerts]);

  // Start a fresh ticket watch after sign in, so old tickets do not alert.
  useEffect(() => {
    knownKots.current = null;
    if (session) void refreshKot(false);
  }, [session?.id, refreshKot]);

  const refreshSettings = useCallback(async () => { setSettings(await api.rpc('settings.get')); }, []);

  const toggleSidebar = useCallback(() => {
    setSidebarOpen((open) => {
      const next = !open;
      try { localStorage.setItem('mf.sidebar', next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const themeMode: ThemeMode = settings?.theme === 'dark' || settings?.theme === 'auto' ? settings.theme : 'light';
  const themeLabel = themeMode === 'light' ? 'Light' : themeMode === 'dark' ? 'Dark' : 'Auto';
  const ThemeIcon = themeMode === 'light' ? Sun : themeMode === 'dark' ? Moon : Monitor;

  const cycleTheme = useCallback(async () => {
    const order: ThemeMode[] = ['light', 'dark', 'auto'];
    const current: ThemeMode = settings?.theme === 'dark' || settings?.theme === 'auto' ? settings.theme : 'light';
    const next = order[(order.indexOf(current) + 1) % order.length];
    applyTheme(next);
    try {
      const updated = await api.rpc('settings.save', { theme: next });
      setSettings(updated);
    } catch {
      applyTheme(current);
    }
  }, [settings?.theme]);
  const refreshLicense = useCallback(async () => { setLicense(await api.rpc('license.status')); }, []);

  const logout = useCallback(() => {
    void api.rpc('auth.logout').finally(() => { setSession(null); setPage('dashboard'); });
  }, []);

  // Expired license: a client account sees only the License page. The developer account is never locked.
  const licenseRestricted = license?.state === 'expired' && session?.role !== 'dev';
  const pageAllowed = useCallback((i: NavItem, role: Role) => {
    if (licenseRestricted) return i.key === 'license' && can(role, 'license.manage');
    return (!i.devOnly || role === 'dev') && (!i.perm || can(role, i.perm));
  }, [licenseRestricted]);

  const allowedPages = useMemo(() => {
    if (!session) return [] as PageKey[];
    return NAV.flatMap((g) => g.items).filter((i) => pageAllowed(i, session.role)).map((i) => i.key);
  }, [session, pageAllowed]);

  useEffect(() => {
    applyTheme(settings?.theme);
  }, [settings?.theme]);

  useEffect(() => {
    if (session && !allowedPages.includes(page)) setPage(allowedPages[0] ?? 'dashboard');
  }, [session, page, allowedPages]);

  useEffect(() => {
    if (page === 'chat') setChatNew(false);
  }, [page]);

  const navigate = useCallback((p: PageKey) => {
    if (allowedPages.includes(p)) setPage(p);
  }, [allowedPages]);

  if (bootError) {
    return <div className="gate-screen"><div className="glass-strong gate-card"><h1>Could not start</h1><p className="muted">{bootError}</p></div></div>;
  }
  if (!settings || !license) {
    return <div className="gate-screen"><div className="muted">Preparing your pharmacy…</div></div>;
  }

  // Expired license: the developer account keeps full access. A signed-in client account that can
  // manage the license gets the app with only the License page. Other staff see the lock screen.
  if (license.state === 'expired' && !session) {
    if (signingIn) {
      return <Login notice="Sign in as administrator to renew online, or enter a renewal code on the lock screen." onLogin={(s) => { setSession(s); setSigningIn(false); void api.rpc('sync.status').then(setSync).catch(() => {}); }} onBack={() => setSigningIn(false)} />;
    }
    return (
      <LockScreen
        license={license}
        session={session}
        onUnlocked={async () => { await refreshLicense(); if (!session) { /* keep login flow */ } }}
        onSignIn={() => setSigningIn(true)}
        onSignedOut={() => setSession(null)}
      />
    );
  }

  if (license.state === 'expired' && session && session.role !== 'dev' && !can(session.role, 'license.manage')) {
    return (
      <LockScreen
        license={license}
        session={session}
        onUnlocked={async () => { await refreshLicense(); }}
        onSignIn={() => setSigningIn(true)}
        onSignedOut={() => setSession(null)}
      />
    );
  }

  if (!session) {
    return (
      <Login
        onLogin={async (s) => {
          setSession(s);
          setPage('dashboard');
          try { setSync(await api.rpc('sync.status')); } catch { /* ignore */ }
          void api.rpc('settings.get').then(setSettings).catch(() => { /* ignore */ });
          void refreshKot();
          void refreshInventoryAlerts();
        }}
      />
    );
  }

  const ctx: AppContextValue = {
    session, settings, license, page, navigate, refreshSettings, refreshLicense, logout,
  };

  const licenseChip = license.state === 'expiring'
    ? <span className="pill warn"><KeyRound size={12} /> Renew in {license.daysLeft}d</span>
    : <span className="pill ok"><KeyRound size={12} /> {license.plan === 'trial' ? 'Trial' : 'Active'} · {license.daysLeft}d</span>;

  const syncChip = !sync || !sync.enabled || !sync.configured
    ? <span className="pill"><CloudOff size={12} /> Offline mode</span>
    : !sync.online
      ? <span className="pill warn"><WifiOff size={12} /> No internet{sync.pending > 0 ? ` · ${sync.pending} queued` : ''}</span>
      : sync.state === 'error'
        ? <span className="pill danger"><CloudOff size={12} /> Sync error</span>
        : <span className="pill ok"><Cloud size={12} /> Synced {timeAgo(sync.last_push_at)}{sync.pending > 0 ? ` · ${sync.pending} queued` : ''}</span>;

  const nav = (
    <nav className="nav">
      {NAV.map((group) => {
        const items = group.items.filter((i) => pageAllowed(i, session.role));
        if (items.length === 0) return null;
        return (
          <div key={group.section}>
            <div className="nav-group-label">{group.section}</div>
            {items.map((item) => {
              const Icon = item.icon;
              return (
                <button key={item.key} className={`nav-item ${page === item.key ? 'active' : ''}`} onClick={() => navigate(item.key)} title={item.label}>
                  <Icon size={17} strokeWidth={2.1} />
                  <span className="nav-label">{item.label}</span>
                  {item.key === 'pharmacist' && kotCount > 0 && <span className="count">{kotCount}</span>}
                  {item.key === 'chat' && chatNew && page !== 'chat' && <span className="count" title="New messages">•</span>}
                  {item.key === 'inventory' && invAlerts > 0 && <span className="count" title="Low stock alerts">{invAlerts}</span>}
                </button>
              );
            })}
          </div>
        );
      })}
    </nav>
  );

  return (
    <AppContext.Provider value={ctx}>
      <div className="app-shell">
        <aside className={`sidebar glass ${sidebarOpen ? '' : 'collapsed'}`}>
          <div className="brand">
            <img src={logo} alt="VitaRx Pharmacy logo" />
            <div className="brand-text">
              <div className="brand-name">{settings.pharmacy_name}</div>
              <div className="brand-sub">Pharmacy OS</div>
            </div>
          </div>
          {nav}
          <div className="sidebar-foot">
            {session.role === 'dev' && syncChip}
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {(can(session.role, 'license.manage') || session.role === 'dev') && licenseChip}
              {can(session.role, 'license.manage') && !license.tokenValid && <span className="pill danger">License invalid</span>}
            </div>
            <button className="nav-item sidebar-theme" onClick={() => void cycleTheme()} title={`Theme: ${themeLabel}. Click to change.`} aria-label={`Theme: ${themeLabel}. Change theme.`}>
              <ThemeIcon size={17} strokeWidth={2.1} />
              <span className="nav-label">Theme · {themeLabel}</span>
            </button>
            <div className="user-chip">
              <div className="avatar" style={{ background: ROLE_AVATAR[session.role] }}>{session.name.slice(0, 1).toUpperCase()}</div>
              <div className="user-text" style={{ flex: 1, minWidth: 0 }}>
                <div className="u-name" title={session.name} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{session.name}</div>
                <div className="u-role">{session.role === 'admin' ? 'Administrator' : session.role === 'dev' ? 'Developer' : session.role[0].toUpperCase() + session.role.slice(1)}</div>
              </div>
              <button className="btn btn-ghost btn-icon btn-sm no-drag" title="Sign out" onClick={() => { void api.rpc('auth.logout'); logout(); }}>
                <LogOut size={15} />
              </button>
            </div>
            <BrandCredit stacked style={{ marginTop: 2 }} />
          </div>
        </aside>

        <main className="main">
          <div className="drag-strip" />
          <div className="topbar">
            <button className="btn btn-ghost btn-icon no-drag sidebar-toggle" title={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'} aria-label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'} aria-expanded={sidebarOpen} onClick={toggleSidebar}>
              {sidebarOpen ? <PanelLeftClose size={19} /> : <PanelLeftOpen size={19} />}
            </button>
            <div className="topbar-title">
              <h1>{PAGE_TITLES[page]}</h1>
              <div className="sub">{new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div>
            </div>
            <div className="topbar-spacer" />
            {license.state === 'expiring' && (
              <div className="banner warn" style={{ padding: '6px 14px' }}>
                <KeyRound size={15} /> Subscription ends in {license.daysLeft} day{license.daysLeft === 1 ? '' : 's'}.
                {can(session.role, 'license.manage') && <Button size="sm" variant="primary" onClick={() => navigate('license')}>Renew</Button>}
              </div>
            )}
            {license.state === 'expired' && licenseRestricted && (
              <div className="banner danger" style={{ padding: '6px 14px' }}>
                <KeyRound size={15} /> Subscription expired. Renew in License to unlock all devices.
              </div>
            )}
          </div>
          <div className="content">
            {page === 'dashboard' && <Dashboard />}
            {page === 'pos' && <Pos />}
            {page === 'sales' && <Sales />}
            {page === 'pharmacist' && <Dispensing />}
            {page === 'chat' && <Chat />}
            {page === 'prescriptions' && <Prescriptions />}
            {page === 'patients' && <Patients />}
            {page === 'catalog' && <Catalog />}
            {page === 'inventory' && <Inventory />}
            {page === 'expenses' && <Expenses />}
            {page === 'reports' && <Reports />}
            {page === 'shifts' && <Shifts />}
            {page === 'staff' && <Staff />}
            {page === 'settings' && <SettingsPage />}
            {page === 'license' && <License />}
            {page === 'developer' && session.role === 'dev' && <Developer />}
          </div>
        </main>
      </div>
    </AppContext.Provider>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <Backdrop />
      <Shell />
      <UpdateModal />
    </ToastProvider>
  );
}
