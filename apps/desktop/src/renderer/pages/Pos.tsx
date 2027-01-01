import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Banknote, ClipboardList, CreditCard, Landmark, Minus, PauseCircle, Percent, Play, Plus, Search, ShoppingCart, Trash2, UserRound, X,
} from 'lucide-react';
import {
  can, computeSale, formatNaira, ORDER_TYPE_LABELS, round2, type CartLineInput, type DiscountType, type OrderType, type PaymentMethod, type Settings,
} from '@vitarx/core';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { fmtTime, initials } from '../lib/format';
import { Button, EmptyState, Field, Input, Modal, PasswordInput, Pill, SearchInput, Segmented, Select, useAction, useLoad, useToast } from '../components/ui';
import { ReceiptModal } from '../components/Receipt';
import type {
  CategoryRow, CheckoutResult, PatientRow, HeldOrderRow, KotStatus, PaymentInput, ProductRow, SaleDetail, PrescriptionRow,
} from '../../shared/types';

interface CartItem {
  key: string;
  productId: string;
  name: string;
  size?: string;
  unitPrice: number;
  qty: number;
  color: string;
  rxRequired?: boolean;
}

function parseSizes(json: string): Array<{ name: string; price: number }> {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function unitPriceOf(p: ProductRow, size?: string): number {
  if (size) {
    const s = parseSizes(p.sizes_json).find((x) => x.name === size);
    if (s) return s.price;
  }
  return p.is_special && p.special_price != null ? p.special_price : p.price;
}

export default function Pos() {
  const { session, settings } = useApp();
  const toast = useToast();
  const catalog = useLoad(() => api.rpc('catalog.list'), []);
  const stockRes = useLoad(() => api.rpc('inventory.availability'), []);
  const patientRes = useLoad(() => api.rpc('patients.list', {}), []);
  const tableRes = useLoad(() => api.rpc('prescriptions.list'), []);
  const heldRes = useLoad(() => api.rpc('held.list'), []);
  const kotRes = useLoad(() => api.rpc('kot.list'), []);

  const categories: CategoryRow[] = catalog.data?.categories ?? [];
  const products: ProductRow[] = catalog.data?.products ?? [];
  const stockByProduct = useMemo(
    () => new Map((stockRes.data ?? []).map((s) => [s.productId, s])),
    [stockRes.data],
  );
  const patients: PatientRow[] = patientRes.data ?? [];
  const prescriptions: PrescriptionRow[] = tableRes.data ?? [];
  const held: HeldOrderRow[] = heldRes.data ?? [];
  const activeKots = (kotRes.data ?? []).filter((k) => k.status === 'pending' || k.status === 'preparing' || k.status === 'ready');

  const [cat, setCat] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [orderType, setOrderType] = useState<OrderType>('walk_in');
  const [tableId, setTableId] = useState<string>('');
  const [patientId, setPatientId] = useState<string>('');
  const [discountType, setDiscountType] = useState<DiscountType>('amount');
  const [discountValue, setDiscountValue] = useState<string>('');
  const [deliveryFee, setDeliveryFee] = useState<string>('');
  const [heldOrderId, setHeldOrderId] = useState<string | null>(null);
  const [sizePicker, setSizePicker] = useState<ProductRow | null>(null);
  const [showPatients, setShowPatients] = useState(false);
  const [custQuery, setCustQuery] = useState('');
  const [showHeld, setShowHeld] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [receipt, setReceipt] = useState<SaleDetail | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [lastChange, setLastChange] = useState(0);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const colorOf = (p: ProductRow) => categories.find((c) => c.id === p.category_id)?.color ?? '#0f9d76';
  const patient = patients.find((c) => c.id === patientId) ?? null;
  const linkedRx = prescriptions.find((t) => t.id === tableId) ?? null;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return products.filter((p) => {
      if (cat !== 'all' && p.category_id !== cat) return false;
      if (q && !p.name.toLowerCase().includes(q) && !p.sku.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [products, cat, query]);

  const qtyByProduct = useMemo(() => {
    const m = new Map<string, number>();
    for (const li of cart) m.set(li.productId, (m.get(li.productId) ?? 0) + li.qty);
    return m;
  }, [cart]);

  const lines: CartLineInput[] = cart.map((c) => ({ productId: c.productId, size: c.size, qty: c.qty }));
  const math = computeSale({
    lines: cart.map((c) => ({ unitPrice: c.unitPrice, qty: c.qty })),
    discountType,
    discountValue: Number(discountValue) || 0,
    vatRate: settings.vat_rate,
    pricesIncludeVat: settings.prices_include_vat,
    cashbackEnabled: false,
    cashbackRate: 0,
    redeemRequested: 0,
    walletBalance: 0,
    minRedeem: 0,
    deliveryFee: orderType === 'delivery' ? Number(deliveryFee) || 0 : 0,
  });

  const addItem = (p: ProductRow, size?: string) => {
    if (!p.available) return toast(`${p.name} is not available right now.`, 'error');
    const st = stockByProduct.get(p.id);
    if (st && (qtyByProduct.get(p.id) ?? 0) + 1 > st.left + 0.0001) {
      return toast(st.left <= 0 ? `${p.name} is out of stock.` : `Only ${st.left} left in stock for ${p.name}.`, 'error');
    }
    if (size === undefined && parseSizes(p.sizes_json).length > 0) {
      setSizePicker(p);
      return;
    }
    const key = `${p.id}|${size ?? ''}`;
    setCart((prev) => {
      const found = prev.find((x) => x.key === key);
      if (found) return prev.map((x) => (x.key === key ? { ...x, qty: x.qty + 1 } : x));
      return [...prev, { key, productId: p.id, name: p.name, size, unitPrice: unitPriceOf(p, size), qty: 1, color: colorOf(p), rxRequired: p.rx_required === 1 }];
    });
  };

  const changeQty = (key: string, delta: number) => {
    if (delta > 0) {
      const line = cart.find((x) => x.key === key);
      const st = line ? stockByProduct.get(line.productId) : undefined;
      if (line && st) {
        const total = cart.filter((y) => y.productId === line.productId).reduce((a, y) => a + y.qty, 0) + 1;
        if (total > st.left + 0.0001) {
          return toast(st.left <= 0 ? `${line.name} is out of stock.` : `Only ${st.left} left in stock for ${line.name}.`, 'error');
        }
      }
    }
    setCart((prev) => prev.map((x) => (x.key === key ? { ...x, qty: x.qty + delta } : x)).filter((x) => x.qty > 0));
  };

  const clearCart = () => {
    setCart([]); setDiscountValue(''); setDeliveryFee(''); setHeldOrderId(null);
    setTableId(''); setPatientId('');
  };

  const holdOrder = async () => {
    if (cart.length === 0) return toast('Nothing to hold yet.', 'error');
    try {
      await api.rpc('held.save', {
        id: heldOrderId ?? undefined,
        label: `${ORDER_TYPE_LABELS[orderType]}${tableId ? ' · ' + ((r) => `${r.rx_no} · ${r.patient_name}`)(prescriptions.find((t) => t.id === tableId)!) : ''} · ${formatNaira(math.total)}`.replace(' ·  · ', ' · '),
        orderType, tableId: tableId || null, patientId: patientId || null,
        cartJson: JSON.stringify(cart), note: '',
      });
      toast('Order held. Retrieve it any time.', 'ok');
      clearCart();
      void heldRes.reload();
      void tableRes.reload();
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not hold order.', 'error'); }
  };

  const resumeHeld = (h: HeldOrderRow) => {
    try {
      const items = JSON.parse(h.cart_json) as CartItem[];
      setCart(items);
      setOrderType(h.order_type);
      setTableId(h.table_id ?? '');
      setPatientId(h.patient_id ?? '');
      setHeldOrderId(h.id);
      setShowHeld(false);
      setDiscountValue('');
      toast(`Resumed held order (${h.label}).`, 'ok');
    } catch { toast('This held order could not be read.', 'error'); }
  };

  const deleteHeld = async (id: string) => {
    try { await api.rpc('held.delete', { id }); void heldRes.reload(); void tableRes.reload(); } catch (e) { toast(e instanceof Error ? e.message : 'Failed', 'error'); }
  };

  const openPayment = () => {
    if (cart.length === 0) return toast('Add items to the cart first.', 'error');
    const needsRx = cart.some((c) => c.rxRequired);
    // Walk-in and delivery orders never carry a prescription. Only the Prescription order type links one.
    if (needsRx && orderType !== 'prescription') return toast('This cart has prescription-only medicine. Choose Prescription, then link the prescription.', 'error');
    if (orderType === 'prescription' && !tableId) return toast('Choose the prescription to dispense.', 'error');
    if (needsRx && !linkedRx?.doctor_name) return toast('The linked prescription needs the prescribing doctor.', 'error');
    setPayOpen(true);
  };

  const finishCheckout = async (payments: PaymentInput[], pin: string | undefined) => {
    const res: CheckoutResult = await api.rpc('sales.checkout', {
      lines, orderType, tableId: tableId || null, patientId: patientId || null,
      discountType: math.discount > 0 ? discountType : undefined,
      discountValue: math.discount > 0 ? Number(discountValue) || 0 : 0,
      discountPin: pin, deliveryFee: orderType === 'delivery' ? Number(deliveryFee) || 0 : 0,
      payments, heldOrderId, sendToDispensing: true,
    });
    setLastChange(res.change);
    const detail = await api.rpc('sales.get', { id: res.sale.id });
    setPayOpen(false);
    setReceipt(detail);
    setReceiptOpen(true);
    clearCart();
    void patientRes.reload();
    void tableRes.reload();
    void heldRes.reload();
    void catalog.reload();
    void stockRes.reload();
    toast(`Sale ${res.sale.receipt_no} completed.`, 'ok');
  };

  // Live dispensing status: the dispensing device sends preparing, ready and served updates over Wi-Fi.
  const kotReload = kotRes.reload;
  const stockReload = stockRes.reload;
  const kotList = kotRes.data ?? [];
  const prevKotStatus = useRef<Map<string, KotStatus>>(new Map());
  const kotLoaded = useRef(false);
  useEffect(() => {
    const off = api.onEvent((name) => {
      if (name === 'kot:changed' || name === 'data:changed') void kotReload();
      if (name === 'kot:changed' || name === 'data:changed' || name === 'inventory:changed') void stockReload();
    });
    return off;
  }, [kotReload, stockReload]);
  useEffect(() => {
    const prev = prevKotStatus.current;
    if (kotLoaded.current) {
      for (const k of kotList) {
        const before = prev.get(k.id);
        if (before && before !== k.status && k.status === 'ready') {
          let count = 0;
          try { count = (JSON.parse(k.items_json) as unknown[]).length; } catch { /* ignore bad items */ }
          toast(`Dispensing ready: ${k.table_name ?? 'Prescription'} · ${count} item(s)`, 'ok');
        }
      }
    }
    kotLoaded.current = true;
    prevKotStatus.current = new Map(kotList.map((k) => [k.id, k.status]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kotList]);

  // Focus search with "/" key.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === '/' && (!t || !['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const filteredPatients = patients.filter((c) => {
    const q = custQuery.trim().toLowerCase();
    return !q || c.name.toLowerCase().includes(q) || c.phone.includes(q) || c.code.toLowerCase().includes(q);
  });

  return (
    <div className="pos-layout">
      {/* ---------------- Menu side ---------------- */}
      <div className="pos-left">
        {activeKots.length > 0 && (
          <div className="row wrap" style={{ gap: 6 }}>
            <span className="small bold row" style={{ gap: 6 }}><ClipboardList size={14} /> Dispensing</span>
            {activeKots.slice(0, 8).map((k) => (
              <Pill key={k.id} tone={k.status === 'ready' ? 'ok' : k.status === 'preparing' ? 'info' : 'warn'}>
                {k.table_name ?? 'Prescription'} · {k.status === 'ready' ? 'Ready to collect' : k.status === 'preparing' ? 'Verifying' : 'Pending'}
              </Pill>
            ))}
          </div>
        )}
        <div className="row" style={{ gap: 10 }}>
          <div className="search" style={{ flex: 1 }}>
            <Search size={16} />
            <input ref={searchRef} className="input" placeholder="Search medicine, generic name or code…  (press /)" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <Pill tone="info">{filtered.length} items</Pill>
        </div>
        <div className="pos-cats">
          <button className={`cat-chip ${cat === 'all' ? 'on' : ''}`} onClick={() => setCat('all')}>All</button>
          {categories.map((c) => (
            <button key={c.id} className={`cat-chip ${cat === c.id ? 'on' : ''}`} onClick={() => setCat(c.id)}>
              <span className="cat-dot" style={{ background: cat === c.id ? '#fff' : c.color }} />{c.name}
            </button>
          ))}
        </div>
        <div className="product-grid">
          {filtered.map((p) => {
            const qty = qtyByProduct.get(p.id) ?? 0;
            const price = unitPriceOf(p);
            const old = p.is_special && p.special_price != null && p.special_price < p.price ? p.price : null;
                            const sizes = parseSizes(p.sizes_json).length;
            const st = stockByProduct.get(p.id);
            const outOfStock = Boolean(st && st.left <= 0);
            return (
              <button key={p.id} className={`product-tile ${p.available && !outOfStock ? '' : 'off'}`} onClick={() => addItem(p)}>
                {qty > 0 && <span className="p-qty">{qty}</span>}
                <div className="p-thumb" style={{ background: `linear-gradient(135deg, ${colorOf(p)}, ${colorOf(p)}bb)` }}>
                  {p.image ? <img src={p.image} alt="" /> : initials(p.name)}
                </div>
                <div className="p-name">{p.name} {p.rx_required === 1 && <span className="pill warn" style={{ fontSize: 9.5, padding: '1px 6px' }}>Rx</span>}</div>
                <div className="muted" style={{ fontSize: 11 }}>
                  {!p.available ? 'Unavailable' : outOfStock ? 'Out of stock' : st ? `${st.left} ${st.unit} left` : sizes > 0 ? `${sizes} packs` : p.generic_name || p.form || p.sku || 'OTC'}
                </div>
                <div className="p-price">
                  {formatNaira(price)}
                  {old && <span className="p-old">{formatNaira(old)}</span>}
                </div>
              </button>
            );
          })}
          {filtered.length === 0 && (
            <div style={{ gridColumn: '1 / -1' }}>
              <EmptyState title="No medicines match" hint="Try another category or clear the search." />
            </div>
          )}
        </div>
      </div>

      {/* ---------------- Cart side ---------------- */}
      <div className="cart-panel glass-strong">
        <div className="row between">
          <div className="card-title"><ShoppingCart size={17} /> Current order {heldOrderId && <Pill tone="info">Resumed</Pill>}</div>
          <Button size="sm" variant="ghost" onClick={clearCart} disabled={cart.length === 0}><X size={14} /> Clear</Button>
        </div>

        <div style={{ marginTop: 10 }}>
          <Segmented<OrderType>
            value={orderType}
            onChange={(next) => { setOrderType(next); if (next !== 'prescription') setTableId(''); }}
            options={[{ value: 'walk_in', label: 'Walk-in' }, { value: 'prescription', label: 'Prescription' }, { value: 'delivery', label: 'Delivery' }]}
          />
        </div>

        {orderType === 'prescription' && (
          <div style={{ marginTop: 8 }}>
            <Select
              value={tableId}
              onChange={(e) => {
                const id = e.target.value;
                setTableId(id);
                const rx = prescriptions.find((t) => t.id === id);
                const pat = rx?.patient_id ? patients.find((c) => c.id === rx.patient_id) : undefined;
                if (pat) setPatientId(pat.id);
              }}
              aria-label="Link prescription"
            >
              <option value="">Choose prescription to dispense…</option>
              {prescriptions.filter((t) => t.status === 'pending' || t.status === 'dispensing').map((t) => (
                <option key={t.id} value={t.id}>
                  {t.rx_no} · {t.patient_name} · {t.doctor_name || 'No prescriber'} ({t.status})
                </option>
              ))}
            </Select>
            {linkedRx && (
              <div className="muted small" style={{ marginTop: 5 }}>
                Prescriber: <b>{linkedRx.doctor_name || 'Not recorded'}</b>
                {linkedRx.diagnosis ? ` · Diagnosis: ${linkedRx.diagnosis}` : ''}
              </div>
            )}
          </div>
        )}
        {orderType === 'delivery' && (
          <div style={{ marginTop: 8 }}>
            <Input type="number" min={0} placeholder="Delivery fee (₦)" value={deliveryFee} onChange={(e) => setDeliveryFee(e.target.value)} />
          </div>
        )}

        <button className="profile-btn" style={{ marginTop: 8, width: '100%' }} onClick={() => { setCustQuery(''); setShowPatients(true); }}>
          <div className="avatar sm" style={{ background: patient ? 'linear-gradient(135deg,#17a38a,#34d399)' : undefined }}>{patient ? initials(patient.name) : <UserRound size={13} />}</div>
          <div style={{ flex: 1, textAlign: 'left' }}>
            <div style={{ fontSize: 12.5 }}>{patient ? patient.name : 'Walk-in patient'}</div>
            <div className="p-role">{patient ? `${patient.code} · ${patient.care_type === 'continuous' ? 'Continuous treatment' : 'Outpatient'}` : 'Tap to add a registered patient (optional)'}</div>
          </div>
          {patient && <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setPatientId(''); }}><X size={13} /></Button>}
        </button>

        <div className="cart-lines">
          {cart.length === 0 && <EmptyState title="No items yet" hint="Tap a medicine on the left to add it." />}
          {cart.map((li) => (
            <div className="cart-line" key={li.key}>
              <div style={{ width: 4, height: 34, borderRadius: 4, background: li.color, flexShrink: 0 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="cl-name">{li.name}{li.size ? ` · ${li.size}` : ''}</div>
                <div className="cl-meta">{formatNaira(li.unitPrice)} each</div>
              </div>
              <div className="qty-stepper">
                <button onClick={() => changeQty(li.key, -1)} aria-label="Decrease"><Minus size={13} /></button>
                <span>{li.qty}</span>
                <button onClick={() => changeQty(li.key, 1)} aria-label="Increase"><Plus size={13} /></button>
              </div>
              <div style={{ width: 78, textAlign: 'right', fontWeight: 700, fontSize: 12.5 }}>{formatNaira(li.unitPrice * li.qty)}</div>
            </div>
          ))}
        </div>

        {cart.length > 0 && (
          <div className="row" style={{ gap: 8, fontSize: 12 }}>
            <div className="input-group" style={{ flex: 1 }}>
              <Percent size={14} />
              <input className="input" style={{ minHeight: 34, paddingTop: 6, paddingBottom: 6, fontSize: 12.5 }} type="number" min={0} placeholder="Discount" value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} />
            </div>
            <button className="pill" style={{ cursor: 'pointer' }} onClick={() => setDiscountType(discountType === 'amount' ? 'percent' : 'amount')} title="Switch discount type">
              {discountType === 'amount' ? '₦' : '%'}
            </button>
          </div>
        )}
        {math.notes.length > 0 && <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>{math.notes.join(' · ')}</div>}

        <div className="totals">
          <div className="row"><span>Subtotal</span><span>{formatNaira(math.subtotal)}</span></div>
          {math.discount > 0 && <div className="row green"><span>Discount</span><span>-{formatNaira(math.discount)}</span></div>}
          <div className="row"><span>VAT ({settings.vat_rate}%)</span><span>{formatNaira(math.vat)}</span></div>
          {math.deliveryFee > 0 && <div className="row"><span>Delivery</span><span>{formatNaira(math.deliveryFee)}</span></div>}
          <div className="row grand"><span>Total</span><span>{formatNaira(math.total)}</span></div>
        </div>

        <div className="cart-actions">
          <Button onClick={() => void holdOrder()} disabled={cart.length === 0}><PauseCircle size={15} /> Hold</Button>
          <Button onClick={() => setShowHeld(true)}><Play size={15} /> Held {held.length > 0 ? `(${held.length})` : ''}</Button>
        </div>
        <Button variant="primary" size="lg" block style={{ marginTop: 8 }} disabled={cart.length === 0} onClick={openPayment}>
          <Banknote size={18} /> Charge {formatNaira(math.total)}
        </Button>
      </div>

      {/* ---------------- Size picker ---------------- */}
      <Modal open={Boolean(sizePicker)} onClose={() => setSizePicker(null)} title={sizePicker?.name ?? ''} subtitle="Choose a pack size">
        <div className="stack">
          {sizePicker && parseSizes(sizePicker.sizes_json).map((s) => (
            <button key={s.name} className="profile-btn" onClick={() => { addItem(sizePicker, s.name); setSizePicker(null); }}>
              <div style={{ flex: 1 }}>{s.name}</div>
              <div className="bold">{formatNaira(s.price)}</div>
            </button>
          ))}
        </div>
      </Modal>

      {/* ---------------- Patient picker ---------------- */}
      <Modal open={showPatients} onClose={() => setShowPatients(false)} title="Select patient" subtitle="Link the sale to a registered patient. Patients on continuous treatment can be seen here too." wide>
        <SearchInput value={custQuery} onChange={setCustQuery} placeholder="Search name, phone or patient ID…" />
        <div className="stack" style={{ marginTop: 12, gap: 7, maxHeight: 360, overflowY: 'auto' }}>
          {filteredPatients.map((c) => (
            <button key={c.id} className={`profile-btn ${patientId === c.id ? 'on' : ''}`} onClick={() => { setPatientId(c.id); setShowPatients(false); }}>
              <div className="avatar sm" style={{ background: 'linear-gradient(135deg,#17a38a,#34d399)' }}>{initials(c.name)}</div>
              <div style={{ flex: 1 }}>
                <div>{c.name}</div>
                <div className="p-role">{c.code} · {c.phone}</div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="bold small" style={{ color: 'var(--green-ink)' }}>{c.care_type === 'continuous' ? 'Continuous treatment' : 'Outpatient'}</div>
                <div className="p-role">{c.diagnosis || c.phone}</div>
              </div>
            </button>
          ))}
          {filteredPatients.length === 0 && <EmptyState title="No patient found" hint="Add the patient from the Patients page, then return here." />}
        </div>
      </Modal>

      {/* ---------------- Held orders ---------------- */}
      <Modal open={showHeld} onClose={() => setShowHeld(false)} title="Held orders" subtitle="Resume an unpaid order or remove it." wide>
        <div className="stack" style={{ gap: 8 }}>
          {held.length === 0 && <EmptyState title="No held orders" hint="Use Hold to park an order for later." />}
          {held.map((h) => (
            <div key={h.id} className="row between" style={{ padding: '10px 12px', borderRadius: 16, background: 'var(--surface)' }}>
              <div>
                <div className="bold small">{h.label}</div>
                <div className="muted small">Held at {fmtTime(h.created_at)}</div>
              </div>
              <div className="row">
                <Button size="sm" variant="primary" onClick={() => resumeHeld(h)}><Play size={13} /> Resume</Button>
                <Button size="sm" variant="danger" title="Delete held order" onClick={() => void deleteHeld(h.id)}><Trash2 size={14} /></Button>
              </div>
            </div>
          ))}
        </div>
      </Modal>

      {/* ---------------- Payment ---------------- */}
      <PaymentModal
        open={payOpen}
        onClose={() => setPayOpen(false)}
        math={math}
        settings={settings}
        cashier={session}
        patientName={patient?.name ?? null}
        onConfirm={finishCheckout}
      />

      <ReceiptModal detail={receipt} settings={settings} open={receiptOpen} onClose={() => { setReceiptOpen(false); if (lastChange > 0) setLastChange(0); }} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Payment modal: cash, POS/card, transfer, split, with change + manager PIN when needed
// ---------------------------------------------------------------------------

interface PayRow { method: PaymentMethod; amount: string; reference: string }

function PaymentModal({ open, onClose, math, settings, cashier, patientName, onConfirm }: {
  open: boolean;
  onClose: () => void;
  math: ReturnType<typeof computeSale>;
  settings: Settings;
  cashier: { role: Parameters<typeof can>[0]; name: string };
  patientName: string | null;
  onConfirm: (payments: PaymentInput[], pin: string | undefined) => Promise<void>;
}) {
  const [rows, setRows] = useState<PayRow[]>([{ method: 'cash', amount: '', reference: '' }]);
  const [pin, setPin] = useState('');
  const { busy, run } = useAction();
  const toast = useToast();

  useEffect(() => {
    if (open) {
      setRows([{ method: 'cash', amount: String(math.total), reference: '' }]);
      setPin('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const paid = round2(rows.reduce((a, r) => a + (Number(r.amount) || 0), 0));
  const remaining = round2(math.total - paid);
  const change = round2(Math.max(0, paid - math.total));
  const cashPaid = rows.filter((r) => r.method === 'cash').reduce((a, r) => a + (Number(r.amount) || 0), 0);
  const overNonCash = change > cashPaid + 0.005;

  const needsPin = math.discount > 0 && !can(cashier.role, 'pos.discount') && math.discount > (settings.discount_limit_cashier || 0);

  const setRow = (i: number, patch: Partial<PayRow>) => setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const addSplit = () => setRows((prev) => [...prev, { method: 'pos', amount: remaining > 0 ? String(remaining) : '', reference: '' }]);

  const quick = (method: PaymentMethod) => setRows([{ method, amount: String(math.total), reference: '' }]);

  const submit = async () => {
    if (remaining > 0.005) return toast(`Still due: ${formatNaira(remaining)}.`, 'error');
    if (overNonCash) return toast('Non-cash payments cannot exceed the total. Change comes from cash only.', 'error');
    if (needsPin && pin.length < 4) return toast('Enter a manager PIN to approve this discount.', 'error');
    const payments: PaymentInput[] = rows
      .filter((r) => Number(r.amount) > 0)
      .map((r) => ({ method: r.method, amount: Number(r.amount), reference: r.reference.trim() || undefined }));
    await run(async () => {
      try { await onConfirm(payments, needsPin ? pin : undefined); } catch (e) { toast(e instanceof Error ? e.message : 'Payment failed.', 'error'); throw e; }
    });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Take payment"
      subtitle={patientName ? `Patient: ${patientName}` : 'Walk-in patient'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" size="lg" loading={busy} onClick={() => void submit()}>
            <Banknote size={17} /> Complete sale · {formatNaira(math.total)}
          </Button>
        </>
      }
    >
      <div className="stack">
        <div className="row wrap" style={{ gap: 7 }}>
          <Button size="sm" onClick={() => quick('cash')}><Banknote size={14} /> Cash</Button>
          <Button size="sm" onClick={() => quick('pos')}><CreditCard size={14} /> POS / Card</Button>
          <Button size="sm" onClick={() => quick('transfer')}><Landmark size={14} /> Transfer</Button>
          <Button size="sm" variant="success" onClick={addSplit}><Plus size={14} /> Split payment</Button>
        </div>

        {rows.some((r) => r.method === 'transfer') && (settings.shop_bank_name || settings.shop_bank_account_number) && (
          <div className="glass-thin" style={{ padding: '12px 14px' }}>
            <div className="small bold" style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}><Landmark size={14} /> Bank transfer details</div>
            {settings.shop_bank_name && <div className="summary-line"><span>Bank</span><span className="bold">{settings.shop_bank_name}</span></div>}
            {settings.shop_bank_account_name && <div className="summary-line"><span>Account name</span><span className="bold">{settings.shop_bank_account_name}</span></div>}
            {settings.shop_bank_account_number && <div className="summary-line"><span>Account number</span><span className="bold mono">{settings.shop_bank_account_number}</span></div>}
            <div className="muted small">Ask the patient to pay to this account, then enter the transfer reference.</div>
          </div>
        )}

        {rows.map((r, i) => (
          <div key={i} className="row" style={{ gap: 7 }}>
            <Select value={r.method} onChange={(e) => setRow(i, { method: e.target.value as PaymentMethod })} style={{ width: 132 }}>
              <option value="cash">Cash</option>
              <option value="pos">POS / Card</option>
              <option value="transfer">Bank Transfer</option>
            </Select>
            <Input type="number" min={0} placeholder="Amount" value={r.amount} onChange={(e) => setRow(i, { amount: e.target.value })} style={{ flex: 1 }} />
            {r.method !== 'cash' && <Input placeholder="Ref (optional)" value={r.reference} onChange={(e) => setRow(i, { reference: e.target.value })} style={{ flex: 1 }} />}
            {rows.length > 1 && <Button size="sm" variant="danger" title="Remove payment row" onClick={() => setRows((prev) => prev.filter((_, idx) => idx !== i))}><X size={14} /></Button>}
          </div>
        ))}

        <div className="glass-thin" style={{ padding: '12px 14px' }}>
          <div className="summary-line"><span>Total due</span><span className="bold">{formatNaira(math.total)}</span></div>
          <div className="summary-line"><span>Paid</span><span>{formatNaira(paid)}</span></div>
          {remaining > 0.005
            ? <div className="summary-line" style={{ color: 'var(--danger-ink)', fontWeight: 700 }}><span>Remaining</span><span>{formatNaira(remaining)}</span></div>
            : <div className="summary-line"><span>Change</span><span className="green">{formatNaira(change)}</span></div>}
        </div>

        {needsPin && (
          <Field label="Manager PIN (discount approval)">
            <PasswordInput inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} placeholder="••••" />
          </Field>
        )}
      </div>
    </Modal>
  );
}
