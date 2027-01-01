import { useEffect, useMemo, useState } from 'react';
import { Printer, Search, Trash2, RotateCcw } from 'lucide-react';
import { can, formatNaira, type Permission, type Role, type Settings } from '@vitarx/core';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { fmtDateTime } from '../lib/format';
import { Button, EmptyState, Field, Input, Modal, PageHeader, PasswordInput, SearchInput, useAction, useLoad, useToast } from '../components/ui';
import { ReceiptModal } from '../components/Receipt';
import type { SaleDetail, SaleRow, SaleWithMeta } from '../../shared/types';

export default function Sales() {
  const { session, settings } = useApp();
  const toast = useToast();
  const { data, reload, loading } = useLoad(() => api.rpc('sales.list', {}), []);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [selected, setSelected] = useState<SaleDetail | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [receipt, setReceipt] = useState<SaleDetail | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [voidSale, setVoidSale] = useState<SaleWithMeta | null>(null);
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState('');
  const { busy, run } = useAction();

  const sales: SaleWithMeta[] = data ?? [];
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sales.filter((s) => {
      if (status !== 'all' && s.status !== status) return false;
      if (!q) return true;
      return [s.receipt_no, s.patient_name, s.cashier_name, s.status].join(' ').toLowerCase().includes(q);
    });
  }, [sales, query, status]);

  const openDetail = async (s: SaleWithMeta) => {
    try {
      const d = await api.rpc('sales.get', { id: s.id });
      setSelected(d);
      setDetailOpen(true);
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not open sale.', 'error'); }
  };

  const openReceipt = async (s: SaleWithMeta) => {
    try {
      const d = await api.rpc('sales.get', { id: s.id });
      setReceipt(d);
      setReceiptOpen(true);
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not open receipt.', 'error'); }
  };

  const doVoid = async (kind: 'voidSale' | 'refund') => {
    if (!voidSale) return;
    if (!reason.trim()) return toast('Enter a reason.', 'error');
    if (!/^\d{4,6}$/.test(pin)) return toast('Enter a 4 to 6 digit manager PIN.', 'error');
    const res = await run(() => api.rpc(`sales.${kind}`, { id: voidSale.id, reason: reason.trim(), pin }), kind === 'refund' ? 'Sale refunded.' : 'Sale voided.');
    if (res) {
      setVoidSale(null); setReason(''); setPin('');
      void reload();
    }
  };

  const canVoid = can(session.role as Role, 'pos.void' as Permission);
  const canRefund = can(session.role as Role, 'pos.refund' as Permission);

  return (
    <div className="stack">
      <PageHeader title="Sales & Receipts" subtitle="Recent sales, receipts, voids and refunds." />
      <div className="card" style={{ padding: 10 }}>
        <div className="row wrap" style={{ gap: 8, padding: '8px 8px 4px' }}>
          <SearchInput value={query} onChange={setQuery} placeholder="Search receipt, patient or cashier…" />
          <select className="input" style={{ width: 150 }} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
            <option value="all">All statuses</option>
            <option value="completed">Completed</option>
            <option value="voided">Voided</option>
            <option value="refunded">Refunded</option>
          </select>
          <Button size="sm" variant="ghost" onClick={() => void reload()} loading={loading}>Refresh</Button>
        </div>
        {filtered.length === 0 ? <EmptyState title="No sales found" hint="Sales appear here after checkout." /> : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Receipt</th><th>When</th><th>Cashier</th><th>Patient</th><th>Status</th><th className="num">Total</th><th></th></tr></thead>
              <tbody>
                {filtered.map((s) => (
                  <tr key={s.id}>
                    <td className="strong">{s.receipt_no}</td>
                    <td className="muted small">{fmtDateTime(s.created_at)}</td>
                    <td className="small">{s.cashier_name}</td>
                    <td className="small">{s.patient_name ?? 'Walk-in'}</td>
                    <td><span className={`pill ${s.status === 'completed' ? 'ok' : s.status === 'voided' ? 'danger' : 'warn'}`}>{s.status}</span></td>
                    <td className="num strong">{formatNaira(s.total)}</td>
                    <td>
                      <div className="row-actions">
                        <Button size="sm" variant="ghost" onClick={() => void openDetail(s)}>Details</Button>
                        <Button size="sm" variant="ghost" onClick={() => void openReceipt(s)}><Printer size={13} /> Print</Button>
                        {s.status === 'completed' && (canVoid || canRefund) && (
                          <Button size="sm" variant="danger" onClick={() => { setVoidSale(s); setReason(''); setPin(''); }}>Void/Refund</Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Details modal */}
      <Modal open={detailOpen} onClose={() => setDetailOpen(false)} title={selected?.sale.receipt_no ?? 'Sale details'} subtitle={selected ? `${selected.sale.status} · ${fmtDateTime(selected.sale.created_at)}` : ''} wide>
        {selected && (
          <div className="stack">
            <div className="summary-line"><span>Cashier</span><span className="bold">{selected.sale.cashier_name}</span></div>
            <div className="summary-line"><span>Patient</span><span className="bold">{selected.patient?.name ?? 'Walk-in'}</span></div>
            <div className="summary-line"><span>Order</span><span className="bold">{selected.sale.order_type}{selected.tableName ? ` · ${selected.tableName}` : ''}</span></div>
            <div className="table-wrap">
              <table className="data-table">
                <thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Price</th><th className="num">Total</th></tr></thead>
                <tbody>
                  {selected.items.map((it) => (
                    <tr key={it.id}>
                      <td className="strong">{it.name}{it.size ? ` (${it.size})` : ''}</td>
                      <td className="num">{it.qty}</td>
                      <td className="num">{formatNaira(it.unit_price)}</td>
                      <td className="num strong">{formatNaira(it.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="summary-line"><span>Subtotal</span><span>{formatNaira(selected.sale.subtotal)}</span></div>
            {selected.sale.discount > 0 && <div className="summary-line"><span>Discount</span><span>-{formatNaira(selected.sale.discount)}</span></div>}
            <div className="summary-line"><span>VAT</span><span>{formatNaira(selected.sale.vat)}</span></div>
            <div className="summary-line total"><span>Total</span><span className="bold">{formatNaira(selected.sale.total)}</span></div>
            {selected.payments.map((p) => (
              <div className="summary-line" key={p.id}><span>{p.method}</span><span>{formatNaira(p.amount)}</span></div>
            ))}
          </div>
        )}
      </Modal>

      {/* Void/refund modal */}
      <Modal open={Boolean(voidSale)} onClose={() => setVoidSale(null)} title={voidSale ? `Void or refund · ${voidSale.receipt_no}` : 'Void or refund'} footer={
        <>
          <Button variant="ghost" onClick={() => setVoidSale(null)}>Cancel</Button>
          {canVoid && <Button variant="danger" loading={busy} onClick={() => void doVoid('voidSale')}>Void sale</Button>}
          {canRefund && <Button variant="primary" loading={busy} onClick={() => void doVoid('refund')}>Refund sale</Button>}
        </>
      }>
        <div className="form-stack">
          <Field label="Reason"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Wrong order" /></Field>
          <Field label="Manager PIN"><PasswordInput inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} placeholder="••••" /></Field>
        </div>
      </Modal>

      <ReceiptModal detail={receipt} settings={settings} open={receiptOpen} onClose={() => setReceiptOpen(false)} />
    </div>
  );
}
