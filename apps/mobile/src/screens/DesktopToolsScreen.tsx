/**
 * Desktop features on the staff phone.
 * Shown to admin, manager, cashier and developer accounts. Every action runs on the admin
 * computer over the pharmacy Wi-Fi through the same RPC checks the desktop app uses, so
 * permissions, license checks and the database stay the same.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, Linking, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { useTheme, type AppTheme } from '../theme';
import { callDesktop, syncLanNow, type LanStatus } from '../lib/lan';

type Rec = Record<string, any>;

const ORDER_TYPES: Array<{ key: string; label: string }> = [
  { key: 'walk_in', label: 'Walk-in' }, { key: 'prescription', label: 'Prescription' }, { key: 'delivery', label: 'Delivery' },
];
const PAYMENTS: Array<{ key: string; label: string }> = [
  { key: 'cash', label: 'Cash' }, { key: 'pos', label: 'POS / Card' }, { key: 'transfer', label: 'Transfer' },
];
const ROLE_OPTIONS = ['admin', 'manager', 'cashier', 'storekeeper', 'pharmacist'];
const STOCK_AREAS = ['Dispensary', 'Retail Shelf', 'Cold Room', 'Store Room', 'Controlled Drugs'];
const REPORT_KINDS: Array<{ key: string; label: string }> = [
  { key: 'transactions', label: 'Transactions' }, { key: 'sales_summary', label: 'Sales summary' },
  { key: 'best_sellers', label: 'Best sellers' }, { key: 'by_payment', label: 'By payment' },
  { key: 'by_cashier', label: 'By cashier' }, { key: 'by_category', label: 'By category' },
  { key: 'inventory', label: 'Inventory' }, { key: 'expenses', label: 'Expenses' },
  { key: 'profit_loss', label: 'Profit & loss' }, { key: 'top_patients', label: 'Top patients' },
  { key: 'order_items', label: 'Order items' }, { key: 'least_sellers', label: 'Least sellers' },
];

function money(n: unknown): string {
  const v = Number(n ?? 0);
  return `₦${v.toLocaleString([], { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function when(iso: unknown): string {
  if (typeof iso !== 'string' || !iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString([], { day: '2-digit', month: 'short' }) + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
function todayKey(offset = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
function roleLabel(role: string): string {
  const map: Record<string, string> = { admin: 'Administrator', manager: 'Manager', cashier: 'Cashier', storekeeper: 'Storekeeper', pharmacist: 'Dispensing staff', dev: 'Developer' };
  return map[role] ?? role;
}

interface ToolProps {
  staff: { id: string; name: string; role: string };
  lan: LanStatus;
  onBack: () => void;
}

export default function DesktopToolsScreen({ staff, lan, lockedToLicense = false }: { staff: { id: string; name: string; role: string }; lan: LanStatus; lockedToLicense?: boolean }) {
  const { theme: t } = useTheme();
  const styles = useMemo(() => makeStyles(t), [t]);
  const [view, setView] = useState('');

  const tools: Array<{ key: string; label: string; desc: string; devOnly?: boolean }> = [
    { key: 'dashboard', label: 'Dashboard', desc: 'Today sales, counts, low stock and recent sales.' },
    { key: 'pos', label: 'Point of Sale', desc: 'Take orders and checkout with cash, card or transfer.' },
    { key: 'sales', label: 'Sales & receipts', desc: 'See sales, void or refund a sale with a manager PIN.' },
    { key: 'catalog', label: 'Drug catalog', desc: 'Add or remove categories and medicines.' },
    { key: 'patients', label: 'Patients', desc: 'Patient list, continuous treatment care plans, add and remove.' },
    { key: 'expenses', label: 'Expenses', desc: 'Record and view pharmacy expenses.' },
    { key: 'prescriptions', label: 'Prescriptions', desc: 'Add prescriptions and change their status.' },
    { key: 'stock', label: 'Stock manager', desc: 'Medicine batches, add items and stock in / out / waste.' },
    { key: 'shifts', label: 'Staff shifts', desc: 'Assign shifts and see attendance for the week.' },
    { key: 'chat', label: 'Team chat', desc: 'Send and read team messages.' },
    { key: 'staff', label: 'Staff & devices', desc: 'Staff accounts, roles and linked devices.' },
    { key: 'reports', label: 'Reports', desc: 'Run sales, stock, expense and profit reports.' },
    { key: 'settings', label: 'Pharmacy settings', desc: 'Pharmacy name, VAT, phone and address.' },
    { key: 'license', label: 'License', desc: 'License status, renewal code and online payment.' },
    { key: 'developer', label: 'Developer tools', desc: 'SQL console and override tools.', devOnly: true },
  ];
  // Admin and manager share the same rights. The developer also gets these tools.
  const canUse = staff.role === 'admin' || staff.role === 'manager' || staff.role === 'dev';
  const shown = tools.filter((x) => !x.devOnly || staff.role === 'dev');

  if (!canUse) {
    return <View style={styles.center}><Text style={styles.muted}>This account role does not have desktop tools.</Text></View>;
  }

  if (lockedToLicense) {
    return (
      <View style={{ flex: 1 }}>
        <View style={styles.subHead}>
          <View style={{ width: 62 }} />
          <Text style={styles.subTitle}>License</Text>
          <View style={{ width: 62 }} />
        </View>
        <LicenseTool staff={staff} lan={lan} onBack={() => {}} />
      </View>
    );
  }

  if (!view) {
    return (
      <ScrollView contentContainerStyle={styles.wrap}>
        {!lan.online && (
          <View style={styles.warnCard}>
            <Text style={styles.warnTitle}>Admin computer not connected</Text>
            <Text style={styles.warnText}>Desktop tools run on the admin computer. Connect this phone to the pharmacy Wi-Fi and wait for the sync. You can still browse the list.</Text>
          </View>
        )}
        <Text style={styles.source}>Signed in as {staff.name} · {roleLabel(staff.role)}. All desktop features below use the same data and role permissions as the desktop app.</Text>
        {shown.map((tool) => (
          <Pressable key={tool.key} style={styles.toolRow} onPress={() => setView(tool.key)}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.rowTitle}>{tool.label}</Text>
              <Text style={styles.rowMeta}>{tool.desc}</Text>
            </View>
            <Text style={styles.chev}>›</Text>
          </Pressable>
        ))}
      </ScrollView>
    );
  }

  const back = () => setView('');
  const props: ToolProps = { staff, lan, onBack: back };
  const title = tools.find((x) => x.key === view)?.label ?? view;

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.subHead}>
        <Pressable style={styles.backBtn} onPress={back}><Text style={styles.backText}>‹ Back</Text></Pressable>
        <Text style={styles.subTitle}>{title}</Text>
        <View style={{ width: 62 }} />
      </View>
      {view === 'dashboard' && <DashboardTool {...props} />}
      {view === 'pos' && <PosTool {...props} />}
      {view === 'sales' && <SalesTool {...props} />}
      {view === 'catalog' && <MenuTool {...props} />}
      {view === 'patients' && <PatientsTool {...props} />}
      {view === 'expenses' && <ExpensesTool {...props} />}
      {view === 'prescriptions' && <PrescriptionsTool {...props} />}
      {view === 'stock' && <StockTool {...props} />}
      {view === 'shifts' && <ShiftsTool {...props} />}
      {view === 'chat' && <ChatTool {...props} />}
      {view === 'staff' && <StaffTool {...props} />}
      {view === 'reports' && <ReportsTool {...props} />}
      {view === 'settings' && <SettingsTool {...props} />}
      {view === 'license' && <LicenseTool {...props} />}
      {view === 'developer' && <DeveloperTool {...props} />}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

function useLoad<T>(loader: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await loader());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load this page.');
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { void load(); }, [load]);
  return { data, loading, error, reload: load, setError };
}

function Body({ loading, error, children, t }: { loading: boolean; error: string | null; children: React.ReactNode; t: AppTheme }) {
  if (loading) return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={t.accent} /></View>;
  return (
    <ScrollView contentContainerStyle={{ padding: 14, paddingBottom: 30, gap: 10 }}>
      {error && <View style={{ backgroundColor: `${t.danger}18`, borderRadius: 16, padding: 12, borderWidth: 1, borderColor: `${t.danger}55` }}><Text style={{ color: t.danger, fontSize: 12.5, fontWeight: '700' }}>{error}</Text></View>}
      {children}
    </ScrollView>
  );
}

function useToolStyles() {
  const { theme: t } = useTheme();
  const styles = useMemo(() => makeStyles(t), [t]);
  return { t, styles };
}

function Field({ label, value, onChange, placeholder, keyboard, secure, multiline }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; keyboard?: 'numeric' | 'decimal-pad' | 'default'; secure?: boolean; multiline?: boolean;
}) {
  const { t, styles } = useToolStyles();
  const [show, setShow] = useState(false);
  return (
    <View style={{ gap: 4 }}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.secureRow}>
        <TextInput
          style={[styles.input, styles.secureInput, multiline && { minHeight: 76, textAlignVertical: 'top' }]}
          value={value}
          onChangeText={onChange}
          placeholder={placeholder}
          placeholderTextColor={t.ink3}
          keyboardType={keyboard === 'numeric' ? 'number-pad' : keyboard === 'decimal-pad' ? 'decimal-pad' : 'default'}
          secureTextEntry={Boolean(secure) && !show}
          multiline={multiline}
          autoCapitalize="none"
        />
        {secure && (
          <Pressable style={styles.eyeBtn} onPress={() => setShow((v) => !v)} accessibilityLabel={show ? 'Hide password' : 'Show password'}>
            <Text style={styles.eyeText}>{show ? 'Hide' : 'Show'}</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

function Btn({ label, onPress, tone, busy, small }: { label: string; onPress: () => void; tone?: 'primary' | 'success' | 'danger' | 'ghost'; busy?: boolean; small?: boolean }) {
  const { t, styles } = useToolStyles();
  const bg = tone === 'success' ? t.mint : tone === 'danger' ? 'transparent' : tone === 'ghost' ? t.surface : t.accent;
  const border = tone === 'danger' ? t.danger : tone === 'ghost' ? t.border : bg;
  const color = tone === 'danger' ? t.danger : tone === 'ghost' ? t.ink2 : tone === 'success' ? '#fff' : t.onAccent;
  return (
    <Pressable style={[styles.btn, small && styles.btnSmall, { backgroundColor: bg, borderColor: border }, busy && { opacity: 0.6 }]} disabled={busy} onPress={onPress}>
      {busy ? <ActivityIndicator color={color} size="small" /> : <Text style={[styles.btnText, small && { fontSize: 12 }, { color }]}>{label}</Text>}
    </Pressable>
  );
}

function Chips({ options, value, onChange }: { options: Array<{ key: string; label: string }>; value: string; onChange: (v: string) => void }) {
  const { styles } = useToolStyles();
  return (
    <View style={styles.chips}>
      {options.map((o) => (
        <Pressable key={o.key} style={[styles.chip, value === o.key && styles.chipOn]} onPress={() => onChange(o.key)}>
          <Text style={[styles.chipText, value === o.key && styles.chipTextOn]}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

function DashboardTool(_: ToolProps) {
  const { styles } = useToolStyles();
  const { data, loading, error } = useLoad<Rec>(() => callDesktop('dashboard.summary'));
  const d = data ?? {};
  const today = d.today ?? {};
  const counts = d.counts ?? {};
  return (
    <Body loading={loading} error={error} t={useTheme().theme}>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Today</Text>
        <Text style={styles.big}>{money(today.total)}</Text>
        <Text style={styles.rowMeta}>{Number(today.orders ?? 0)} orders · average {money(today.avgTicket)}</Text>
        {d.kind === 'cashier' && <Text style={styles.rowMeta}>Cash {money(today.cashSales)} · Other {money(today.nonCashSales)}</Text>}
      </View>
      {d.kind === 'business' && (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Overview</Text>
          <Text style={styles.rowMeta}>Patients {counts.patients ?? 0} · Continuous treatment {counts.continuousPatients ?? 0} · Products {counts.products ?? 0}</Text>
          <Text style={styles.rowMeta}>Awaiting dispensing {Number(d.kot?.pending ?? 0) + Number(d.kot?.preparing ?? 0)} · Prescriptions pending {d.prescriptions?.pending ?? 0} · Low stock {counts.lowStock ?? 0}</Text>
          {(d.lowStockItems ?? []).slice(0, 8).map((it: Rec) => (
            <Text key={it.id} style={styles.rowMeta}>• {it.name}: {it.qty} {it.unit} left</Text>
          ))}
        </View>
      )}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Recent sales</Text>
        {(d.recentSales ?? []).length === 0 && <Text style={styles.muted}>No sales yet.</Text>}
        {(d.recentSales ?? []).slice(0, 12).map((s: Rec) => (
          <View key={s.id} style={styles.lineRow}>
            <View style={{ flex: 1 }}><Text style={styles.rowTitle}>{s.receipt_no}</Text><Text style={styles.rowMeta}>{s.cashier_name ?? ''} · {when(s.created_at)}</Text></View>
            <Text style={styles.rowTitle}>{money(s.total)}</Text>
          </View>
        ))}
      </View>
    </Body>
  );
}

// ---------------------------------------------------------------------------
// POS
// ---------------------------------------------------------------------------

function PosTool(_: ToolProps) {
  const { styles } = useToolStyles();
  const { data, loading, error, reload, setError } = useLoad<{ catalog: Rec; prescriptions: Rec[]; settings: Rec }>(async () => {
    const [catalog, prescriptions, settings] = await Promise.all([
      callDesktop<Rec>('catalog.list'), callDesktop<Rec[]>('prescriptions.list'), callDesktop<Rec>('settings.get'),
    ]);
    return { catalog, prescriptions, settings };
  });
  const [cart, setCart] = useState<Array<{ productId: string; name: string; size?: string; price: number; qty: number }>>([]);
  const [orderType, setOrderType] = useState('walk_in');
  const [tableId, setTableId] = useState('');
  const [payment, setPayment] = useState('cash');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [quote, setQuote] = useState<Rec | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [productQuery, setProductQuery] = useState('');
  const [receipt, setReceipt] = useState<Rec | null>(null);

  const products: Rec[] = data?.catalog.products ?? [];
  const categories: Rec[] = data?.catalog.categories ?? [];
  const prescriptions: Rec[] = data?.prescriptions ?? [];
  const settings: Rec = data?.settings ?? {};

  const priceOf = (p: Rec, size?: string): number => {
    if (size) {
      try {
        const sizes = JSON.parse(String(p.sizes_json ?? '[]')) as Array<{ name: string; price: number }>;
        const hit = sizes.find((x) => x.name === size);
        if (hit) return Number(hit.price);
      } catch { /* ignore */ }
    }
    return Number(p.is_special && p.special_price ? p.special_price : p.price) || 0;
  };
  const add = (p: Rec, size?: string) => {
    setCart((list) => {
      const i = list.findIndex((x) => x.productId === p.id && x.size === size);
      if (i >= 0) return list.map((x, idx) => (idx === i ? { ...x, qty: Number((x.qty + 1).toFixed(2)) } : x));
      return [...list, { productId: p.id, name: p.name, size, price: priceOf(p, size), qty: 1 }];
    });
  };
  const bump = (i: number, delta: number) => {
    setCart((list) => list.map((x, idx) => (idx === i ? { ...x, qty: x.qty + delta } : x)).filter((x) => x.qty > 0));
  };
  // The desktop calculates the total (VAT-inclusive prices, specials, sizes and stock rules).
  useEffect(() => {
    if (cart.length === 0) {
      setQuote(null);
      setQuoting(false);
      return;
    }
    let alive = true;
    setQuoting(true);
    const lines = cart.map((x) => ({ productId: x.productId, size: x.size, qty: x.qty }));
    callDesktop<Rec>('sales.quote', {
      lines, orderType, tableId: orderType === 'prescription' && tableId ? tableId : null, patientId: null, deliveryFee: 0,
    })
      .then((q) => { if (alive) { setQuote(q); setError(null); } })
      .catch((e) => { if (alive) { setQuote(null); setError(e instanceof Error ? e.message : 'Could not calculate the total.'); } })
      .finally(() => { if (alive) setQuoting(false); });
    return () => { alive = false; };
  }, [cart, orderType, tableId]);

  const total = Number(quote?.total ?? 0);

  const checkout = async () => {
    if (cart.length === 0) return setError('Add at least one product to the cart.');
    if (quoting) return setError('Wait for the desktop to calculate the total.');
    if (!quote) return setError('The desktop total is not ready yet. Try again.');
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await callDesktop<Rec>('sales.checkout', {
        lines: cart.map((x) => ({ productId: x.productId, size: x.size, qty: x.qty })),
        orderType,
        tableId: orderType === 'prescription' && tableId ? tableId : null,
        patientId: null,
        payments: [{ method: payment, amount: total }],
        sendToDispensing: true,
      });
      setMessage(`Sale ${res.sale?.receipt_no ?? ''} saved. Total ${money(res.sale?.total)}.${res.change ? ` Change ${money(res.change)}.` : ''}`);
      try { const detail = await callDesktop<Rec>('sales.get', { id: res.sale.id }); setReceipt(detail); } catch { setReceipt(null); }
      setCart([]);
      setQuote(null);
      void reload();
      void syncLanNow();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Checkout failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Body loading={loading} error={error} t={useTheme().theme}>
      {message && <View style={styles.okBox}><Text style={styles.okText}>{message}</Text></View>}
      {receipt && (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Receipt {receipt.sale?.receipt_no}</Text>
          <Text style={styles.rowMeta}>Total {money(receipt.sale?.total)} · {receipt.sale?.status}</Text>
          {(receipt.items ?? []).map((it: Rec) => (
            <Text key={it.id} style={styles.rowMeta}>{it.name}{it.size ? ` (${it.size})` : ''} · {it.qty} × {money(it.unit_price)} = {money(it.total)}</Text>
          ))}
          <View style={styles.rowBtns}>
            <Btn label="Print / Share" tone="primary" small onPress={async () => {
              const lines = (receipt.items ?? []).map((it: Rec) => `${it.name}${it.size ? ` (${it.size})` : ''}  ${it.qty} x ${money(it.unit_price)} = ${money(it.total)}`);
              const text = `Receipt ${receipt.sale?.receipt_no}\nTotal ${money(receipt.sale?.total)}\n\n` + lines.join('\n');
              try { await Share.share({ message: text, title: `Receipt ${receipt.sale?.receipt_no}` }); } catch { /* ignore */ }
            }} />
            <Btn label="Close" tone="ghost" small onPress={() => setReceipt(null)} />
          </View>
        </View>
      )}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Cart · {cart.length === 0 ? money(0) : quoting ? 'Calculating…' : quote ? money(total) : '—'}</Text>
        {quote && cart.length > 0 && (
          <Text style={styles.rowMeta}>Subtotal {money(quote.subtotal)} · Discount {money(quote.discount)} · VAT {money(quote.vat)}</Text>
        )}
        {cart.length === 0 && <Text style={styles.muted}>Tap a product below to add it.</Text>}
        {cart.map((x, i) => (
          <View key={`${x.productId}-${x.size ?? ''}`} style={styles.lineRow}>
            <View style={{ flex: 1 }}><Text style={styles.rowTitle}>{x.name}{x.size ? ` (${x.size})` : ''}</Text><Text style={styles.rowMeta}>{money(x.price)} each</Text></View>
            <Pressable style={styles.qtyBtn} onPress={() => bump(i, -1)}><Text style={styles.qtyBtnText}>−</Text></Pressable>
            <Text style={styles.qtyVal}>{x.qty}</Text>
            <Pressable style={styles.qtyBtn} onPress={() => bump(i, 1)}><Text style={styles.qtyBtnText}>+</Text></Pressable>
          </View>
        ))}
        <Text style={styles.label}>Order type</Text>
        <Chips options={ORDER_TYPES} value={orderType} onChange={(v) => { setOrderType(v); if (v !== 'prescription') setTableId(''); }} />
        {orderType === 'prescription' && (
          <>
            <Text style={styles.label}>Choose prescription to dispense (required)</Text>
            {prescriptions.filter((x) => x.status === 'pending' || x.status === 'dispensing').length === 0 && <Text style={styles.muted}>No open prescriptions. Add one in Prescriptions first.</Text>}
            <Chips options={prescriptions.filter((x) => x.status === 'pending' || x.status === 'dispensing').map((x) => ({ key: String(x.id), label: `${x.rx_no} · ${x.patient_name} · ${x.doctor_name || 'No prescriber'}` }))} value={tableId} onChange={setTableId} />
          </>
        )}
        <Text style={styles.label}>Payment</Text>
        <Chips options={PAYMENTS} value={payment} onChange={setPayment} />
        <Btn label={quoting && cart.length > 0 ? 'Calculating total…' : 'Charge & save sale'} tone="success" busy={busy} onPress={() => void checkout()} />
      </View>
      <View style={styles.card}>
        <Field label="Search products" value={productQuery} onChange={setProductQuery} placeholder="Type part of the name…" />
      </View>
      {categories.map((c: Rec) => {
        const q = productQuery.trim().toLowerCase();
        const list = products.filter((p) => p.category_id === c.id && p.available !== 0 && (!q || String(p.name).toLowerCase().includes(q)));
        if (list.length === 0) return null;
        return (
          <View key={c.id} style={styles.card}>
            <Text style={styles.cardTitle}>{c.name}</Text>
            <View style={styles.chips}>
              {list.map((p) => (
                <Pressable key={p.id} style={styles.chip} onPress={() => add(p)}>
                  <Text style={styles.chipText}>{p.name} · {money(priceOf(p))}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        );
      })}
    </Body>
  );
}

/** Phone Point of Sale tab: same desktop checkout rules over Wi-Fi. */
export function PosScreen({ staff, lan }: { staff: { id: string; name: string; role: string }; lan: LanStatus }) {
  return <PosTool staff={staff} lan={lan} onBack={() => {}} />;
}

// ---------------------------------------------------------------------------
// Sales
// ---------------------------------------------------------------------------

function SalesTool(_: ToolProps) {
  const { styles } = useToolStyles();
  const { data, loading, error, reload, setError } = useLoad<Rec[]>(() => callDesktop('sales.list', {}));
  const [saleId, setSaleId] = useState('');
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [detail, setDetail] = useState<Rec | null>(null);
  const act = async (kind: 'voidSale' | 'refund') => {
    if (!saleId) return setError('Choose a sale first.');
    if (!reason.trim() || !/^\d{4,6}$/.test(pin)) return setError('Enter the reason and a 4 to 6 digit manager PIN.');
    setBusy(true); setError(null); setMessage(null);
    try {
      await callDesktop(`sales.${kind}`, { id: saleId, reason: reason.trim(), pin });
      setMessage(kind === 'refund' ? 'Sale refunded.' : 'Sale voided.');
      setSaleId(''); setReason(''); setPin('');
      await reload();
    } catch (e) { setError(e instanceof Error ? e.message : 'Action failed.'); } finally { setBusy(false); }
  };
  return (
    <Body loading={loading} error={error} t={useTheme().theme}>
      {message && <View style={styles.okBox}><Text style={styles.okText}>{message}</Text></View>}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Void or refund</Text>
        <Text style={styles.rowMeta}>Tap a sale below to select it, then enter a reason and a manager PIN.</Text>
        <Field label="Selected sale" value={saleId} onChange={setSaleId} placeholder="Tap a sale in the list" />
        <Field label="Reason" value={reason} onChange={setReason} placeholder="e.g. Wrong order" />
        <Field label="Manager PIN" value={pin} onChange={(v) => setPin(v.replace(/\D/g, ''))} keyboard="numeric" secure />
        <View style={styles.rowBtns}>
          <Btn label="Void sale" tone="danger" small busy={busy} onPress={() => void act('voidSale')} />
          <Btn label="Refund sale" tone="primary" small busy={busy} onPress={() => void act('refund')} />
        </View>
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Recent sales</Text>
        {(data ?? []).length === 0 && <Text style={styles.muted}>No sales yet.</Text>}
        {(data ?? []).slice(0, 60).map((s) => (
          <View key={s.id} style={[styles.lineRow, saleId === s.id && styles.rowOn]}>
            <Pressable style={{ flex: 1 }} onPress={() => setSaleId(s.id)}>
              <Text style={styles.rowTitle}>{s.receipt_no}</Text>
              <Text style={styles.rowMeta}>{s.patient_name ?? 'Walk-in'} · {s.cashier_name} · {when(s.created_at)} · {s.status}</Text>
            </Pressable>
            <Text style={styles.rowTitle}>{money(s.total)}</Text>
            <View style={{ flexDirection: 'row', gap: 6, marginLeft: 8 }}>
              <Btn label="Details" tone="ghost" small onPress={async () => {
                try { setDetail(await callDesktop<Rec>('sales.get', { id: s.id })); } catch (e) { setError(e instanceof Error ? e.message : 'Could not load sale.'); }
              }} />
              <Btn label="Print" tone="primary" small onPress={async () => {
                try {
                  const d = await callDesktop<Rec>('sales.get', { id: s.id });
                  const lines = (d.items ?? []).map((it: Rec) => `${it.name}${it.size ? ` (${it.size})` : ''}  ${it.qty} x ${money(it.unit_price)} = ${money(it.total)}`);
                  const text = `Receipt ${d.sale?.receipt_no}\nTotal ${money(d.sale?.total)}\n\n` + lines.join('\n');
                  await Share.share({ message: text, title: `Receipt ${d.sale?.receipt_no}` });
                } catch (e) { setError(e instanceof Error ? e.message : 'Could not load receipt.'); }
              }} />
            </View>
          </View>
        ))}
        {detail && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Sale details · {detail.sale?.receipt_no}</Text>
            {(detail.items ?? []).map((it: Rec) => (
              <Text key={it.id} style={styles.rowMeta}>{it.name}{it.size ? ` (${it.size})` : ''} · {it.qty} × {money(it.unit_price)} = {money(it.total)}</Text>
            ))}
            <Text style={styles.rowTitle}>Total {money(detail.sale?.total)}</Text>
            <Btn label="Close" tone="ghost" small onPress={() => setDetail(null)} />
          </View>
        )}
      </View>
    </Body>
  );
}

// ---------------------------------------------------------------------------
// Menu
// ---------------------------------------------------------------------------

function MenuTool(_: ToolProps) {
  const { styles } = useToolStyles();
  const { data, loading, error, reload, setError } = useLoad<Rec>(() => callDesktop('catalog.list'));
  const [catName, setCatName] = useState('');
  const [editingProductId, setEditingProductId] = useState('');
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [cost, setCost] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const categories: Rec[] = data?.categories ?? [];
  const products: Rec[] = data?.products ?? [];

  const addCategory = async () => {
    if (!catName.trim()) return setError('Enter a category name.');
    setBusy(true); setError(null);
    try { await callDesktop('catalog.saveCategory', { name: catName.trim(), color: '#059669', sort: categories.length }); setCatName(''); setMessage('Category saved.'); await reload(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not save category.'); } finally { setBusy(false); }
  };
  const addProduct = async () => {
    if (!name.trim() || !Number.isFinite(Number(price)) || Number(price) <= 0) return setError('Enter a product name and price.');
    setBusy(true); setError(null);
    try {
      await callDesktop('catalog.saveProduct', {
        id: editingProductId || undefined,
        name: name.trim(), categoryId: categoryId || categories[0]?.id || null, sku: '', price: Number(price), cost: Number(cost) || 0,
        sizes: [], image: '', available: true, isSpecial: false, specialPrice: null, stockItemId: null,
      });
      setName(''); setPrice(''); setCost(''); setEditingProductId(''); setMessage('Product saved.'); await reload();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save product.'); } finally { setBusy(false); }
  };
  const removeProduct = async (id: string) => {
    setBusy(true); setError(null);
    try { await callDesktop('catalog.deleteProduct', { id }); await reload(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not remove product.'); } finally { setBusy(false); }
  };
  const removeCategory = async (id: string) => {
    setBusy(true); setError(null);
    try { await callDesktop('catalog.deleteCategory', { id }); await reload(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not remove category.'); } finally { setBusy(false); }
  };
  const editProduct = (p: Rec) => {
    setEditingProductId(String(p.id));
    setName(String(p.name ?? ''));
    setPrice(String(p.price ?? ''));
    setCost(String(p.cost ?? ''));
    setCategoryId(String(p.category_id ?? ''));
  };
  return (
    <Body loading={loading} error={error} t={useTheme().theme}>
      {message && <View style={styles.okBox}><Text style={styles.okText}>{message}</Text></View>}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Add category</Text>
        <Field label="Category name" value={catName} onChange={setCatName} placeholder="e.g. Dermatology" />
        <Btn label="Save category" tone="success" busy={busy} onPress={() => void addCategory()} />
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>{editingProductId ? 'Edit medicine' : 'Add medicine'}</Text>
        <Field label="Medicine name" value={name} onChange={setName} />
        <View style={styles.twoCols}>
          <View style={{ flex: 1 }}><Field label="Price" value={price} onChange={setPrice} keyboard="decimal-pad" /></View>
          <View style={{ flex: 1 }}><Field label="Cost" value={cost} onChange={setCost} keyboard="decimal-pad" /></View>
        </View>
        <Text style={styles.label}>Category</Text>
        <Chips options={categories.map((c) => ({ key: String(c.id), label: String(c.name) }))} value={categoryId || String(categories[0]?.id ?? '')} onChange={setCategoryId} />
        <Btn label={editingProductId ? 'Update product' : 'Save product'} tone="success" busy={busy} onPress={() => void addProduct()} />
        {editingProductId && <Btn label="Cancel edit" tone="ghost" small busy={busy} onPress={() => { setEditingProductId(''); setName(''); setPrice(''); setCost(''); }} />}
      </View>
      {categories.map((c) => (
        <View key={c.id} style={styles.card}>
          <View style={styles.lineRow}>
            <Text style={styles.cardTitle}>{c.name}</Text>
            <Btn label="Remove category" tone="danger" small busy={busy} onPress={() => void removeCategory(String(c.id))} />
          </View>
          {products.filter((p) => p.category_id === c.id).map((p) => (
            <View key={p.id} style={styles.lineRow}>
              <View style={{ flex: 1 }}><Text style={styles.rowTitle}>{p.name}</Text><Text style={styles.rowMeta}>{money(p.price)} · cost {money(p.cost)}</Text></View>
              <Btn label="Edit" tone="primary" small busy={busy} onPress={() => void editProduct(p)} />
              <Btn label="Remove" tone="danger" small busy={busy} onPress={() => void removeProduct(String(p.id))} />
            </View>
          ))}
          {products.filter((p) => p.category_id === c.id).length === 0 && <Text style={styles.muted}>No products in this category.</Text>}
        </View>
      ))}
    </Body>
  );
}

// ---------------------------------------------------------------------------
// Patients
// ---------------------------------------------------------------------------

function PatientsTool(_: ToolProps) {
  const { styles } = useToolStyles();
  const { data, loading, error, reload, setError } = useLoad<Rec[]>(() => callDesktop('patients.list', {}));
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [careType, setCareType] = useState('outpatient');
  const [diagnosis, setDiagnosis] = useState('');
  const [doctorName, setDoctorName] = useState('');
  const [treatmentPlan, setTreatmentPlan] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const add = async () => {
    if (!name.trim()) return setError('Enter the patient name.');
    setBusy(true); setError(null);
    try {
      await callDesktop('patients.save', {
        name: name.trim(), phone: phone.trim(), careType, diagnosis: diagnosis.trim(), doctorName: doctorName.trim(), treatmentPlan: treatmentPlan.trim(),
      });
      setName(''); setPhone(''); setDiagnosis(''); setDoctorName(''); setTreatmentPlan(''); setCareType('outpatient'); setMessage('Patient saved.'); await reload();
    }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not save patient.'); } finally { setBusy(false); }
  };
  const remove = async (id: string) => {
    setBusy(true); setError(null);
    try { await callDesktop('patients.delete', { id }); await reload(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not remove patient.'); } finally { setBusy(false); }
  };
  return (
    <Body loading={loading} error={error} t={useTheme().theme}>
      {message && <View style={styles.okBox}><Text style={styles.okText}>{message}</Text></View>}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Add patient</Text>
        <Field label="Name" value={name} onChange={setName} />
        <Field label="Phone" value={phone} onChange={setPhone} keyboard="numeric" />
        <Text style={styles.label}>Care type</Text>
        <Chips options={[{ key: 'outpatient', label: 'Outpatient' }, { key: 'continuous', label: 'Continuous treatment' }]} value={careType} onChange={setCareType} />
        {careType === 'continuous' && (
          <>
            <Field label="Diagnosis / condition" value={diagnosis} onChange={setDiagnosis} placeholder="e.g. Type 2 Diabetes" />
            <Field label="Prescribing doctor" value={doctorName} onChange={setDoctorName} placeholder="e.g. Dr. A. Adeyemi" />
            <Field label="Continuous treatment plan" value={treatmentPlan} onChange={setTreatmentPlan} placeholder="e.g. Metformin 500mg twice daily, review every 90 days" />
          </>
        )}
        <Btn label="Save patient" tone="success" busy={busy} onPress={() => void add()} />
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Patients · {(data ?? []).length}</Text>
        {(data ?? []).map((c) => (
          <View key={c.id} style={styles.lineRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle}>{c.name}</Text>
              <Text style={styles.rowMeta}>{c.code} · {c.phone || 'no phone'} · {c.care_type === 'continuous' ? 'continuous treatment' : 'outpatient'}</Text>
              {c.care_type === 'continuous' && <Text style={styles.rowMeta}>{[c.diagnosis, c.doctor_name, c.treatment_plan].filter(Boolean).join(' · ') || 'Care plan on file'}</Text>}
            </View>
            <Btn label="Remove" tone="danger" small busy={busy} onPress={() => void remove(String(c.id))} />
          </View>
        ))}
      </View>
    </Body>
  );
}

// ---------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------

function ExpensesTool(_: ToolProps) {
  const { styles } = useToolStyles();
  const { data, loading, error, reload, setError } = useLoad<Rec[]>(() => callDesktop('expenses.list', {}));
  const [category, setCategory] = useState('');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('cash');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const add = async () => {
    if (!category.trim() || !Number.isFinite(Number(amount)) || Number(amount) <= 0) return setError('Enter a category and an amount greater than zero.');
    setBusy(true); setError(null);
    try {
      await callDesktop('expenses.save', { category: category.trim(), description: description.trim(), amount: Number(amount), method, date: todayKey() });
      setCategory(''); setDescription(''); setAmount(''); setMessage('Expense saved.'); await reload();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save expense.'); } finally { setBusy(false); }
  };
  const remove = async (id: string) => {
    setBusy(true); setError(null);
    try { await callDesktop('expenses.delete', { id }); await reload(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not remove expense.'); } finally { setBusy(false); }
  };
  return (
    <Body loading={loading} error={error} t={useTheme().theme}>
      {message && <View style={styles.okBox}><Text style={styles.okText}>{message}</Text></View>}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Record expense</Text>
        <Field label="Category" value={category} onChange={setCategory} placeholder="e.g. Gas, Market" />
        <Field label="Description" value={description} onChange={setDescription} />
        <Field label="Amount" value={amount} onChange={setAmount} keyboard="decimal-pad" />
        <Text style={styles.label}>Method</Text>
        <Chips options={PAYMENTS} value={method} onChange={setMethod} />
        <Btn label="Save expense" tone="success" busy={busy} onPress={() => void add()} />
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Recent expenses</Text>
        {(data ?? []).length === 0 && <Text style={styles.muted}>No expenses yet.</Text>}
        {(data ?? []).slice(0, 60).map((e) => (
          <View key={e.id} style={styles.lineRow}>
            <View style={{ flex: 1 }}><Text style={styles.rowTitle}>{e.category} · {money(e.amount)}</Text><Text style={styles.rowMeta}>{e.description || '—'} · {e.method} · {e.date}</Text></View>
            <Btn label="Remove" tone="danger" small busy={busy} onPress={() => void remove(String(e.id))} />
          </View>
        ))}
      </View>
    </Body>
  );
}

// ---------------------------------------------------------------------------
// Prescriptions
// ---------------------------------------------------------------------------

function PrescriptionsTool(_: ToolProps) {
  const { t, styles } = useToolStyles();
  const { data, loading, error, reload, setError } = useLoad<Rec[]>(() => callDesktop('prescriptions.list'));
  const { data: patients } = useLoad<Rec[]>(() => callDesktop('patients.list', {}));
  const [rxNo, setRxNo] = useState('');
  const [patientId, setPatientId] = useState('');
  const [patientName, setPatientName] = useState('');
  const [doctorName, setDoctorName] = useState('');
  const [diagnosis, setDiagnosis] = useState('');
  const [priority, setPriority] = useState('normal');
  const [refills, setRefills] = useState('0');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const add = async () => {
    if (!rxNo.trim()) return setError('Enter the prescription number.');
    if (!patientName.trim()) return setError('Enter the patient name.');
    if (!doctorName.trim()) return setError('Enter the prescribing doctor.');
    if (!note.trim()) return setError('Enter the prescribed medicines and directions.');
    setBusy(true); setError(null);
    try {
      await callDesktop('prescriptions.save', {
        rxNo: rxNo.trim(), patientId: patientId || null, patientName: patientName.trim(), doctorName: doctorName.trim(),
        diagnosis: diagnosis.trim(), priority, refills: Number(refills) || 0, status: 'pending', note: note.trim(),
      });
      setRxNo(''); setPatientId(''); setPatientName(''); setDoctorName(''); setDiagnosis(''); setPriority('normal'); setRefills('0'); setNote(''); await reload(); void syncLanNow();
    }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not save prescription.'); } finally { setBusy(false); }
  };
  const setStatus = async (id: string, status: string) => {
    setBusy(true); setError(null);
    try { await callDesktop('prescriptions.setStatus', { id, status }); await reload(); void syncLanNow(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not change prescription.'); } finally { setBusy(false); }
  };
  const remove = async (id: string) => {
    setBusy(true); setError(null);
    try { await callDesktop('prescriptions.delete', { id }); await reload(); void syncLanNow(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not remove prescription.'); } finally { setBusy(false); }
  };
  return (
    <Body loading={loading} error={error} t={useTheme().theme}>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Add prescription</Text>
        <Field label="Prescription number (Rx)" value={rxNo} onChange={setRxNo} placeholder="RX-2601-0001" />
        {(patients ?? []).length > 0 && (
          <>
            <Text style={styles.label}>Registered patient (optional)</Text>
            <Chips options={[{ key: '', label: 'Not linked' }, ...(patients ?? []).map((c) => ({ key: String(c.id), label: `${c.name}${c.care_type === 'continuous' ? ' · continuous' : ''}` }))]} value={patientId} onChange={(v) => { setPatientId(v); const p = (patients ?? []).find((c) => String(c.id) === v); if (p) setPatientName(String(p.name)); }} />
          </>
        )}
        <Field label="Patient name" value={patientName} onChange={setPatientName} />
        <Field label="Prescribing doctor (required)" value={doctorName} onChange={setDoctorName} placeholder="e.g. Dr. A. Adeyemi" />
        <Field label="Diagnosis / indication" value={diagnosis} onChange={setDiagnosis} />
        <Text style={styles.label}>Priority</Text>
        <Chips options={[{ key: 'normal', label: 'Normal' }, { key: 'urgent', label: 'Urgent' }]} value={priority} onChange={setPriority} />
        <Field label="Refills allowed" value={refills} onChange={setRefills} keyboard="numeric" />
        <Field label="Prescribed medicines and directions (required)" value={note} onChange={setNote} multiline />
        <Btn label="Save prescription" tone="success" busy={busy} onPress={() => void add()} />
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Prescriptions · {(data ?? []).length}</Text>
        {(data ?? []).map((tb) => (
          <View key={tb.id} style={{ paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.inputBorder }}>
            <View style={styles.lineRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle}>{tb.rx_no} · {tb.patient_name}{tb.priority === 'urgent' ? ' · URGENT' : ''}</Text>
                <Text style={styles.rowMeta}>Prescriber: {tb.doctor_name || '—'}{tb.diagnosis ? ` · Diagnosis: ${tb.diagnosis}` : ''}{Number(tb.refills) > 0 ? ` · Refills: ${tb.refills}` : ''}</Text>
                <Text style={styles.rowMeta}>{tb.note || '—'}</Text>
                {tb.status === 'dispensed' && tb.dispensed_at ? <Text style={styles.rowMeta}>Dispensed {when(tb.dispensed_at)}{tb.dispensed_by ? ` by ${tb.dispensed_by}` : ''}</Text> : null}
              </View>
              <Btn label="Remove" tone="danger" small busy={busy} onPress={() => void remove(String(tb.id))} />
            </View>
            <Chips options={[{ key: 'pending', label: 'Pending' }, { key: 'dispensing', label: 'Dispensing' }, { key: 'dispensed', label: 'Dispensed' }, { key: 'cancelled', label: 'Cancelled' }]} value={String(tb.status)} onChange={(v) => void setStatus(String(tb.id), v)} />
          </View>
        ))}
      </View>
    </Body>
  );
}

// ---------------------------------------------------------------------------
// Stock manager
// ---------------------------------------------------------------------------

function StockTool(_: ToolProps) {
  const { styles } = useToolStyles();
  const { data, loading, error, reload, setError } = useLoad<Rec>(() => callDesktop('inventory.list'));
  const [itemId, setItemId] = useState('');
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState('');
  const [type, setType] = useState('in');
  const [area, setArea] = useState('Dispensary');
  const [newName, setNewName] = useState('');
  const [newUnit, setNewUnit] = useState('pack');
  const [newQty, setNewQty] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const items: Rec[] = data?.items ?? [];
  const removeItem = async (id: string) => {
    setBusy(true); setError(null);
    try { await callDesktop('inventory.deleteItem', { id }); await reload(); void syncLanNow(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not remove item.'); } finally { setBusy(false); }
  };
  const adjust = async () => {
    if (!itemId || !Number.isFinite(Number(qty)) || Number(qty) <= 0) return setError('Choose an item and enter a quantity greater than zero.');
    setBusy(true); setError(null);
    try {
      await callDesktop('inventory.adjust', { itemId, type, qty: Number(qty), reason: reason.trim() || 'Phone adjustment', area });
      setQty(''); setReason(''); setMessage('Stock saved.'); await reload(); void syncLanNow();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save stock.'); } finally { setBusy(false); }
  };
  const addItem = async () => {
    if (!newName.trim() || !Number.isFinite(Number(newQty))) return setError('Enter item name and quantity.');
    setBusy(true); setError(null);
    try {
      await callDesktop('inventory.saveItem', { name: newName.trim(), unit: newUnit.trim() || 'pcs', qty: Number(newQty) || 0, cost: 0, lowStock: 0, expiryDate: null, area });
      setNewName(''); setNewQty(''); setMessage('Item saved.'); await reload(); void syncLanNow();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save item.'); } finally { setBusy(false); }
  };
  return (
    <Body loading={loading} error={error} t={useTheme().theme}>
      {message && <View style={styles.okBox}><Text style={styles.okText}>{message}</Text></View>}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Stock movement</Text>
        <Text style={styles.label}>Item</Text>
        <Chips options={items.map((i) => ({ key: String(i.id), label: `${i.name} (${i.qty} ${i.unit})` }))} value={itemId} onChange={setItemId} />
        <Text style={styles.label}>Type</Text>
        <Chips options={[{ key: 'in', label: 'Stock in' }, { key: 'out', label: 'Stock out' }, { key: 'waste', label: 'Waste' }, { key: 'adjust', label: 'Adjust' }]} value={type} onChange={setType} />
        <View style={styles.twoCols}>
          <View style={{ flex: 1 }}><Field label="Quantity" value={qty} onChange={setQty} keyboard="decimal-pad" /></View>
          <View style={{ flex: 1 }}><Field label="Reason" value={reason} onChange={setReason} /></View>
        </View>
        <Text style={styles.label}>Area</Text>
        <Chips options={STOCK_AREAS.map((a) => ({ key: a, label: a }))} value={area} onChange={setArea} />
        <Btn label="Save stock movement" tone="success" busy={busy} onPress={() => void adjust()} />
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Add new item</Text>
        <Field label="Name" value={newName} onChange={setNewName} />
        <View style={styles.twoCols}>
          <View style={{ flex: 1 }}><Field label="Unit" value={newUnit} onChange={setNewUnit} /></View>
          <View style={{ flex: 1 }}><Field label="Opening qty" value={newQty} onChange={setNewQty} keyboard="decimal-pad" /></View>
        </View>
        <Btn label="Save item" tone="success" busy={busy} onPress={() => void addItem()} />
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Stock items · {items.length}</Text>
        {items.map((i) => (
          <View key={i.id} style={styles.lineRow}>
            <View style={{ flex: 1 }}><Text style={styles.rowTitle}>{i.name}</Text><Text style={styles.rowMeta}>{i.area} · low {i.low_stock} {i.unit}</Text></View>
            <Text style={styles.rowTitle}>{i.qty} {i.unit}</Text>
            <Btn label="Remove" tone="danger" small busy={busy} onPress={() => void removeItem(String(i.id))} />
          </View>
        ))}
      </View>
    </Body>
  );
}

// ---------------------------------------------------------------------------
// Staff shifts (board + assign)
// ---------------------------------------------------------------------------

function ShiftsTool(_: ToolProps) {
  const { styles } = useToolStyles();
  const { data, loading, error, reload, setError } = useLoad<{ board: Rec; staff: Rec[] }>(async () => {
    const [board, staff] = await Promise.all([
      callDesktop<Rec>('shifts.board', { from: todayKey(), to: todayKey(7) }),
      callDesktop<Rec>('staff.list'),
    ]);
    return { board, staff: staff.staff ?? [] };
  });
  const [userId, setUserId] = useState('');
  const [date, setDate] = useState(todayKey());
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('17:00');
  const [position, setPosition] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const staff: Rec[] = data?.staff ?? [];
  const board: Rec = data?.board ?? {};
  const assign = async () => {
    if (!userId) return setError('Choose a staff member.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end)) return setError('Use date YYYY-MM-DD and times HH:MM.');
    setBusy(true); setError(null);
    try {
      await callDesktop('shifts.save', { userId, date, startTime: start, endTime: end, position: position.trim(), note: '' });
      setMessage('Shift saved.'); await reload(); void syncLanNow();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save shift.'); } finally { setBusy(false); }
  };
  const cancel = async (id: string) => {
    setBusy(true); setError(null);
    try { await callDesktop('shifts.cancel', { id }); await reload(); void syncLanNow(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not cancel shift.'); } finally { setBusy(false); }
  };
  return (
    <Body loading={loading} error={error} t={useTheme().theme}>
      {message && <View style={styles.okBox}><Text style={styles.okText}>{message}</Text></View>}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Assign shift</Text>
        <Text style={styles.label}>Staff</Text>
        <Chips options={staff.map((s) => ({ key: String(s.id), label: String(s.name) }))} value={userId} onChange={setUserId} />
        <View style={styles.twoCols}>
          <View style={{ flex: 1.4 }}><Field label="Date (YYYY-MM-DD)" value={date} onChange={setDate} /></View>
          <View style={{ flex: 1 }}><Field label="Start" value={start} onChange={setStart} /></View>
          <View style={{ flex: 1 }}><Field label="End" value={end} onChange={setEnd} /></View>
        </View>
        <Field label="Position (optional)" value={position} onChange={setPosition} />
        <Btn label="Save shift" tone="success" busy={busy} onPress={() => void assign()} />
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Shifts this week</Text>
        {(board.shifts ?? []).length === 0 && <Text style={styles.muted}>No shifts in this period.</Text>}
        {(board.shifts ?? []).map((s: Rec) => (
          <View key={s.id} style={styles.lineRow}>
            <View style={{ flex: 1 }}><Text style={styles.rowTitle}>{s.staff_name} · {s.shift_date}</Text><Text style={styles.rowMeta}>{s.start_time}–{s.end_time} · {s.position || 'Shift'} · {s.status}</Text></View>
            {s.status === 'scheduled' && <Btn label="Cancel" tone="danger" small busy={busy} onPress={() => void cancel(String(s.id))} />}
          </View>
        ))}
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>On duty now</Text>
        {(board.onDuty ?? []).length === 0 && <Text style={styles.muted}>No one is clocked in now.</Text>}
        {(board.onDuty ?? []).map((r: Rec) => (
          <Text key={r.id} style={styles.rowMeta}>• {r.staff_name} · in {when(r.clock_in_at)}</Text>
        ))}
      </View>
    </Body>
  );
}

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------

function ChatTool(_: ToolProps) {
  const { t, styles } = useToolStyles();
  const { data, loading, error, reload, setError } = useLoad<Rec>(() => callDesktop('chat.list'));
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!body.trim()) return;
    setBusy(true); setError(null);
    try { await callDesktop('chat.send', { body: body.trim() }); setBody(''); await reload(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not send message.'); } finally { setBusy(false); }
  };
  const messages: Rec[] = data?.messages ?? [];
  return (
    <Body loading={loading} error={error} t={useTheme().theme}>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Team chat</Text>
        {messages.length === 0 && <Text style={styles.muted}>No messages yet.</Text>}
        {messages.slice(-40).map((m) => (
          <View key={m.id} style={{ paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.inputBorder }}>
            <Text style={styles.rowTitle}>{m.from_name} <Text style={styles.rowMeta}>· {when(m.created_at)}</Text></Text>
            <Text style={styles.chatText}>{m.body}</Text>
          </View>
        ))}
        <Field label="New message" value={body} onChange={setBody} multiline />
        <Btn label="Send message" tone="success" busy={busy} onPress={() => void send()} />
      </View>
    </Body>
  );
}

// ---------------------------------------------------------------------------
// Staff & devices
// ---------------------------------------------------------------------------

function StaffTool(_: ToolProps) {
  const { styles } = useToolStyles();
  const { data, loading, error, reload, setError } = useLoad<{ staff: Rec[]; devices: Rec[] }>(() => callDesktop('staff.list'));
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [role, setRole] = useState('cashier');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const staff: Rec[] = data?.staff ?? [];
  const devices: Rec[] = data?.devices ?? [];
  const add = async () => {
    if (!name.trim() || !/^[a-z0-9._-]{3,}$/.test(username.trim().toLowerCase())) return setError('Enter a name and a username (3+ letters, numbers or . _ -).');
    if (!/^\d{4,6}$/.test(pin)) return setError('Set a 4 to 6 digit PIN.');
    setBusy(true); setError(null);
    try {
      await callDesktop('staff.save', { name: name.trim(), username: username.trim().toLowerCase(), role, phone: phone.trim(), pin, active: true });
      setName(''); setUsername(''); setPhone(''); setPin(''); setMessage('Staff member saved.'); await reload(); void syncLanNow();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save staff.'); } finally { setBusy(false); }
  };
  const remove = async (id: string) => {
    setBusy(true); setError(null);
    try { await callDesktop('staff.delete', { id }); await reload(); void syncLanNow(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not remove staff.'); } finally { setBusy(false); }
  };
  return (
    <Body loading={loading} error={error} t={useTheme().theme}>
      {message && <View style={styles.okBox}><Text style={styles.okText}>{message}</Text></View>}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Add staff</Text>
        <Field label="Full name" value={name} onChange={setName} />
        <Field label="Username" value={username} onChange={setUsername} />
        <Text style={styles.label}>Role</Text>
        <Chips options={ROLE_OPTIONS.map((r) => ({ key: r, label: roleLabel(r) }))} value={role} onChange={setRole} />
        <View style={styles.twoCols}>
          <View style={{ flex: 1 }}><Field label="Phone" value={phone} onChange={setPhone} keyboard="numeric" /></View>
          <View style={{ flex: 1 }}><Field label="PIN (4–6 digits)" value={pin} onChange={(v) => setPin(v.replace(/\D/g, ''))} keyboard="numeric" secure /></View>
        </View>
        <Btn label="Save staff" tone="success" busy={busy} onPress={() => void add()} />
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Staff accounts · {staff.length}</Text>
        {staff.map((u) => (
          <View key={u.id} style={styles.lineRow}>
            <View style={{ flex: 1 }}><Text style={styles.rowTitle}>{u.name}</Text><Text style={styles.rowMeta}>{roleLabel(u.role)} · {u.username} · {u.active ? 'Active' : 'Disabled'}</Text></View>
            {u.role !== 'dev' && <Btn label="Remove" tone="danger" small busy={busy} onPress={() => void remove(String(u.id))} />}
          </View>
        ))}
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Linked devices · {devices.length}</Text>
        {devices.map((d) => (
          <Text key={d.id} style={styles.rowMeta}>• {d.name} ({d.kind}) · last sync {d.last_sync_at ? when(d.last_sync_at) : 'never'}</Text>
        ))}
      </View>
    </Body>
  );
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

function ReportsTool(_: ToolProps) {
  const { styles } = useToolStyles();
  const [report, setReport] = useState('sales_summary');
  const [from, setFrom] = useState(todayKey());
  const [to, setTo] = useState(todayKey());
  const [result, setResult] = useState<Rec | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setLoading(true); setError(null);
    try { setResult(await callDesktop<Rec>('reports.run', { report, from, to })); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not run the report.'); } finally { setLoading(false); }
  };
  useEffect(() => { void run(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [report]);
  return (
    <Body loading={loading} error={error} t={useTheme().theme}>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Report</Text>
        <Chips options={REPORT_KINDS} value={report} onChange={setReport} />
        <Text style={styles.rowMeta}>Only completed (non‑voided, non‑refunded) sales are counted. Developer sales are hidden. Item revenue is before sale discounts.</Text>
        <View style={styles.twoCols}>
          <View style={{ flex: 1 }}><Field label="From (YYYY-MM-DD)" value={from} onChange={setFrom} /></View>
          <View style={{ flex: 1 }}><Field label="To (YYYY-MM-DD)" value={to} onChange={setTo} /></View>
        </View>
        <Btn label="Run report" tone="primary" busy={loading} onPress={() => void run()} />
      </View>
      {result && (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>{result.title}</Text>
          {(result.summary ?? []).map((s: Rec, i: number) => (
            <View key={i} style={styles.lineRow}><Text style={styles.rowMeta}>{s.label}</Text><Text style={styles.rowTitle}>{s.value}</Text></View>
          ))}
          {(result.columns ?? []).length > 0 && (
            <Text style={[styles.rowMeta, { marginTop: 8, fontWeight: '700' }]}>{result.columns.join(' · ')}</Text>
          )}
          {(result.rows ?? []).slice(0, 100).map((row: unknown[], i: number) => (
            <Text key={i} style={styles.reportRow}>{row.map((c) => String(c ?? '')).join(' · ')}</Text>
          ))}
          {(result.rows ?? []).length === 0 && <Text style={styles.muted}>No data in this period.</Text>}
        </View>
      )}
    </Body>
  );
}

// ---------------------------------------------------------------------------
// Pharmacy settings
// ---------------------------------------------------------------------------

function SettingsTool(_: ToolProps) {
  const { styles } = useToolStyles();
  const { data, loading, error, reload, setError } = useLoad<Rec>(() => callDesktop('settings.get'));
  const [form, setForm] = useState<Rec>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [managerPin, setManagerPin] = useState('');
  useEffect(() => { if (data) setForm(data); }, [data]);
  const save = async () => {
    setBusy(true); setError(null);
    try {
      await callDesktop('settings.save', {
        pharmacy_name: form.pharmacy_name ?? '', pharmacy_phone: form.pharmacy_phone ?? '', pharmacy_address: form.pharmacy_address ?? '',
        currency_symbol: form.currency_symbol ?? '₦', vat_rate: Number(form.vat_rate) || 0, receipt_footer: form.receipt_footer ?? '', dispensing_stations: form.dispensing_stations ?? '',
      });
      setMessage('Settings saved.'); await reload();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save settings.'); } finally { setBusy(false); }
  };
  return (
    <Body loading={loading} error={error} t={useTheme().theme}>
      {message && <View style={styles.okBox}><Text style={styles.okText}>{message}</Text></View>}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Pharmacy profile</Text>
        <Field label="Pharmacy name" value={String(form.pharmacy_name ?? '')} onChange={(v) => setForm({ ...form, pharmacy_name: v })} />
        <Field label="Phone" value={String(form.pharmacy_phone ?? '')} onChange={(v) => setForm({ ...form, pharmacy_phone: v })} />
        <Field label="Address" value={String(form.pharmacy_address ?? '')} onChange={(v) => setForm({ ...form, pharmacy_address: v })} />
        <View style={styles.twoCols}>
          <View style={{ flex: 1 }}><Field label="Currency symbol" value={String(form.currency_symbol ?? '')} onChange={(v) => setForm({ ...form, currency_symbol: v })} /></View>
          <View style={{ flex: 1 }}><Field label="VAT rate (%)" value={String(form.vat_rate ?? '')} onChange={(v) => setForm({ ...form, vat_rate: v })} keyboard="decimal-pad" /></View>
        </View>
        <Field label="Dispensing sections (comma separated)" value={String(form.dispensing_stations ?? '')} onChange={(v) => setForm({ ...form, dispensing_stations: v })} />
        <Field label="Receipt footer" value={String(form.receipt_footer ?? '')} onChange={(v) => setForm({ ...form, receipt_footer: v })} multiline />
        <Btn label="Save settings" tone="success" busy={busy} onPress={() => void save()} />
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Manager PIN (void / refund)</Text>
        <Text style={styles.rowMeta}>Set a PIN only the manager knows. Leave empty to allow any admin or manager staff PIN.</Text>
        <Field label="New manager PIN (4 to 6 digits)" value={managerPin} onChange={(v) => setManagerPin(v.replace(/\D/g, ''))} keyboard="numeric" secure />
        <Btn label="Save manager PIN" tone="primary" busy={busy} onPress={async () => {
          if (managerPin && !/^\d{4,6}$/.test(managerPin)) return setError('Manager PIN must be 4 to 6 digits.');
          setBusy(true); setError(null);
          try {
            await callDesktop('settings.save', { manager_pin: managerPin });
            setManagerPin(''); setMessage('Manager PIN updated.'); await reload();
          } catch (e) { setError(e instanceof Error ? e.message : 'Could not save manager PIN.'); } finally { setBusy(false); }
        }} />
      </View>
    </Body>
  );
}

// ---------------------------------------------------------------------------
// License
// ---------------------------------------------------------------------------

function LicenseTool(_: ToolProps) {
  const { t, styles } = useToolStyles();
  const { data, loading, error, reload, setError } = useLoad<Rec>(() => callDesktop('license.status'));
  const [plans, setPlans] = useState<Rec[]>([]);
  const [planError, setPlanError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [payBusy, setPayBusy] = useState<number | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [pending, setPending] = useState<Rec | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [paidCode, setPaidCode] = useState('');
  const pendingRef = useRef('');
  pendingRef.current = String(pending?.tx_ref ?? '');

  const loadPlans = useCallback(async () => {
    try {
      const list = await callDesktop<Rec[]>('license.plans');
      setPlans(Array.isArray(list) ? list : []);
      setPlanError(null);
    } catch (e) {
      setPlans([]);
      setPlanError(e instanceof Error ? e.message : 'Could not load subscription prices.');
    }
  }, []);

  useEffect(() => { void loadPlans(); }, [loadPlans]);

  // Check the payment every 5 seconds while a Flutterwave page is open.
  useEffect(() => {
    if (!pending?.tx_ref) return;
    let alive = true;
    let tries = 0;
    const timer = setInterval(async () => {
      tries += 1;
      const ref = pendingRef.current;
      if (!alive || !ref || tries > 120) { clearInterval(timer); return; }
      try {
        const res = await callDesktop<Rec>('license.verifyPayment', { tx_ref: ref });
        if (!alive) return;
        if (res?.paid) {
          setPending(null);
          if (res.code) setPaidCode(String(res.code));
          setMessage(String(res.message || 'Payment confirmed. License updated.'));
          await reload();
        }
      } catch { /* keep checking; Verify payment now also works */ }
    }, 5000);
    return () => { alive = false; clearInterval(timer); };
  }, [pending?.tx_ref, reload]);

  const activate = async () => {
    if (!code.trim()) return setError('Enter the renewal code.');
    setBusy(true); setError(null);
    try { await callDesktop('license.activate', { code: code.trim() }); setCode(''); setMessage('License updated.'); await reload(); void syncLanNow(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not activate the code.'); } finally { setBusy(false); }
  };
  const verify = async () => {
    const ref = String(pending?.tx_ref ?? '');
    if (!ref) return;
    setVerifying(true); setError(null);
    try {
      const res = await callDesktop<Rec>('license.verifyPayment', { tx_ref: ref });
      if (res?.paid) {
        setPending(null);
        if (res.code) setPaidCode(String(res.code));
        setMessage(String(res.message || 'Payment confirmed. License updated.'));
        await reload();
      } else {
        setMessage(String(res?.message || 'Payment is not confirmed yet. Finish it on the Flutterwave page.'));
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not verify the payment.'); }
    finally { setVerifying(false); }
  };
  const pay = async (months: number) => {
    setPayBusy(months); setError(null); setMessage(null);
    try {
      const res = await callDesktop<Rec>('license.startPayment', { months });
      setPending(res);
      if (res?.link) await Linking.openURL(String(res.link));
      setMessage(`Payment page opened. Pay ${money(res?.amount ?? 0)}, then come back. This page checks the payment every 5 seconds.`);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not start payment.'); } finally { setPayBusy(null); }
  };
  const d = data ?? {};
  const sortedPlans = [...plans].sort((a, b) => Number(a.months) - Number(b.months));
  return (
    <Body loading={loading} error={error} t={useTheme().theme}>
      {message && <View style={styles.okBox}><Text style={styles.okText}>{message}</Text></View>}
      {Boolean(paidCode) && (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Your subscription code</Text>
          <Text style={styles.rowMeta}>Flutterwave confirmed the payment. The code is saved on the system automatically.</Text>
          <Text selectable style={styles.codeText}>{paidCode}</Text>
          <Btn label="Share code" tone="primary" small onPress={async () => { try { await Share.share({ message: paidCode, title: 'VitaRx subscription code' }); } catch { /* ignore */ } }} />
        </View>
      )}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>License status</Text>
        <Text style={styles.rowTitle}>{String(d.state ?? '—')}</Text>
        <Text style={styles.rowMeta}>Plan: {String(d.plan ?? '—')} · Expires: {d.expiresAt ? when(d.expiresAt) : '—'}</Text>
        <Text style={styles.rowMeta}>Days left: {String(d.daysLeft ?? '—')}</Text>
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Enter renewal code</Text>
        <Field label="Renewal code" value={code} onChange={setCode} placeholder="vrx1…" />
        <Btn label="Activate code" tone="success" busy={busy} onPress={() => void activate()} />
      </View>
      {pending && (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Payment started · {money(pending.amount)}</Text>
          <Text style={styles.rowMeta}>Reference: {String(pending.tx_ref ?? '')}</Text>
          <Text style={styles.rowMeta}>Finish the payment on the Flutterwave page. The license updates only after Flutterwave confirms the money.</Text>
          <View style={styles.rowBtns}>
            <Btn label="Open payment page" tone="primary" small onPress={() => { if (pending.link) void Linking.openURL(String(pending.link)); }} />
            <Btn label="Verify payment now" tone="success" small busy={verifying} onPress={() => void verify()} />
          </View>
        </View>
      )}
      <View style={styles.card}>
        <View style={styles.lineRow}>
          <Text style={styles.cardTitle}>Renew online with Flutterwave</Text>
          <Btn label="Reload prices" tone="ghost" small onPress={() => void loadPlans()} />
        </View>
        {planError && (
          <Text style={[styles.rowMeta, { color: t.danger }]}>{planError}</Text>
        )}
        {!planError && sortedPlans.length === 0 && (
          <Text style={styles.rowMeta}>No subscription price is set yet. Ask the developer to set the price.</Text>
        )}
        {sortedPlans.map((p) => (
          <View key={String(p.months)} style={styles.lineRow}>
            <Text style={styles.rowTitle}>{p.months} month{p.months === 1 ? '' : 's'} · {money(p.price_ngn)}</Text>
            <Btn label="Pay" tone="primary" small busy={payBusy === Number(p.months)} onPress={() => void pay(Number(p.months))} />
          </View>
        ))}
      </View>
    </Body>
  );
}

// ---------------------------------------------------------------------------
// Developer tools
// ---------------------------------------------------------------------------

function DeveloperTool({ staff }: ToolProps) {
  const { t, styles } = useToolStyles();
  const [sql, setSql] = useState('');
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [subs, setSubs] = useState<Rec[]>([]);
  const [subErr, setSubErr] = useState<string | null>(null);
  const [subMsg, setSubMsg] = useState<string | null>(null);
  const [subBusy, setSubBusy] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [subName, setSubName] = useState('');
  const [subEmail, setSubEmail] = useState('');
  const [subDevices, setSubDevices] = useState('5');
  const [subMonths, setSubMonths] = useState('1');
  const [subExpiry, setSubExpiry] = useState('');
  const [subExtend, setSubExtend] = useState('0');

  const isDev = staff.role === 'dev';
  const loadSubs = useCallback(async () => {
    if (!isDev) return;
    setSubErr(null);
    try {
      const list = await callDesktop<Rec[]>('license.subscriptions');
      setSubs(Array.isArray(list) ? list : []);
    } catch (e) { setSubErr(e instanceof Error ? e.message : 'Could not load subscriptions.'); }
  }, [isDev]);

  useEffect(() => { void loadSubs(); }, [loadSubs]);

  if (!isDev) {
    return <View style={{ padding: 20 }}><Text style={styles.muted}>Only the developer account can open these tools.</Text></View>;
  }

  const resetSub = () => {
    setEditingId(''); setSubName(''); setSubEmail(''); setSubDevices('5');
    setSubMonths('1'); setSubExpiry(''); setSubExtend('0');
  };

  const editSub = (s: Rec) => {
    setEditingId(String(s.id));
    setSubName(String(s.name ?? ''));
    setSubEmail(String(s.admin_email ?? ''));
    setSubDevices(String(s.max_devices ?? 5));
    setSubExpiry(s.expires_at ? String(s.expires_at).slice(0, 10) : '');
    setSubExtend('0');
  };

  const saveSub = async () => {
    if (!subName.trim()) return setSubErr('Enter the pharmacy name.');
    setSubBusy(true); setSubErr(null); setSubMsg(null);
    try {
      const input: Rec = { name: subName.trim(), admin_email: subEmail.trim(), max_devices: Number(subDevices) || 5 };
      if (editingId) {
        input.id = editingId;
        if (Number(subExtend) > 0) input.months = Number(subExtend);
        else if (subExpiry.trim()) input.expires_at = new Date(`${subExpiry.trim()}T23:59:59`).toISOString();
      } else {
        input.months = Number(subMonths) || 1;
      }
      const saved = await callDesktop<Rec>('license.saveSubscription', input);
      setSubMsg(editingId ? `Subscription for ${saved.name} updated.` : `Subscription for ${saved.name} added. Tenant id: ${saved.id}`);
      resetSub();
      await loadSubs();
    } catch (e) { setSubErr(e instanceof Error ? e.message : 'Could not save the subscription.'); } finally { setSubBusy(false); }
  };

  const removeSub = (s: Rec) => {
    Alert.alert('Remove subscription', `Remove ${String(s.name)}? Linked devices lock on the next sync.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove', style: 'destructive', onPress: async () => {
          setSubBusy(true); setSubErr(null); setSubMsg(null);
          try {
            const res = await callDesktop<Rec>('license.deleteSubscription', { id: String(s.id) });
            setSubMsg(String(res.message ?? 'Subscription removed.'));
            if (editingId === String(s.id)) resetSub();
            await loadSubs();
          } catch (e) { setSubErr(e instanceof Error ? e.message : 'Could not remove the subscription.'); } finally { setSubBusy(false); }
        },
      },
    ]);
  };

  const run = async () => {
    if (!sql.trim()) return setError('Enter a SQL statement.');
    setBusy(true); setError(null);
    try { setResult(JSON.stringify(await callDesktop('dev.sql', { sql: sql.trim() }), null, 2)); }
    catch (e) { setError(e instanceof Error ? e.message : 'Statement failed.'); } finally { setBusy(false); }
  };
  return (
    <Body loading={false} error={error} t={t}>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Subscriptions</Text>
        <Text style={styles.rowMeta}>Add, edit or remove a pharmacy subscription. Each month adds 30 days. If days remain, the days start at the current expiry date.</Text>
        {subMsg && <View style={styles.okBox}><Text style={styles.okText}>{subMsg}</Text></View>}
        {subErr && <Text style={[styles.rowMeta, { color: t.danger }]}>{subErr}</Text>}
        <Field label="Pharmacy name" value={subName} onChange={setSubName} />
        <Field label="Admin email" value={subEmail} onChange={setSubEmail} />
        <View style={styles.twoCols}>
          <View style={{ flex: 1 }}><Field label="Devices" value={subDevices} onChange={setSubDevices} keyboard="numeric" /></View>
          {editingId ? (
            <View style={{ flex: 1 }}><Field label="Expiry (YYYY-MM-DD)" value={subExpiry} onChange={setSubExpiry} /></View>
          ) : (
            <View style={{ flex: 1 }}><Field label="Months (1, 3, 6, 12)" value={subMonths} onChange={setSubMonths} keyboard="numeric" /></View>
          )}
        </View>
        {editingId && (
          <Field label="Add months from current expiry (optional: 1, 3, 6, 12)" value={subExtend === '0' ? '' : subExtend} onChange={(v) => setSubExtend(v.replace(/\D/g, '') || '0')} keyboard="numeric" />
        )}
        <View style={styles.rowBtns}>
          <Btn label={editingId ? 'Save changes' : 'Add subscription'} tone={editingId ? 'primary' : 'success'} small busy={subBusy} onPress={() => void saveSub()} />
          {Boolean(editingId) && <Btn label="Cancel edit" tone="ghost" small busy={subBusy} onPress={resetSub} />}
        </View>
      </View>
      <View style={styles.card}>
        <View style={styles.lineRow}>
          <Text style={styles.cardTitle}>All subscriptions · {subs.length}</Text>
          <Btn label="Reload" tone="ghost" small onPress={() => void loadSubs()} />
        </View>
        {subs.length === 0 && <Text style={styles.muted}>No subscriptions yet.</Text>}
        {subs.map((s) => (
          <View key={String(s.id)} style={{ paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.inputBorder }}>
            <Text style={styles.rowTitle}>{String(s.name)}</Text>
            <Text style={styles.rowMeta}>{String(s.admin_email || 'no email')} · {s.expires_at ? when(s.expires_at) : 'no expiry'} · {String(s.status)} · {String(s.max_devices)} devices</Text>
            <Text style={styles.rowMeta}>Tenant: {String(s.id)}</Text>
            <View style={styles.rowBtns}>
              <Btn label="Edit" tone="primary" small onPress={() => editSub(s)} />
              <Btn label="Remove" tone="danger" small busy={subBusy} onPress={() => removeSub(s)} />
            </View>
          </View>
        ))}
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>SQL console (desktop database)</Text>
        <Text style={styles.rowMeta}>Read or change any table on the admin computer. Developer actions are hidden from the audit log.</Text>
        <Field label="SQL statement" value={sql} onChange={setSql} placeholder="SELECT id, name, role FROM users;" multiline />
        <Btn label="Run statement" tone="primary" busy={busy} onPress={() => void run()} />
        {result && <Text style={styles.codeText}>{result}</Text>}
      </View>
    </Body>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

function makeStyles(theme: AppTheme) {
  return StyleSheet.create({
    wrap: { paddingHorizontal: 14, paddingBottom: 28, gap: 8 },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
    muted: { fontSize: 12.5, color: theme.ink3, lineHeight: 18 },
    source: { fontSize: 11.5, color: theme.ink3, marginBottom: 4, lineHeight: 16 },
    warnCard: { backgroundColor: `${theme.danger}14`, borderRadius: theme.radiusSm, padding: 12, borderWidth: 1, borderColor: `${theme.danger}44`, marginBottom: 4 },
    warnTitle: { fontSize: 13.5, fontWeight: '800', color: theme.danger },
    warnText: { fontSize: 12, color: theme.ink2, marginTop: 2, lineHeight: 17 },
    toolRow: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: theme.glassStrong, borderRadius: theme.radiusSm, padding: 14, borderWidth: 1, borderColor: theme.border, marginBottom: 8 },
    rowTitle: { fontSize: 14, fontWeight: '700', color: theme.ink },
    rowMeta: { fontSize: 11.5, color: theme.ink3, marginTop: 2, lineHeight: 16 },
    chev: { fontSize: 22, color: theme.ink3 },
    subHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingBottom: 8, gap: 8 },
    subTitle: { fontSize: 16, fontWeight: '800', color: theme.ink, flex: 1, textAlign: 'center' },
    backBtn: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: theme.pill, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border },
    backText: { fontSize: 13, fontWeight: '800', color: theme.ink2 },
    card: { backgroundColor: theme.glassStrong, borderRadius: theme.radius, padding: 16, borderWidth: 1, borderColor: theme.border, shadowColor: theme.shadow, shadowOpacity: 0.12, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 3 },
    cardTitle: { fontSize: 15.5, fontWeight: '800', color: theme.ink, marginBottom: 6 },
    big: { fontSize: 26, fontWeight: '800', color: theme.ink },
    label: { fontSize: 12, fontWeight: '700', color: theme.ink2, marginTop: 8, marginBottom: 4 },
    input: { backgroundColor: theme.inputBg, borderRadius: theme.radiusSm, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14.5, color: theme.ink, borderWidth: 1, borderColor: theme.inputBorder },
    secureRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    secureInput: { flex: 1 },
    eyeBtn: { paddingHorizontal: 14, paddingVertical: 11, borderRadius: theme.pill, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border },
    eyeText: { fontSize: 12.5, fontWeight: '700', color: theme.ink2 },
    twoCols: { flexDirection: 'row', gap: 8 },
    rowBtns: { flexDirection: 'row', gap: 8, marginTop: 8 },
    btn: { marginTop: 10, backgroundColor: theme.accent, borderRadius: theme.pill, paddingVertical: 12, paddingHorizontal: 14, alignItems: 'center', borderWidth: 1 },
    btnSmall: { marginTop: 0, paddingVertical: 8, paddingHorizontal: 12 },
    btnText: { fontSize: 14, fontWeight: '800' },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    chip: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: theme.pill, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border },
    chipOn: { backgroundColor: 'rgba(5,150,105,0.16)', borderColor: 'rgba(5,150,105,0.5)' },
    chipText: { fontSize: 12, fontWeight: '700', color: theme.ink3 },
    chipTextOn: { color: theme.ink },
    lineRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.inputBorder },
    rowOn: { backgroundColor: theme.surfaceOn, borderRadius: theme.radiusSm, paddingHorizontal: 8 },
    qtyBtn: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border },
    qtyBtnText: { fontSize: 17, fontWeight: '800', color: theme.ink },
    qtyVal: { minWidth: 26, textAlign: 'center', fontSize: 14, fontWeight: '800', color: theme.ink },
    okBox: { backgroundColor: `${theme.mint}1f`, borderRadius: theme.radiusSm, padding: 10, borderWidth: 1, borderColor: `${theme.mint}55` },
    okText: { color: theme.mint, fontSize: 12.5, fontWeight: '700' },
    reportRow: { fontSize: 11.5, color: theme.ink2, paddingVertical: 3, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.inputBorder },
    chatText: { fontSize: 13.5, color: theme.ink, marginTop: 2 },
    codeText: { fontFamily: 'monospace', fontSize: 11.5, color: theme.ink2, marginTop: 8, backgroundColor: theme.surface, borderRadius: theme.radiusSm, padding: 10 },
  });
}
