import { useMemo, useState } from 'react';
import { Plus, Trash2, Wallet } from 'lucide-react';
import { formatNaira } from '@vitarx/core';
import { api } from '../lib/api';
import { todayKey } from '../lib/format';
import { Button, ConfirmDialog, EmptyState, Field, Input, Modal, PageHeader, SearchInput, Select, useAction, useLoad, useToast } from '../components/ui';
import type { ExpenseRow } from '../../shared/types';

const CATEGORIES = ['Supplier payment', 'Utilities', 'Staff payment', 'Rent', 'Transport', 'Maintenance', 'Marketing', 'Other'];

export default function Expenses() {
  const toast = useToast();
  const [from, setFrom] = useState(todayKey(-30));
  const [to, setTo] = useState(todayKey());
  const { data, reload } = useLoad(() => api.rpc('expenses.list', { from, to }), [from, to]);
  const [edit, setEdit] = useState<{ id?: string; category: string; description: string; amount: string; method: string; date: string } | null>(null);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [catFilter, setCatFilter] = useState('all');
  const [methodFilter, setMethodFilter] = useState('all');
  const { busy, run } = useAction();
  const allExpenses: ExpenseRow[] = data ?? [];
  const expenses = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allExpenses.filter((e) => {
      if (catFilter !== 'all' && e.category !== catFilter) return false;
      if (methodFilter !== 'all' && e.method !== methodFilter) return false;
      if (!q) return true;
      return e.description.toLowerCase().includes(q) || e.category.toLowerCase().includes(q) || e.date.includes(q) || formatNaira(e.amount).includes(q);
    });
  }, [allExpenses, query, catFilter, methodFilter]);

  const grouped = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of expenses) m.set(e.category, (m.get(e.category) ?? 0) + e.amount);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [expenses]);
  const total = expenses.reduce((a, e) => a + e.amount, 0);

  const save = async () => {
    if (!edit) return;
    if (!edit.category) return toast('Choose a category.', 'error');
    if (!(Number(edit.amount) > 0)) return toast('Enter an amount greater than zero.', 'error');
    const res = await run(
      () => api.rpc('expenses.save', { id: edit.id, category: edit.category, description: edit.description.trim(), amount: Number(edit.amount), method: edit.method, date: edit.date || todayKey() }),
      'Expense saved.',
    );
    if (res) { setEdit(null); void reload(); }
  };

  return (
    <div className="stack">
      <PageHeader
        title="Expenses"
        subtitle="Supplier payments, bills, staff payments and daily running costs."
        actions={
          <>
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 150 }} />
            <span className="muted">to</span>
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ width: 150 }} />
            <Button variant="success" onClick={() => setEdit({ category: CATEGORIES[0], description: '', amount: '', method: 'cash', date: todayKey() })}><Plus size={15} /> Record expense</Button>
          </>
        }
      />

      <div className="grid-2">
        <div className="card stat">
          <div className="stat-icon"><Wallet size={18} /></div>
          <div className="stat-label">Total expenses</div>
          <div className="stat-value">{formatNaira(total)}</div>
          <div className="stat-hint">{expenses.length} record{expenses.length === 1 ? '' : 's'} in this period</div>
        </div>
        <div className="card">
          <div className="card-title" style={{ marginBottom: 10 }}>By category</div>
          {grouped.length === 0 ? <div className="muted small">No expenses in this period.</div> : (
            <div className="stack" style={{ gap: 6 }}>
              {grouped.map(([c, amount]) => (
                <div key={c}>
                  <div className="row between small"><span className="bold">{c}</span><span>{formatNaira(amount)}</span></div>
                  <div style={{ height: 6, borderRadius: 6, background: 'rgba(6,95,70,0.10)', marginTop: 3 }}>
                    <div style={{ height: 6, borderRadius: 6, width: `${total > 0 ? (amount / total) * 100 : 0}%`, background: 'linear-gradient(90deg,#34d399,#059669)' }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="card row wrap" style={{ gap: 8, alignItems: 'center' }}>
        <SearchInput value={query} onChange={setQuery} placeholder="Search description, category or amount…" />
        <Select value={catFilter} onChange={(e) => setCatFilter(e.target.value)} style={{ width: 190 }} aria-label="Filter expenses by category">
          <option value="all">All categories</option>
          {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </Select>
        <Select value={methodFilter} onChange={(e) => setMethodFilter(e.target.value)} style={{ width: 160 }} aria-label="Filter expenses by payment method">
          <option value="all">All methods</option>
          <option value="cash">Cash</option>
          <option value="transfer">Bank transfer</option>
          <option value="pos">POS / Card</option>
        </Select>
        <span className="pill info">{expenses.length} of {allExpenses.length}</span>
      </div>

      <div className="card" style={{ padding: 10 }}>
        {expenses.length === 0 ? <EmptyState title="No expenses found" hint="Record bills and supplier payments, or change the search and filters." /> : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Date</th><th>Category</th><th>Description</th><th>Method</th><th className="num">Amount</th><th></th></tr></thead>
              <tbody>
                {expenses.map((e) => (
                  <tr key={e.id}>
                    <td className="mono">{e.date}</td>
                    <td><b>{e.category}</b></td>
                    <td className="muted">{e.description || '—'}</td>
                    <td>{e.method.toUpperCase()}</td>
                    <td className="num strong">{formatNaira(e.amount)}</td>
                    <td>
                      <div className="row-actions">
                        <Button size="sm" variant="edit" onClick={() => setEdit({ id: e.id, category: e.category, description: e.description, amount: String(e.amount), method: e.method, date: e.date })}>Edit</Button>
                        <Button size="sm" variant="danger" title="Delete" onClick={() => setRemoveId(e.id)}><Trash2 size={14} /></Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        open={Boolean(edit)}
        onClose={() => setEdit(null)}
        title={edit?.id ? 'Edit expense' : 'Record expense'}
        footer={<><Button variant="ghost" onClick={() => setEdit(null)}>Cancel</Button><Button variant={edit?.id ? 'edit' : 'success'} loading={busy} onClick={() => void save()}>Save expense</Button></>}
      >
        {edit && (
          <div className="form-stack">
            <div className="form-row">
              <Field label="Category">
                <Select value={edit.category} onChange={(e) => setEdit({ ...edit, category: e.target.value })}>
                  {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </Select>
              </Field>
              <Field label="Amount (₦)"><Input type="number" min={0} autoFocus value={edit.amount} onChange={(e) => setEdit({ ...edit, amount: e.target.value })} placeholder="0.00" /></Field>
            </div>
            <Field label="Description (optional)"><Input value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} placeholder="e.g. Paid Mama Ngozi for vegetables" /></Field>
            <div className="form-row">
              <Field label="Payment method">
                <Select value={edit.method} onChange={(e) => setEdit({ ...edit, method: e.target.value })}>
                  <option value="cash">Cash</option><option value="transfer">Bank transfer</option><option value="pos">POS / Card</option>
                </Select>
              </Field>
              <Field label="Date"><Input type="date" value={edit.date} onChange={(e) => setEdit({ ...edit, date: e.target.value })} /></Field>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(removeId)}
        title="Delete expense"
        message="Delete this expense record?"
        confirmLabel="Delete"
        danger
        busy={busy}
        onClose={() => setRemoveId(null)}
        onConfirm={async () => {
          const res = await run(() => api.rpc('expenses.delete', { id: removeId! }), 'Expense deleted.');
          if (res !== undefined) { setRemoveId(null); void reload(); }
        }}
      />
    </div>
  );
}
