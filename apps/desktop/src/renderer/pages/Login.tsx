import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, LogIn, ShieldCheck } from 'lucide-react';
import { api } from '../lib/api';
import { ROLE_AVATAR } from '../lib/app-context';
import { Button, Field, Input, PasswordInput } from '../components/ui';
import BrandCredit from '../components/BrandCredit';
import logo from '../assets/logo.png';
import type { LoginProfile, SessionUser } from '../../shared/types';

const ROLE_NAME: Record<string, string> = {
  dev: 'Developer', admin: 'Administrator', manager: 'Manager', cashier: 'Cashier', storekeeper: 'Storekeeper', pharmacist: 'Pharmacist',
};

export default function Login({ onLogin, notice, onBack }: { onLogin: (s: SessionUser) => void | Promise<void>; notice?: string; onBack?: () => void }) {
  const [profiles, setProfiles] = useState<LoginProfile[]>([]);
  const [userId, setUserId] = useState<string>('');
  const [nameQuery, setNameQuery] = useState('');
  const [nameOpen, setNameOpen] = useState(false);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Developer login: hidden. Hold the logo for 5 seconds to open the password field.
  const [devOpen, setDevOpen] = useState(false);
  const [devPassword, setDevPassword] = useState('');
  const [devError, setDevError] = useState<string | null>(null);
  const [devBusy, setDevBusy] = useState(false);
  const logoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    api.rpc('auth.profiles')
      .then((list) => setProfiles(list))
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load staff.'));
  }, []);

  const clearLogoTimer = () => {
    if (logoTimer.current) {
      clearTimeout(logoTimer.current);
      logoTimer.current = null;
    }
  };
  const startLogoTimer = () => {
    if (devOpen) return;
    clearLogoTimer();
    logoTimer.current = setTimeout(() => {
      logoTimer.current = null;
      setDevOpen(true);
      setDevPassword('');
      setDevError(null);
      setError(null);
    }, 5000);
  };
  const closeDev = () => {
    clearLogoTimer();
    setDevOpen(false);
    setDevPassword('');
    setDevError(null);
  };
  useEffect(() => clearLogoTimer, []);

  const chosen = profiles.find((x) => x.id === userId) ?? null;
  const nameMatches = profiles.filter((p) => p.name.toLowerCase().includes(nameQuery.trim().toLowerCase()));

  const pickName = (p: LoginProfile) => {
    setUserId(p.id);
    setNameQuery(p.name);
    setNameOpen(false);
    setError(null);
  };

  const submit = async () => {
    if (!userId) return setError('Choose your name from the drop-down list.');
    if (pin.length < 4) return setError('Enter your 4 to 6 digit PIN.');
    setBusy(true);
    setError(null);
    try {
      const session = await api.rpc('auth.login', { userId, pin });
      setPin('');
      await onLogin(session);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign in failed.');
      setPin('');
    } finally {
      setBusy(false);
    }
  };

  const submitDev = async () => {
    if (!devPassword) return setDevError('Enter the developer password.');
    setDevBusy(true);
    setDevError(null);
    try {
      const session = await api.rpc('auth.devLogin', { password: devPassword });
      setDevPassword('');
      setDevOpen(false);
      await onLogin(session);
    } catch (e) {
      setDevError(e instanceof Error ? e.message : 'Developer sign in failed.');
      setDevPassword('');
    } finally {
      setDevBusy(false);
    }
  };

  return (
    <div className="gate-screen">
      <div className="glass-strong gate-card">
        <img
          className="gate-logo"
          src={logo}
          alt="VitaRx Pharmacy logo"
          draggable={false}
          onPointerDown={startLogoTimer}
          onPointerUp={clearLogoTimer}
          onPointerLeave={clearLogoTimer}
          onPointerCancel={clearLogoTimer}
          style={{ cursor: 'default', userSelect: 'none', touchAction: 'none' }}
        />
        <h1>VitaRx Pharmacy</h1>
        <div className="gate-sub">{devOpen ? 'Developer sign in' : 'Choose your name and enter your PIN'}</div>

        {notice && <div className="banner info" style={{ marginBottom: 14, textAlign: 'left' }}>{notice}</div>}
        {error && <div className="banner danger" style={{ marginBottom: 12, textAlign: 'left' }}>{error}</div>}

        {devOpen ? (
          <div style={{ textAlign: 'left' }}>
            <div className="banner info" style={{ marginBottom: 12 }}>
              <ShieldCheck size={15} /> Developer access
            </div>
            {devError && <div className="banner danger" style={{ marginBottom: 12 }}>{devError}</div>}
            <Field label="Developer password" hint="Hold the logo for 5 seconds to open this. Password from the app .env file (VRX_DEV_PASSWORD).">
              <PasswordInput
                autoFocus
                value={devPassword}
                onChange={(e) => setDevPassword(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void submitDev(); }}
                placeholder="Developer password"
              />
            </Field>
            <div className="row" style={{ marginTop: 14 }}>
              <Button variant="ghost" onClick={closeDev}><ArrowLeft size={15} /> Go back</Button>
              <span className="spacer" />
              <Button variant="primary" loading={devBusy} onClick={() => void submitDev()}>
                <LogIn size={16} /> Developer sign in
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div style={{ textAlign: 'left' }}>
              <Field label="Your name" hint="Type your name to filter the list, then pick your name.">
                <div className="row" style={{ gap: 10, alignItems: 'center' }}>
                  {chosen && <div className="avatar" style={{ background: ROLE_AVATAR[chosen.role], flexShrink: 0 }}>{chosen.name.slice(0, 1).toUpperCase()}</div>}
                  <div className="combo" style={{ flex: 1 }}>
                    <Input
                      value={nameQuery}
                      aria-label="Your name"
                      role="combobox"
                      aria-expanded={nameOpen}
                      aria-controls="login-name-list"
                      autoComplete="off"
                      placeholder="Type your name…"
                      onChange={(e) => { setNameQuery(e.target.value); setUserId(''); setNameOpen(true); setError(null); }}
                      onFocus={() => setNameOpen(true)}
                      onBlur={() => setTimeout(() => setNameOpen(false), 150)}
                      onKeyDown={(e) => { if (e.key === 'Escape') setNameOpen(false); }}
                    />
                    {nameOpen && (
                      <div className="combo-list" id="login-name-list" role="listbox">
                        {nameMatches.length === 0 && (
                          <div className="combo-empty">No staff name matches “{nameQuery.trim()}”.</div>
                        )}
                        {nameMatches.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            role="option"
                            aria-selected={userId === p.id}
                            className={`combo-option ${userId === p.id ? 'on' : ''}`}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => pickName(p)}
                          >
                            <div className="avatar" style={{ background: ROLE_AVATAR[p.role], flexShrink: 0 }}>{p.name.slice(0, 1).toUpperCase()}</div>
                            <div style={{ minWidth: 0 }}>
                              <div className="bold" style={{ fontSize: 13.5 }}>{p.name}</div>
                              <div className="muted" style={{ fontSize: 11.5 }}>{ROLE_NAME[p.role] ?? p.role}</div>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </Field>
            </div>

            <div style={{ marginTop: 16, textAlign: 'left' }}>
              <Field label="PIN">
                <div className="pin-row">
                  <PasswordInput
                    inputMode="numeric"
                    maxLength={6}
                    value={pin}
                    placeholder="••••"
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                    onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
                  />
                </div>
              </Field>
            </div>

            <Button variant="primary" size="lg" block loading={busy} onClick={() => void submit()} style={{ marginTop: 16 }}>
              <LogIn size={17} /> Sign in
            </Button>

            <div className="muted" style={{ fontSize: 11.5, marginTop: 14 }}>
              Works fully offline. First run demo PINs: <b>admin</b>, <b>cashier</b>, <b>dispensing</b> → 1234. Change them in Settings.
            </div>
          </>
        )}
        {onBack && (
          <Button variant="ghost" size="sm" style={{ marginTop: 10 }} onClick={onBack}><ArrowLeft size={14} /> Back to lock screen</Button>
        )}
        <BrandCredit style={{ marginTop: 14 }} />
      </div>
    </div>
  );
}
