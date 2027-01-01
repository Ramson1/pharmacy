import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowDownUp, Boxes, CheckCircle2, ClipboardList, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  areasForRole, can, formatNaira, INVENTORY_AREAS, INVENTORY_UNITS, normalizeArea, roleUsesArea, stockStatus,
} from '@vitarx/core';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { fmtDateTime, todayKey } from '../lib/format';
import { Button, ConfirmDialog, EmptyState, Field, Input, Modal, PageHeader, Pill, SearchInput, Select, useAction, useLoad, useToast } from '../components/ui';
import { ItemPicker } from '../components/ItemPicker';
import type { InventoryItemRow, StockMovementRow } from '../../shared/types';

type MovementType = 'in' | 'out' | 'adjust' | 'waste';
const MOVEMENT_LABEL: Record<MovementType, string> = {
  in: 'Stock in (delivery)', out: 'Item used / taken out', adjust: 'Set exact quantity', waste: 'Waste / spoilage',
};
const MOVEMENT_TONE: Record<string, '' | 'ok' | 'warn' | 'danger' | 'info'> = { in: 'ok', out: 'warn', waste: 'danger', adjust: 'info', sale: '', refund: 'info' };
const TYPE_FILTER_LABEL: Record<string, string> = { in: 'Stock in', out: 'Used / out', waste: 'Waste', adjust: 'Adjustment', sale: 'Sale', refund: 'Refund' };

type MovementView = StockMovementRow & { item_name: string; user_name: string };

export default function Inventory() {
  const { session } = useApp();
  const canManage = can(session.role, 'inventory.manage');
  const canUse = can(session.role, 'inventory.use');
  const canSeeCost = can(session.role, 'reports.view');
  const toast = useToast();
  const { data, reload, loading } = useLoad(() => api.rpc('inventory.list'), []);
  // Stock changes from other devices on the Wi-Fi network arrive at once.
  useEffect(() => {
    const off = api.onEvent((name, payload) => {
      if (name === 'inventory:changed') { void reload(); return; }
      if (name === 'data:changed') {
        const entity = payload && typeof payload === 'object' ? (payload as { entity?: string }).entity : '';
        if (entity === 'inventory' || entity === 'sales') void reload();
      }
    });
    return off;
  }, [reload]);
  const [query, setQuery] = useState('');
  const [areaFilter, setAreaFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [moveQuery, setMoveQuery] = useState('');
  const [moveFrom, setMoveFrom] = useState('');
  const [moveTo, setMoveTo] = useState('');
  const [staffFilter, setStaffFilter] = useState('all');
  const [edit, setEdit] = useState<{ id?: string; name: string; unit: string; area: string; qty: string; cost: string; lowStock: string; expiryDate: string; batchNo: string; supplier: string } | null>(null);
  const [adjust, setAdjust] = useState<{ item: InventoryItemRow; type: MovementType; qty: string; reason: string; area: string; usedBy: string } | null>(null);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [useForm, setUseForm] = useState<{ itemId: string; qty: string; area: string; reason: string; usedBy: string }>({ itemId: '', qty: '', area: '', reason: '', usedBy: '' });
  const { busy, run } = useAction();

  const items: InventoryItemRow[] = data?.items ?? [];
  const movements = (data?.movements ?? []) as MovementView[];
  const linksByItem = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const l of data?.links ?? []) {
      const list = m.get(l.itemId) ?? [];
      list.push(l.productName);
      m.set(l.itemId, list);
    }
    return m;
  }, [data?.links]);
  const roleAreas = useMemo(() => areasForRole(session.role), [session.role]);

  const alerts = useMemo(
    () => items.filter((i) => stockStatus(i.qty, i.low_stock) !== 'ok' && roleUsesArea(session.role, i.area)),
    [items, session.role],
  );
  const filtered = items.filter((i) => {
    const q = query.trim().toLowerCase();
    const okQ = !q || [i.name, i.area, i.batch_no, i.supplier].join(' ').toLowerCase().includes(q);
    const okArea = areaFilter === 'all' || i.area === areaFilter;
    return okQ && okArea;
  });
  const staffNames = useMemo(() => [...new Set(movements.map((m) => m.used_by || m.user_name).filter((n) => n && n !== '—'))].slice(0, 20), [movements]);
  const filteredMovements = movements.filter((m) => {
    const okType = typeFilter === 'all' || m.type === typeFilter;
    const okArea = areaFilter === 'all' || m.area === areaFilter;
    const okStaff = staffFilter === 'all' || m.used_by === staffFilter || m.user_name === staffFilter;
    const q = moveQuery.trim().toLowerCase();
    const okQ = !q || [m.item_name, m.reason, m.used_by, m.user_name, m.area, m.type].join(' ').toLowerCase().includes(q);
    let okDate = true;
    if (moveFrom || moveTo) {
      const d = new Date(m.created_at);
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      if (moveFrom && day < moveFrom) okDate = false;
      if (moveTo && day > moveTo) okDate = false;
    }
    return okType && okArea && okStaff && okQ && okDate;
  });
  const stockValue = items.reduce((a, i) => a + i.qty * i.cost, 0);
  const lowCount = items.filter((i) => stockStatus(i.qty, i.low_stock) !== 'ok').length;

  const selectedUseItem = items.find((i) => i.id === useForm.itemId) ?? null;
  const useAreaOptions = roleAreas;
  const effectiveUseArea = useForm.area && useAreaOptions.includes(useForm.area)
    ? useForm.area
    : roleAreas[0] ?? INVENTORY_AREAS[0];
  const reasonSuggestions = useMemo(() => {
    const area = effectiveUseArea;
    return [...new Set([
      `Used in ${area}`, 'Dispensing prep', 'Patient request', 'Expired / damaged', 'Supplier delivery', 'Stock count correction',
      ...movements.map((m) => m.reason).filter(Boolean).slice(0, 12),
    ])];
  }, [effectiveUseArea, movements]);

  const pickUseItem = (itemId: string) => {
    const it = items.find((i) => i.id === itemId);
    const autoArea = it ? (roleAreas.includes(it.area) ? it.area : roleAreas[0] ?? it.area) : '';
    setUseForm((f) => ({ ...f, itemId, area: autoArea }));
  };

  const submitUse = async () => {
    if (!useForm.itemId || !selectedUseItem) return toast('Choose the item that was used.', 'error');
    if (useForm.qty === '' || !(Number(useForm.qty) > 0)) return toast('Enter a quantity greater than zero.', 'error');
    const res = await run(() => api.rpc('inventory.use', {
      itemId: useForm.itemId, qty: Number(useForm.qty), area: effectiveUseArea, reason: useForm.reason.trim(), usedBy: useForm.usedBy.trim(),
    }));
    if (!res) return;
    const st = stockStatus(res.qty, res.low_stock);
    if (st !== 'ok') {
      toast(`${res.name} recorded. Low stock: ${res.qty} ${res.unit} left (${res.area}).`, 'error');
    } else {
      toast(`${res.name} usage recorded. ${res.qty} ${res.unit} left.`, 'ok');
    }
    setUseForm({ itemId: '', qty: '', area: '', reason: '', usedBy: '' });
    void reload();
  };

  const save = async () => {
    if (!edit) return;
    if (!edit.name.trim()) return toast('Enter the item name.', 'error');
    if (edit.qty === '' || Number(edit.qty) < 0) return toast('Quantity must be zero or more.', 'error');
    const res = await run(() => api.rpc('inventory.saveItem', {
      id: edit.id, name: edit.name.trim(), unit: edit.unit.trim() || 'pack', area: normalizeArea(edit.area), qty: Number(edit.qty),
      cost: Number(edit.cost) || 0, lowStock: Number(edit.lowStock) || 0, expiryDate: edit.expiryDate || null,
      batchNo: edit.batchNo.trim(), supplier: edit.supplier.trim(),
    }), edit.id ? 'Stock item updated.' : 'Stock item added.');
    if (res) { setEdit(null); void reload(); }
  };

  const applyAdjust = async () => {
    if (!adjust) return;
    if (adjust.qty === '' || Number(adjust.qty) < 0) return toast('Enter a valid quantity.', 'error');
    if (adjust.type !== 'in' && adjust.type !== 'adjust' && !(Number(adjust.qty) > 0)) return toast('Enter a quantity greater than zero.', 'error');
    const res = await run(() => api.rpc('inventory.adjust', {
      itemId: adjust.item.id, type: adjust.type, qty: Number(adjust.qty), reason: adjust.reason.trim(), area: adjust.area, usedBy: adjust.usedBy.trim(),
    }), 'Stock updated.');
    if (res) {
      if (stockStatus(res.qty, res.low_stock) !== 'ok') toast(`Low stock: ${res.name} has ${res.qty} ${res.unit} left.`, 'error');
      setAdjust(null); void reload();
    }
  };

  const openUseFor = (item: InventoryItemRow) => {
    pickUseItem(item.id);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const canFilterArea = canSeeCost || canManage;

  return (
    <div className="stack">
      <PageHeader
        title="Inventory"
        subtitle="Track medicine batches in the dispensary, retail shelf, cold room, store room and controlled drugs cabinet. Every usage records the area, quantity and staff name."
        actions={<>
          <SearchInput value={query} onChange={setQuery} placeholder="Search stock by name, batch or area…" />
          {canManage && <Button variant="success" onClick={() => setEdit({ name: '', unit: 'pack', area: 'Dispensary', qty: '0', cost: '', lowStock: '', expiryDate: '', batchNo: '', supplier: '' })}><Plus size={15} /> New stock item</Button>}
        </>}
      />

      {alerts.length > 0 && (
        <div className="banner danger" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <AlertTriangle size={17} style={{ marginTop: 1 }} />
          <div style={{ flex: 1, minWidth: 220 }}>
            <div className="bold">Low stock alert · {alerts.length} item{alerts.length === 1 ? '' : 's'} need attention</div>
            <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
              {alerts.slice(0, 8).map((it) => (
                <span key={it.id} className="pill danger">{it.name} · {it.qty} {it.unit} left · {it.area}</span>
              ))}
              {alerts.length > 8 && <span className="pill danger">+{alerts.length - 8} more</span>}
            </div>
            <div className="small" style={{ marginTop: 5 }}>Each item is at or below its low-stock level. Dispensing and area staff see this alert on their dashboard too.</div>
          </div>
        </div>
      )}

      {!canManage && (
        <div className="banner info"><Boxes size={15} /> You can record items you use. Only the administrator or a manager can add, edit or delete stock items.</div>
      )}

      <div className="stat-grid stat-grid-3">
        <div className="card stat">
          <div className="stat-icon"><Boxes size={18} /></div>
          <div className="stat-label">{canSeeCost ? 'Stock valuation' : 'Items tracked'}</div>
          <div className="stat-value">{canSeeCost ? formatNaira(stockValue) : items.length}</div>
          <div className="stat-hint">{canSeeCost ? `${items.length} tracked item${items.length === 1 ? '' : 's'}` : 'medicines, batches and supplies'}</div>
        </div>
        <div className="card stat">
          <div className="stat-icon" style={{ background: 'linear-gradient(135deg,#059669,#064e3b)' }}><ArrowDownUp size={18} /></div>
          <div className="stat-label">Low stock alerts</div>
          <div className="stat-value">{lowCount}</div>
          <div className="stat-hint">at or below low-stock level</div>
        </div>
        <div className="card stat">
          <div className="stat-icon" style={{ background: 'linear-gradient(135deg,#0d9488,#065f46)' }}><ClipboardList size={18} /></div>
          <div className="stat-label">Stock movements</div>
          <div className="stat-value">{movements.length}</div>
          <div className="stat-hint">every use, delivery and sale</div>
        </div>
      </div>

      {/* Quick "record item used" form — easy access for dispensing and floor staff */}
      {canUse && (
        <div className="card">
          <div className="card-head">
            <div>
              <div className="card-title"><ClipboardList size={17} /> Record item used</div>
              <div className="card-sub">Pick the item, enter the quantity and the area. Your name ({session.name}) is saved with the record.</div>
            </div>
          </div>
          <div className="form-stack">
            <div className="form-row">
              <Field label="Item used" hint="Type part of the name to search, or pick from the list.">
                <ItemPicker items={items} value={useForm.itemId} onChange={pickUseItem} placeholder="e.g. Paracetamol 500mg, Amoxicillin syrup…" />
              </Field>
              <Field label={`Quantity${selectedUseItem ? ` (${selectedUseItem.unit})` : ''}`} hint={selectedUseItem ? `${selectedUseItem.qty} ${selectedUseItem.unit} in stock · ${selectedUseItem.area}` : 'Choose an item first'}>
                <Input type="number" min={0} step={0.01} value={useForm.qty} onChange={(e) => setUseForm({ ...useForm, qty: e.target.value })} placeholder={selectedUseItem ? `Max ${selectedUseItem.qty}` : '0'} />
              </Field>
            </div>
            <div className="form-row">
              <Field label="Area used" hint={roleAreas.length < INVENTORY_AREAS.length ? 'Areas open to your role.' : 'Dispensary, retail shelf, cold room, controlled drugs or store room.'}>
                <Select value={effectiveUseArea} onChange={(e) => setUseForm({ ...useForm, area: e.target.value })}>
                  {useAreaOptions.map((a) => <option key={a} value={a}>{a}</option>)}
                </Select>
              </Field>
              <Field label="Used / taken by (optional)" hint={`Leave empty to use your name: ${session.name}`}>
                <Input list="inv-staff-names" value={useForm.usedBy} onChange={(e) => setUseForm({ ...useForm, usedBy: e.target.value })} placeholder={session.name} />
              </Field>
            </div>
            <Field label="Note / reason (optional)">
              <Input list="inv-use-reasons" value={useForm.reason} onChange={(e) => setUseForm({ ...useForm, reason: e.target.value })} placeholder={`e.g. Used in ${effectiveUseArea} · dispensing`} />
            </Field>
            <div className="row wrap">
              <Button variant="success" loading={busy} onClick={() => void submitUse()}><CheckCircle2 size={15} /> Record usage</Button>
              {(useForm.itemId || useForm.qty || useForm.reason || useForm.usedBy) && (
                <Button variant="ghost" onClick={() => setUseForm({ itemId: '', qty: '', area: '', reason: '', usedBy: '' })}>Clear</Button>
              )}
              <span className="muted small">Entered by: <span className="bold">{session.name}</span></span>
            </div>
          </div>
        </div>
      )}

      <div className="card" style={{ padding: 10 }}>
        <div className="card-head" style={{ padding: '8px 8px 4px', flexWrap: 'wrap', gap: 8 }}>
          <div><div className="card-title">Stock items</div><div className="card-sub">{filtered.length} of {items.length} items</div></div>
          <div className="row wrap">
            {canFilterArea && (
              <Select value={areaFilter} onChange={(e) => setAreaFilter(e.target.value)} style={{ width: 170 }} aria-label="Filter by area">
                <option value="all">All areas</option>
                {INVENTORY_AREAS.map((a) => <option key={a} value={a}>{a}</option>)}
              </Select>
            )}
          </div>
        </div>
        {filtered.length === 0 ? <EmptyState title="No stock items" hint="Add medicine batches and supplies to track stock, expiry and low-stock alerts." /> : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Item</th><th>Batch / supplier</th><th>Area</th><th className="num">In stock</th><th className="num">Low level</th>{canSeeCost && <><th className="num">Unit cost</th><th className="num">Value</th></>}<th>Expiry</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {filtered.map((i) => {
                  const st = stockStatus(i.qty, i.low_stock);
                  const expired = i.expiry_date && i.expiry_date < todayKey();
                  const daysToExpiry = i.expiry_date ? Math.ceil((new Date(i.expiry_date).getTime() - new Date(todayKey()).getTime()) / 86400000) : null;
                  const expiringSoon = !expired && daysToExpiry !== null && daysToExpiry <= 90;
                  return (
                    <tr key={i.id}>
                      <td>
                        <div className="strong">{i.name}</div>
                        <div className="muted small">{i.unit}</div>
                        <div className="muted small">
                          {linksByItem.get(i.id)?.length
                            ? `Deducted on sale: ${linksByItem.get(i.id)!.slice(0, 3).join(', ')}${linksByItem.get(i.id)!.length > 3 ? ` +${linksByItem.get(i.id)!.length - 3}` : ''}`
                            : 'Not linked to a sale item'}
                        </div>
                      </td>
                      <td>
                        {i.batch_no ? <div className="small strong">Batch {i.batch_no}</div> : <div className="muted small">No batch</div>}
                        {i.supplier && <div className="muted small">{i.supplier}</div>}
                      </td>
                      <td><Pill>{i.area || 'Dispensary'}</Pill></td>
                      <td className="num strong">{i.qty}</td>
                      <td className="num muted">{i.low_stock}</td>
                      {canSeeCost && <><td className="num">{formatNaira(i.cost)}</td><td className="num">{formatNaira(i.qty * i.cost)}</td></>}
                      <td>{i.expiry_date ? (expired ? <Pill tone="danger">{i.expiry_date}</Pill> : expiringSoon ? <Pill tone="warn">{i.expiry_date} ({daysToExpiry}d)</Pill> : <span className="muted">{i.expiry_date}</span>) : <span className="muted">—</span>}</td>
                      <td>{expired ? <Pill tone="danger">Expired</Pill> : st === 'out' ? <Pill tone="danger">Out</Pill> : st === 'low' ? <Pill tone="warn">Low</Pill> : <Pill tone="ok">OK</Pill>}</td>
                      <td>
                        <div className="row-actions">
                          {canUse && <Button size="sm" onClick={() => openUseFor(i)}>Use</Button>}
                          {canManage && (
                            <>
                              <Button size="sm" variant="edit" title="Adjust stock" onClick={() => setAdjust({ item: i, type: 'in', qty: '', reason: '', area: normalizeArea(i.area), usedBy: '' })}>Adjust</Button>
                              <Button size="sm" variant="edit" title="Edit" onClick={() => setEdit({ id: i.id, name: i.name, unit: i.unit, area: normalizeArea(i.area), qty: String(i.qty), cost: String(i.cost), lowStock: String(i.low_stock), expiryDate: i.expiry_date ?? '', batchNo: i.batch_no ?? '', supplier: i.supplier ?? '' })}><Pencil size={14} /></Button>
                              <Button size="sm" variant="danger" title="Delete" onClick={() => setRemoveId(i.id)}><Trash2 size={14} /></Button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card" style={{ padding: 10 }}>
        <div className="card-head" style={{ padding: '8px 8px 4px', flexWrap: 'wrap', gap: 8 }}>
          <div><div className="card-title">Stock movement history</div><div className="card-sub">Every item used, sold, delivered, wasted or adjusted — with the staff name and area</div></div>
          <div className="row wrap">
            <SearchInput value={moveQuery} onChange={setMoveQuery} placeholder="Search item, staff or reason…" />
            <Input type="date" value={moveFrom} onChange={(e) => setMoveFrom(e.target.value)} style={{ width: 145 }} aria-label="Movements from date" />
            <span className="muted small">to</span>
            <Input type="date" value={moveTo} onChange={(e) => setMoveTo(e.target.value)} style={{ width: 145 }} aria-label="Movements to date" />
            <Select value={staffFilter} onChange={(e) => setStaffFilter(e.target.value)} style={{ width: 160 }} aria-label="Filter movements by staff">
              <option value="all">All staff</option>
              {staffNames.map((n) => <option key={n} value={n}>{n}</option>)}
            </Select>
            <Select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} style={{ width: 150 }} aria-label="Filter by movement type">
              <option value="all">All types</option>
              {Object.keys(TYPE_FILTER_LABEL).map((t) => <option key={t} value={t}>{TYPE_FILTER_LABEL[t]}</option>)}
            </Select>
            {canFilterArea && (
              <Select value={areaFilter} onChange={(e) => setAreaFilter(e.target.value)} style={{ width: 170 }} aria-label="Filter movements by area">
                <option value="all">All areas</option>
                {INVENTORY_AREAS.map((a) => <option key={a} value={a}>{a}</option>)}
              </Select>
            )}
            <Button size="sm" variant="ghost" onClick={() => void reload()} loading={loading}>Refresh</Button>
          </div>
        </div>
        {filteredMovements.length === 0 ? <EmptyState title={movements.length === 0 ? 'No movements yet' : 'No movements match'} hint={movements.length === 0 ? 'Stock changes and recorded usage will show here.' : 'Change the search or filters to see more movements.'} /> : (
          <div className="table-wrap" style={{ maxHeight: 360, overflowY: 'auto' }}>
            <table className="data-table">
              <thead><tr><th>When</th><th>Item</th><th>Area</th><th>Type</th><th className="num">Qty</th><th>Entered by</th><th>Used / taken by</th><th>Reason</th></tr></thead>
              <tbody>
                {filteredMovements.map((m) => (
                  <tr key={m.id}>
                    <td className="muted small">{fmtDateTime(m.created_at)}</td>
                    <td className="strong">{m.item_name}</td>
                    <td className="small">{m.area || '—'}</td>
                    <td><Pill tone={MOVEMENT_TONE[m.type] ?? ''}>{m.type === 'out' ? 'used / out' : m.type}</Pill></td>
                    <td className="num" style={{ color: m.qty < 0 ? 'var(--danger-ink)' : 'var(--green-ink)', fontWeight: 700 }}>{m.qty > 0 ? '+' : ''}{m.qty}</td>
                    <td className="small">{m.user_name}</td>
                    <td className="small">{m.used_by || '—'}</td>
                    <td className="muted small">{m.reason || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Suggestions for autocomplete inputs */}
      <datalist id="inv-staff-names">
        {staffNames.map((n) => <option key={n} value={n} />)}
      </datalist>
      <datalist id="inv-use-reasons">
        {reasonSuggestions.map((r) => <option key={r} value={r} />)}
      </datalist>
      <datalist id="inv-units">
        {INVENTORY_UNITS.map((u) => <option key={u} value={u} />)}
      </datalist>

      {/* Edit item */}
      <Modal
        open={Boolean(edit)}
        onClose={() => setEdit(null)}
        title={edit?.id ? 'Edit stock item' : 'New stock item'}
        footer={<><Button variant="ghost" onClick={() => setEdit(null)}>Cancel</Button><Button variant={edit?.id ? 'edit' : 'success'} loading={busy} onClick={() => void save()}>Save item</Button></>}
      >
        {edit && (
          <div className="form-stack">
            <div className="form-row">
              <Field label="Item name"><Input autoFocus value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="e.g. Paracetamol 500mg (100 packs)" /></Field>
              <Field label="Area stored" hint="Alerts go to staff responsible for this area.">
                <Select value={normalizeArea(edit.area)} onChange={(e) => setEdit({ ...edit, area: e.target.value })}>
                  {INVENTORY_AREAS.map((a) => <option key={a} value={a}>{a}</option>)}
                </Select>
              </Field>
            </div>
            <div className="form-row">
              <Field label="Batch number (optional)"><Input value={edit.batchNo} onChange={(e) => setEdit({ ...edit, batchNo: e.target.value })} placeholder="e.g. BPC-2409A" /></Field>
              <Field label="Supplier (optional)"><Input value={edit.supplier} onChange={(e) => setEdit({ ...edit, supplier: e.target.value })} placeholder="e.g. Emzor Distributors" /></Field>
            </div>
            <div className="form-row">
              <Field label="Unit" hint="Pick a common unit or type your own."><Input list="inv-units" value={edit.unit} onChange={(e) => setEdit({ ...edit, unit: e.target.value })} placeholder="pack, box, bottle, vial" /></Field>
              <Field label={edit.id ? 'Quantity in stock (edits record an adjustment)' : 'Opening quantity'}><Input type="number" min={0} step={0.01} value={edit.qty} onChange={(e) => setEdit({ ...edit, qty: e.target.value })} /></Field>
            </div>
            <div className="form-row">
              <Field label="Unit cost (₦)"><Input type="number" min={0} value={edit.cost} onChange={(e) => setEdit({ ...edit, cost: e.target.value })} /></Field>
              <Field label="Low-stock alert level"><Input type="number" min={0} step={0.01} value={edit.lowStock} onChange={(e) => setEdit({ ...edit, lowStock: e.target.value })} /></Field>
            </div>
            <Field label="Expiry date (optional)" hint="Expired and near-expiry batches (within 90 days) are flagged in the stock table."><Input type="date" value={edit.expiryDate} onChange={(e) => setEdit({ ...edit, expiryDate: e.target.value })} /></Field>
          </div>
        )}
      </Modal>

      {/* Adjust stock (manager) */}
      <Modal
        open={Boolean(adjust)}
        onClose={() => setAdjust(null)}
        title={adjust ? `Adjust stock · ${adjust.item.name}` : 'Adjust stock'}
        subtitle={adjust ? `Current quantity: ${adjust.item.qty} ${adjust.item.unit} · ${adjust.item.area}` : ''}
        footer={<><Button variant="ghost" onClick={() => setAdjust(null)}>Cancel</Button><Button variant="edit" loading={busy} onClick={() => void applyAdjust()}>Save movement</Button></>}
      >
        {adjust && (
          <div className="form-stack">
            <Field label="Action">
              <Select value={adjust.type} onChange={(e) => setAdjust({ ...adjust, type: e.target.value as MovementType })}>
                {(Object.keys(MOVEMENT_LABEL) as MovementType[]).map((t) => <option key={t} value={t}>{MOVEMENT_LABEL[t]}</option>)}
              </Select>
            </Field>
            <div className="form-row">
              <Field label={adjust.type === 'adjust' ? `Exact new quantity (${adjust.item.unit})` : `Quantity (${adjust.item.unit})`} hint={adjust.type === 'in' ? '' : `Available: ${adjust.item.qty} ${adjust.item.unit}`}>
                <Input type="number" min={0} step={0.01} autoFocus value={adjust.qty} onChange={(e) => setAdjust({ ...adjust, qty: e.target.value })} />
              </Field>
              <Field label="Area">
                <Select value={normalizeArea(adjust.area, adjust.item.area)} onChange={(e) => setAdjust({ ...adjust, area: e.target.value })}>
                  {INVENTORY_AREAS.map((a) => <option key={a} value={a}>{a}</option>)}
                </Select>
              </Field>
            </div>
            {(adjust.type === 'out' || adjust.type === 'waste') && (
              <Field label="Used / taken by" hint={`Leave empty to use your name: ${session.name}`}>
                <Input list="inv-staff-names" value={adjust.usedBy} onChange={(e) => setAdjust({ ...adjust, usedBy: e.target.value })} placeholder={session.name} />
              </Field>
            )}
            <Field label="Reason"><Input list="inv-use-reasons" value={adjust.reason} onChange={(e) => setAdjust({ ...adjust, reason: e.target.value })} placeholder={adjust.type === 'waste' ? 'e.g. Expired / damaged' : adjust.type === 'in' ? 'e.g. Delivery from supplier' : 'e.g. Dispensing prep'} /></Field>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(removeId)}
        title="Delete stock item"
        message="Delete this stock item? Items linked to a medicine or compounding formula cannot be deleted."
        confirmLabel="Delete" danger busy={busy}
        onClose={() => setRemoveId(null)}
        onConfirm={async () => {
          const res = await run(() => api.rpc('inventory.deleteItem', { id: removeId! }), 'Stock item deleted.');
          if (res !== undefined) { setRemoveId(null); void reload(); }
        }}
      />
    </div>
  );
}
