import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, CreditCard, ExternalLink, RefreshCw } from 'lucide-react';
import { formatNaira } from '@vitarx/core';
import type { LicenseStatus } from '@vitarx/core/license';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { Button, Field, Select, useAction, useToast } from './ui';
import type { LicensePlan, PaymentStart } from '../../shared/types';

/**
 * Flutterwave subscription payment: choose a period, open the secure Flutterwave page,
 * then verify. The amount comes from the developer's cloud price list. The desktop
 * never decides the price and never marks a payment as paid by itself.
 */
export function SubscriptionPay({ onPaid, compact }: { onPaid?: (status: LicenseStatus) => void | Promise<void>; compact?: boolean }) {
  const { refreshLicense } = useApp();
  const toast = useToast();
  const { busy, run } = useAction();
  const [plans, setPlans] = useState<LicensePlan[] | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [months, setMonths] = useState<number>(1);
  const [pending, setPending] = useState<PaymentStart | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [paidCode, setPaidCode] = useState<string | null>(null);
  const pollRef = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    api.rpc('license.plans')
      .then((list) => {
        if (!alive) return;
        const sorted = [...list].sort((a, b) => Number(a.months) - Number(b.months));
        setPlans(sorted);
        const first = sorted.find((p) => Number(p.months) === 1) ?? sorted[0];
        if (first) setMonths(Number(first.months));
      })
      .catch((e) => { if (alive) setPlanError(e instanceof Error ? e.message : 'Could not load subscription prices.'); });
    return () => { alive = false; };
  }, []);

  useEffect(() => () => { if (pollRef.current) window.clearInterval(pollRef.current); }, []);

  const selected = plans?.find((p) => Number(p.months) === Number(months));
  const price = selected ? Number(selected.price_ngn) : null;

  const verify = useCallback(async (txRef: string, quiet = false) => {
    try {
      const res = await api.rpc('license.verifyPayment', { tx_ref: txRef });
      if (res.paid && res.status) {
        if (pollRef.current) { window.clearInterval(pollRef.current); pollRef.current = null; }
        setPending(null);
        setMessage(null);
        setPaidCode(res.code ?? null);
        toast(res.message, 'ok');
        await refreshLicense();
        await onPaid?.(res.status);
      } else if (!quiet) {
        setMessage(res.message);
        toast(res.message, 'info');
      }
    } catch (e) {
      if (!quiet) toast(e instanceof Error ? e.message : 'Could not verify the payment.', 'error');
    }
  }, [refreshLicense, onPaid, toast]);

  const startPolling = (txRef: string) => {
    if (pollRef.current) window.clearInterval(pollRef.current);
    let tries = 0;
    pollRef.current = window.setInterval(() => {
      tries += 1;
      if (tries > 120) {
        if (pollRef.current) window.clearInterval(pollRef.current);
        pollRef.current = null;
        return;
      }
      void verify(txRef, true);
    }, 5000);
  };

  const start = async () => {
    setMessage(null);
    setPaidCode(null);
    const res = await run(() => api.rpc('license.startPayment', { months: Number(months) }));
    if (!res) return;
    setPending(res);
    try { window.open(res.link, '_blank', 'noopener'); } catch { /* the link stays visible below */ }
    toast('Complete the payment in your browser, then come back here. This page checks automatically.', 'info');
    startPolling(res.tx_ref);
  };

  if (planError) {
    return (
      <div className="stack" style={{ gap: 8 }}>
        <div className="banner info"><CreditCard size={15} /> Online payment is not ready yet. {planError}</div>
        <div className="muted small">Flutterwave payment needs the cloud project, tenant link and subscription prices. The developer sets these up in the Developer page.</div>
      </div>
    );
  }

  if (!plans) return <div className="muted small">Loading payment options…</div>;

  if (plans.length === 0) {
    return <div className="banner info"><CreditCard size={15} /> No subscription price is set yet. Ask the developer to set the price.</div>;
  }

  return (
    <div className="form-stack">
      <div className={compact ? '' : 'form-row'}>
        <Field label="Subscription period">
          <Select value={months} onChange={(e) => setMonths(Number(e.target.value))} disabled={Boolean(pending)}>
            {plans.map((p) => (
              <option key={p.months} value={Number(p.months)}>
                {p.months} {Number(p.months) === 1 ? 'month' : 'months'} · {formatNaira(Number(p.price_ngn))}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Amount to pay" hint="Set by the developer in the cloud price list.">
          <div className="glass-thin" style={{ padding: '9px 14px', fontWeight: 780, fontSize: 18 }}>
            {price != null ? formatNaira(price) : '—'}
          </div>
        </Field>
      </div>

      {pending ? (
        <div className="glass-thin" style={{ padding: '12px 14px' }}>
          <div className="bold small" style={{ marginBottom: 4 }}>Payment started · {formatNaira(pending.amount)}</div>
          <div className="muted small">Reference: <span className="mono">{pending.tx_ref}</span></div>
          <div className="muted small">Finish the payment on the Flutterwave page. The license is approved only after Flutterwave confirms the money.</div>
          <div className="row wrap" style={{ marginTop: 8 }}>
            <a className="btn btn-sm" href={pending.link} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Open Flutterwave page</a>
            <Button size="sm" variant="mint" onClick={() => void verify(pending.tx_ref)}><RefreshCw size={14} /> Verify payment now</Button>
          </div>
          <div className="muted small" style={{ marginTop: 6 }}>Checking automatically every 5 seconds…</div>
        </div>
      ) : (
        <div className="row wrap">
          <Button variant="mint" loading={busy} disabled={price == null} onClick={() => void start()}>
            <CreditCard size={15} /> Pay {price != null ? formatNaira(price) : ''} with Flutterwave
          </Button>
        </div>
      )}

      {paidCode && (
        <div className="banner ok" style={{ textAlign: 'left' }}>
          <div className="bold small"><CheckCircle2 size={14} /> Payment confirmed by Flutterwave. Your subscription code is saved on this device.</div>
          <div className="mono small" style={{ wordBreak: 'break-all', margin: '6px 0' }}>{paidCode}</div>
          <Button size="sm" variant="ghost" onClick={() => { void navigator.clipboard?.writeText(paidCode); toast('Code copied.', 'ok'); }}>Copy code</Button>
        </div>
      )}

      {message && <div className="banner info"><CheckCircle2 size={15} /> {message}</div>}

      {!compact && (
        <div className="muted small">
          Payment is handled on Flutterwave's secure page. Card details never touch this app. The payment is checked with Flutterwave (status, amount, currency and reference) before the license is extended.
        </div>
      )}
    </div>
  );
}
