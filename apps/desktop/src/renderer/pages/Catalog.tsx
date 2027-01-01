import { useMemo, useState } from 'react';
import { Pencil, Pill as PillIcon, Plus, Tags, Trash2 } from 'lucide-react';
import { can, formatNaira } from '@vitarx/core';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { initials } from '../lib/format';
import { Button, ConfirmDialog, EmptyState, Field, Input, Modal, PageHeader, Pill, SearchInput, Select, Toggle, useAction, useLoad, useToast } from '../components/ui';
import type { CategoryRow, InventoryItemRow, ProductRow } from '../../shared/types';

interface ProductForm {
  id?: string;
  name: string;
  categoryId: string;
  sku: string;
  genericName: string;
  strength: string;
  form: string;
  rxRequired: boolean;
  price: string;
  cost: string;
  sizes: Array<{ name: string; price: string }>;
  image: string;
  available: boolean;
  isSpecial: boolean;
  specialPrice: string;
  stockItemId: string;
  recipe: Array<{ itemId: string; qty: string }>;
}

const PALETTE = ['#059669', '#0d9488', '#10b981', '#34d399', '#047857', '#14b8a6', '#065f46', '#6ee7b7'];
const DOSAGE_FORMS = ['Tablet', 'Capsule', 'Syrup', 'Suspension', 'Injection', 'Inhaler', 'Cream', 'Ointment', 'Drops', 'Sachet', 'Pack', 'Box'];

export default function Catalog() {
  const { session } = useApp();
  const canManage = can(session.role, 'catalog.manage');
  const toast = useToast();
  const { data, reload } = useLoad(() => api.rpc('catalog.list'), []);
  const invRes = useLoad(() => api.rpc('inventory.list'), []);
  const stockRes = useLoad(() => api.rpc('inventory.availability'), []);
  const [query, setQuery] = useState('');
  const [catFilter, setCatFilter] = useState('all');
  const [availFilter, setAvailFilter] = useState('all');
  const [form, setForm] = useState<ProductForm | null>(null);
  const [catForm, setCatForm] = useState<{ id?: string; name: string; color: string } | null>(null);
  const [removeProduct, setRemoveProduct] = useState<string | null>(null);
  const [removeCategory, setRemoveCategory] = useState<string | null>(null);
  const { busy, run } = useAction();

  const categories: CategoryRow[] = data?.categories ?? [];
  const products: ProductRow[] = data?.products ?? [];
  const stockItems: InventoryItemRow[] = invRes.data?.items ?? [];
  const stockByProduct = useMemo(
    () => new Map((stockRes.data ?? []).map((s) => [s.productId, s])),
    [stockRes.data],
  );

  const catById = (id: string | null) => categories.find((c) => c.id === id);
  const filtered = products.filter((p) => {
    if (catFilter !== 'all' && p.category_id !== catFilter) return false;
    if (availFilter === 'on' && !p.available) return false;
    if (availFilter === 'off' && p.available) return false;
    if (availFilter === 'special' && !p.is_special) return false;
    const q = query.trim().toLowerCase();
    return !q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || (p.generic_name ?? '').toLowerCase().includes(q);
  });

  const openProduct = async (p?: ProductRow) => {
    if (!p) {
      setForm({ name: '', categoryId: categories[0]?.id ?? '', sku: '', genericName: '', strength: '', form: 'Tablet', rxRequired: false, price: '', cost: '', sizes: [], image: '', available: true, isSpecial: false, specialPrice: '', stockItemId: '', recipe: [] });
      return;
    }
    let recipe: Array<{ itemId: string; qty: string }> = [];
    try {
      const rows = await api.rpc('catalog.getRecipe', { productId: p.id });
      recipe = rows.map((r) => ({ itemId: r.item_id, qty: String(r.qty) }));
    } catch { /* ignore */ }
    let sizes: Array<{ name: string; price: string }> = [];
    try { sizes = (JSON.parse(p.sizes_json) as Array<{ name: string; price: number }>).map((s) => ({ name: s.name, price: String(s.price) })); } catch { /* ignore */ }
    setForm({
      id: p.id, name: p.name, categoryId: p.category_id ?? '', sku: p.sku,
      genericName: p.generic_name ?? '', strength: p.strength ?? '', form: p.form || 'Tablet', rxRequired: p.rx_required === 1,
      price: String(p.price), cost: String(p.cost), sizes,
      image: p.image, available: p.available === 1, isSpecial: p.is_special === 1, specialPrice: p.special_price != null ? String(p.special_price) : '',
      stockItemId: p.stock_item_id ?? '', recipe,
    });
  };

  const saveProduct = async () => {
    if (!form) return;
    if (!form.name.trim()) return toast('Enter the product name.', 'error');
    if (!(Number(form.price) >= 0) || form.price === '') return toast('Enter a selling price.', 'error');
    const res = await run(() => api.rpc('catalog.saveProduct', {
      id: form.id, name: form.name.trim(), categoryId: form.categoryId || null, sku: form.sku.trim(),
      genericName: form.genericName.trim(), strength: form.strength.trim(), form: form.form || 'Tablet', rxRequired: form.rxRequired,
      price: Number(form.price), cost: Number(form.cost) || 0,
      sizes: form.sizes.filter((s) => s.name.trim() && s.price !== '').map((s) => ({ name: s.name.trim(), price: Number(s.price) })),
      image: form.image.trim(), available: form.available, isSpecial: form.isSpecial,
      specialPrice: form.isSpecial && form.specialPrice !== '' ? Number(form.specialPrice) : null,
      stockItemId: form.stockItemId || null,
      recipe: form.recipe.filter((r) => r.itemId && Number(r.qty) > 0).map((r) => ({ itemId: r.itemId, qty: Number(r.qty) })),
    }), form.id ? 'Medicine updated.' : 'Medicine added to the drug catalog.');
    if (res) { setForm(null); void reload(); void invRes.reload(); void stockRes.reload(); }
  };

  const saveCategory = async () => {
    if (!catForm) return;
    if (!catForm.name.trim()) return toast('Enter a category name.', 'error');
    const res = await run(() => api.rpc('catalog.saveCategory', { id: catForm.id, name: catForm.name.trim(), color: catForm.color, sort: categories.length + 1 }), 'Category saved.');
    if (res) { setCatForm(null); void reload(); }
  };

  return (
    <div className="stack">
      <PageHeader
        title="Drug Catalog"
        subtitle={`${products.length} medicines and supplies in ${categories.length} categories · set generic name, strength, dosage form, pack sizes, Rx-only status and stock batch`}
        actions={<>
          <SearchInput value={query} onChange={setQuery} placeholder="Search medicine, generic or code…" />
          {canManage && <Button variant="success" onClick={() => setCatForm({ name: '', color: PALETTE[categories.length % PALETTE.length] })}><Tags size={15} /> New category</Button>}
          {canManage && <Button variant="success" onClick={() => void openProduct()}><Plus size={15} /> New medicine</Button>}
        </>}
      />

      {!canManage && (
        <div className="banner info"><Tags size={15} /> The drug catalog is read-only for your role. Only the administrator or a manager can add, edit or delete medicines and prices.</div>
      )}

      <div className="row wrap" style={{ gap: 7 }}>
        <Select value={availFilter} onChange={(e) => setAvailFilter(e.target.value)} style={{ width: 170 }} aria-label="Filter catalog by availability">
          <option value="all">All medicines</option>
          <option value="on">On sale only</option>
          <option value="off">Off sale only</option>
          <option value="special">Promo price</option>
        </Select>
        <button className={`cat-chip ${catFilter === 'all' ? 'on' : ''}`} onClick={() => setCatFilter('all')}>All medicines</button>
        {categories.map((c) => (
          <span key={c.id} className="row" style={{ gap: 2 }}>
            <button className={`cat-chip ${catFilter === c.id ? 'on' : ''}`} onClick={() => setCatFilter(c.id)}>
              <span className="cat-dot" style={{ background: catFilter === c.id ? '#fff' : c.color }} />{c.name}
            </button>
            {canManage && <button className="btn btn-edit btn-icon btn-sm" title="Edit category" onClick={() => setCatForm({ id: c.id, name: c.name, color: c.color })}><Pencil size={12} /></button>}
          </span>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="card"><EmptyState title="No medicines here" hint="Add a medicine or choose another category." /></div>
      ) : (
        <div className="product-grid" style={{ overflow: 'visible', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))' }}>
          {filtered.map((p) => {
            const cat = catById(p.category_id);
            const price = p.is_special && p.special_price != null ? p.special_price : p.price;
            const sizes = (() => { try { return JSON.parse(p.sizes_json) as Array<{ name: string; price: number }>; } catch { return []; } })();
            const st = stockByProduct.get(p.id);
            return (
              <div key={p.id} className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="row" style={{ gap: 10 }}>
                  <div className="avatar cat-avatar" style={{ background: cat?.color ?? '#059669', overflow: 'hidden' }}>
                    {p.image ? <img src={p.image} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : initials(p.name)}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="bold" style={{ lineHeight: 1.2 }}>{p.name} {p.rx_required === 1 && <Pill tone="warn">Rx</Pill>}</div>
                    <div className="muted small">{p.generic_name ? `${p.generic_name}${p.strength ? ` · ${p.strength}` : ''}${p.form ? ` · ${p.form}` : ''}` : `${cat?.name ?? 'Uncategorised'}${p.sku ? ` · ${p.sku}` : ''}`}</div>
                  </div>
                  {p.available ? <Pill tone="ok">On sale</Pill> : <Pill tone="danger">Off</Pill>}
                </div>
                <div className="row between">
                  <div>
                    <div className="bold" style={{ color: 'var(--accent-ink)', fontSize: 16 }}>{formatNaira(price)}</div>
                    {p.is_special && p.special_price != null && <div className="muted small" style={{ textDecoration: 'line-through' }}>{formatNaira(p.price)}</div>}
                  </div>
                  <div className="muted small" style={{ textAlign: 'right' }}>
                    {p.is_special && <Pill tone="warn">Special</Pill>}
                    <div>Cost {formatNaira(p.cost)}</div>
                  </div>
                </div>
                {sizes.length > 0 && <div className="muted small">Packs: {sizes.map((s) => `${s.name} ${formatNaira(s.price)}`).join(' · ')}</div>}
                {st && (st.left <= 0
                  ? <div><Pill tone="danger">Out of stock</Pill></div>
                  : <div className="muted small">Sale link: {st.left} {st.unit} left of {st.itemName}</div>)}
                {canManage && (
                  <div className="row" style={{ gap: 6, marginTop: 'auto' }}>
                    <Button size="sm" variant="edit" onClick={() => void openProduct(p)}><Pencil size={13} /> Edit</Button>
                    <Button size="sm" variant="danger" onClick={() => setRemoveProduct(p.id)}><Trash2 size={13} /> Delete</Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Product modal */}
      <Modal
        open={Boolean(form)}
        onClose={() => setForm(null)}
        title={form?.id ? 'Edit medicine' : 'New medicine'}
        subtitle="Prices are in Naira. Cost price is used for profit reports. Rx-only medicines need a prescription."
        wide
        footer={<><Button variant="ghost" onClick={() => setForm(null)}>Cancel</Button><Button variant={form?.id ? 'edit' : 'success'} loading={busy} onClick={() => void saveProduct()}><PillIcon size={15} /> Save medicine</Button></>}
      >
        {form && (
          <div className="form-stack">
            <div className="form-row">
              <Field label="Medicine name"><Input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Paracetamol 500mg" /></Field>
              <Field label="Category">
                <Select value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
                  <option value="">Uncategorised</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
            </div>
            <div className="form-row">
              <Field label="Generic name"><Input value={form.genericName} onChange={(e) => setForm({ ...form, genericName: e.target.value })} placeholder="e.g. Paracetamol" /></Field>
              <Field label="Strength"><Input value={form.strength} onChange={(e) => setForm({ ...form, strength: e.target.value })} placeholder="e.g. 500mg" /></Field>
            </div>
            <div className="form-row">
              <Field label="Dosage form">
                <Select value={form.form} onChange={(e) => setForm({ ...form, form: e.target.value })}>
                  {DOSAGE_FORMS.map((f) => <option key={f} value={f}>{f}</option>)}
                </Select>
              </Field>
              <Field label="Prescription only" hint="Rx-only medicine: staff sell it at the till as a Prescription order and link the prescription.">
                <div className="row" style={{ minHeight: 40 }}><Toggle checked={form.rxRequired} onChange={(v) => setForm({ ...form, rxRequired: v })} /><span className="small bold">{form.rxRequired ? 'Rx-only medicine' : 'Over the counter'}</span></div>
              </Field>
            </div>
            <div className="form-row">
              <Field label="Selling price (₦)"><Input type="number" min={0} value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} /></Field>
              <Field label="Cost price (₦)"><Input type="number" min={0} value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} /></Field>
            </div>
            <div className="form-row">
              <Field label="Product code / barcode"><Input value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} placeholder="VRX-A01" /></Field>
              <Field label="Image URL (optional)"><Input value={form.image} onChange={(e) => setForm({ ...form, image: e.target.value })} placeholder="https://…" /></Field>
            </div>

            <div className="row wrap" style={{ gap: 16 }}>
              <div className="row"><Toggle checked={form.available} onChange={(v) => setForm({ ...form, available: v })} /><span className="small bold">Available for sale</span></div>
              <div className="row"><Toggle checked={form.isSpecial} onChange={(v) => setForm({ ...form, isSpecial: v })} /><span className="small bold">Promo price</span></div>
              {form.isSpecial && <Input type="number" min={0} placeholder="Promo price (₦)" value={form.specialPrice} onChange={(e) => setForm({ ...form, specialPrice: e.target.value })} style={{ width: 170 }} />}
            </div>

            <Field label="Pack sizes (optional)">
              <div className="stack" style={{ gap: 6 }}>
                {form.sizes.map((s, i) => (
                  <div className="row" key={i} style={{ gap: 6 }}>
                    <Input placeholder="Pack name (e.g. 30 Tablets)" value={s.name} onChange={(e) => setForm({ ...form, sizes: form.sizes.map((x, idx) => idx === i ? { ...x, name: e.target.value } : x) })} />
                    <Input type="number" min={0} placeholder="Price" value={s.price} onChange={(e) => setForm({ ...form, sizes: form.sizes.map((x, idx) => idx === i ? { ...x, price: e.target.value } : x) })} style={{ width: 140 }} />
                    <Button size="sm" variant="danger" title="Remove size" onClick={() => setForm({ ...form, sizes: form.sizes.filter((_, idx) => idx !== i) })}><Trash2 size={14} /></Button>
                  </div>
                ))}
                <Button size="sm" variant="success" onClick={() => setForm({ ...form, sizes: [...form.sizes, { name: '', price: '' }] })}><Plus size={13} /> Add pack size</Button>
              </div>
            </Field>

            <div className="form-row">
              <Field label="Stock batch item" hint="Deduct 1 unit (pack, bottle, vial) from this stock item per sale.">
                <Select value={form.stockItemId} onChange={(e) => setForm({ ...form, stockItemId: e.target.value })}>
                  <option value="">None</option>
                  {stockItems.map((it) => <option key={it.id} value={it.id}>{it.name} ({it.unit})</option>)}
                </Select>
              </Field>
            </div>

            <Field label="Compounding formula (optional)" hint="For extemporaneous preparations: list the stock items used per sale.">
              <div className="stack" style={{ gap: 6 }}>
                {form.recipe.map((r, i) => (
                  <div className="row" key={i} style={{ gap: 6 }}>
                    <Select value={r.itemId} onChange={(e) => setForm({ ...form, recipe: form.recipe.map((x, idx) => idx === i ? { ...x, itemId: e.target.value } : x) })}>
                      <option value="">Choose stock item…</option>
                      {stockItems.map((it) => <option key={it.id} value={it.id}>{it.name} ({it.unit})</option>)}
                    </Select>
                    <Input type="number" min={0} step="0.01" placeholder="Qty" value={r.qty} onChange={(e) => setForm({ ...form, recipe: form.recipe.map((x, idx) => idx === i ? { ...x, qty: e.target.value } : x) })} style={{ width: 110 }} />
                    <Button size="sm" variant="danger" title="Remove ingredient" onClick={() => setForm({ ...form, recipe: form.recipe.filter((_, idx) => idx !== i) })}><Trash2 size={14} /></Button>
                  </div>
                ))}
                <Button size="sm" variant="success" onClick={() => setForm({ ...form, recipe: [...form.recipe, { itemId: stockItems[0]?.id ?? '', qty: '' }] })}><Plus size={13} /> Add ingredient</Button>
              </div>
            </Field>
          </div>
        )}
      </Modal>

      {/* Category modal */}
      <Modal
        open={Boolean(catForm)}
        onClose={() => setCatForm(null)}
        title={catForm?.id ? 'Edit category' : 'New category'}
        footer={<><Button variant="ghost" onClick={() => setCatForm(null)}>Cancel</Button><Button variant={catForm?.id ? 'edit' : 'success'} loading={busy} onClick={() => void saveCategory()}>Save category</Button>
          {catForm?.id && <Button variant="danger" onClick={() => { setRemoveCategory(catForm.id!); setCatForm(null); }}>Delete</Button>}
        </>}
      >
        {catForm && (
          <div className="form-stack">
            <Field label="Category name"><Input autoFocus value={catForm.name} onChange={(e) => setCatForm({ ...catForm, name: e.target.value })} placeholder="e.g. Dermatology" /></Field>
            <Field label="Colour">
              <div className="row wrap" style={{ gap: 8 }}>
                {PALETTE.map((c) => (
                  <button key={c} onClick={() => setCatForm({ ...catForm, color: c })} style={{ width: 30, height: 30, borderRadius: 12, background: c, border: catForm.color === c ? '3px solid #10231c' : '2px solid #fff', cursor: 'pointer' }} />
                ))}
              </div>
            </Field>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(removeProduct)}
        title="Delete product"
        message="Remove this medicine from the drug catalog? Past sales keep their records."
        confirmLabel="Delete" danger busy={busy}
        onClose={() => setRemoveProduct(null)}
        onConfirm={async () => {
          const res = await run(() => api.rpc('catalog.deleteProduct', { id: removeProduct! }), 'Product deleted.');
          if (res !== undefined) { setRemoveProduct(null); void reload(); }
        }}
      />
      <ConfirmDialog
        open={Boolean(removeCategory)}
        title="Delete category"
        message="Delete this category? It must have no products."
        confirmLabel="Delete" danger busy={busy}
        onClose={() => setRemoveCategory(null)}
        onConfirm={async () => {
          const res = await run(() => api.rpc('catalog.deleteCategory', { id: removeCategory! }), 'Category deleted.');
          if (res !== undefined) { setRemoveCategory(null); void reload(); }
        }}
      />
    </div>
  );
}
