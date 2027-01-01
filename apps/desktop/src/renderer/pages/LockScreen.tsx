import { useState } from 'react';
import { KeyRound, Lock, LogOut } from 'lucide-react';
import { can } from '@vitarx/core';
import type { LicenseStatus } from '@vitarx/core/license';
import { api } from '../lib/api';
import { Button, Field, Input } from '../components/ui';
import { SubscriptionPay } from '../components/SubscriptionPay';
import BrandCredit from '../components/BrandCredit';
import logo from '../assets/logo.png';
import type { SessionUser } from '../../shared/types';

/**
 * Shown when the license has expired. Nothing else in the app is reachable.
 * - Anyone can enter a renewal code (the signed token from the admin's renewal).
 * - A signed-in admin can pay online with Flutterwave and the device unlocks immediately.
 */
export default function LockScreen({ license, session, onUnlocked, onSignIn, onSignedOut }: {
  license: LicenseStatus;
  session: SessionUser | null;
  onUnlocked: () => void | Promise<void>;
  onSignIn: () => void;
  onSignedOut: () => void;
}) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const activate = async () => {
    if (!code.trim()) return setError('Paste your renewal code first.');
    setBusy(true); setError(null); setInfo(null);
    try {
      await api.rpc('license.activate', { code: code.trim() });
      setInfo('License activated. Unlocking…');
      await onUnlocked();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not activate the code.');
    } finally { setBusy(false); }
  };

  const canPay = Boolean(session && can(session.role, 'license.manage'));

  return (
    <div className="gate-screen">
      <div className="glass-strong gate-card" style={{ width: 'min(480px, 100%)' }}>
        <img className="gate-logo" src={logo} alt="VitaRx Pharmacy logo" />
        <div className="gate-lock"><Lock size={28} /></div>
        <h1>Subscription expired</h1>
        <div className="gate-sub">
          All devices are locked until the subscription is renewed.
          {license.expiresAt && <> Last paid period ended {new Date(license.expiresAt).toLocaleDateString([], { dateStyle: 'medium' })}.</>}
        </div>

        {error && <div className="banner danger" style={{ marginBottom: 12, textAlign: 'left' }}>{error}</div>}
        {info && <div className="banner ok" style={{ marginBottom: 12, textAlign: 'left', background: 'rgba(23,163,138,0.16)', borderColor: 'rgba(23,163,138,0.3)' }}>{info}</div>}

        <div style={{ textAlign: 'left' }} className="form-stack">
          <Field label="Renewal code" hint="Renew online on any device, then paste the code you receive here.">
            <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="vrx1.…" spellCheck={false} />
          </Field>
          <Button variant="primary" size="lg" block loading={busy} onClick={() => void activate()}>
            <KeyRound size={16} /> Unlock with code
          </Button>
        </div>

        <div className="dash" style={{ margin: '18px 0 14px' }} />

        {canPay ? (
          <div style={{ textAlign: 'left' }} className="form-stack">
            <div className="bold" style={{ fontSize: 13.5 }}>Renew online with Flutterwave (admin)</div>
            <SubscriptionPay compact onPaid={() => onUnlocked()} />
            <Button variant="ghost" size="sm" onClick={onSignedOut}><LogOut size={14} /> Sign out {session?.name}</Button>
          </div>
        ) : (
          <Button variant="glass" onClick={onSignIn}>Sign in as administrator to renew online</Button>
        )}
        <BrandCredit style={{ marginTop: 14 }} />
      </div>
    </div>
  );
}
