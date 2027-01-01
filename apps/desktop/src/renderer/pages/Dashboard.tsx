import { useEffect, useState } from 'react';
import { AlertTriangle, ClipboardList, Banknote, Clock, CreditCard, Pill as PillIcon, Landmark, Receipt, ShoppingBag, Users, Wallet } from 'lucide-react';
import { formatNaira, type SyncStatus } from '@vitarx/core';
import { api } from '../lib/api';
import { useApp, type PageKey } from '../lib/app-context';
import { fmtTime, timeAgo } from '../lib/format';
import { Button, Card, EmptyState, PageHeader, Pill, SearchInput, useLoad } from '../components/ui';
import { MyAttendanceCard, TeamAttendanceToday } from '../components/AttendanceCard';
import type { BusinessDashboard, CashierDashboard, DashboardSummary, StaffDashboard } from '../../shared/types';

function BarChart({ week }: { week: Array<{ date: string; total: number }> }) {
  const maxWeek = Math.max(1, ...week.map((w) => w.total));
  return (
    <div className="bar-chart">
      {week.map((w) => (
        <div className="bar-col" key={w.date} title={`${w.date}: ${formatNaira(w.total)}`}>
          <div className="bar" style={{ height: `${Math.max(3, (w.total / maxWeek) * 100)}%` }} />
          <div className="bar-label">{new Date(`${w.date}T12:00:00`).toLocaleDateString([], { weekday: 'short' })}</div>
        </div>
      ))}
    </div>
  );
}

export default function Dashboard() {
  const { session, navigate } = useApp();
  const { data, loading, reload } = useLoad<DashboardSummary>(() => api.rpc('dashboard.summary'), []);

  // Refresh often so same-network status and the next-shift countdown stay current.
  useEffect(() => {
    const timer = setInterval(() => { void reload(); }, 30_000);
    return () => clearInterval(timer);
  }, [reload]);

  if (!data) {
    return (
      <div className="stack">
        <PageHeader title={`Welcome back, ${session.name.split(' ')[0]}`} subtitle="Loading your dashboard…" />
        {loading && <div className="muted">Loading…</div>}
      </div>
    );
  }
  if (data.kind === 'cashier') return <CashierView data={data} name={session.name} navigate={navigate} reload={reload} />;
  if (data.kind === 'staff') return <StaffView data={data} name={session.name} navigate={navigate} role={session.role} reload={reload} />;
  return <BusinessView data={data} name={session.name} role={session.role} navigate={navigate} loading={loading} reload={reload} />;
}

// ---------------------------------------------------------------------------
// Admin / manager / developer: full business overview
// ---------------------------------------------------------------------------

function BusinessView({ data: d, name, role, navigate, loading, reload }: {
  data: BusinessDashboard; name: string; role: string; navigate: (p: PageKey) => void; loading: boolean; reload: () => Promise<void>;
}) {
  const { license } = useApp();
  const syncRes = useLoad<SyncStatus>(() => api.rpc('sync.status').catch(() => null as unknown as SyncStatus), []);
  const sync = role === 'dev' ? syncRes.data : null;
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const recentSales = d.recentSales.filter((s) => !q || s.receipt_no.toLowerCase().includes(q) || s.cashier_name.toLowerCase().includes(q) || (s.patient_name ?? '').toLowerCase().includes(q));
  const topPatients = d.topPatients.filter((c) => !q || c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q) || c.phone.includes(q));

  return (
    <div className="stack">
      <PageHeader
        title={`Welcome back, ${name.split(' ')[0]}`}
        subtitle={
          role === 'admin' ? 'Business overview for VitaRx Pharmacy.'
            : role === 'dev' ? 'Developer overview of VitaRx Pharmacy.'
              : 'Operations overview for VitaRx Pharmacy.'
        }
        actions={
          <>
            <Button variant="success" onClick={() => navigate('pos')}><ShoppingBag size={15} /> New sale</Button>
            <Button variant="ghost" onClick={() => navigate('reports')}><Receipt size={15} /> Reports</Button>
          </>
        }
      />

      {(role === 'admin' || role === 'manager') && license.state === 'expiring' && (
        <div className="banner warn">
          <AlertTriangle size={16} /> Your subscription ends in {license.daysLeft} day{license.daysLeft === 1 ? '' : 's'}. Renew before {license.expiresAt ? new Date(license.expiresAt).toLocaleDateString() : 'expiry'} to keep all devices unlocked.
          <span className="spacer" />
          <Button size="sm" variant="primary" onClick={() => navigate('license')}>Open license</Button>
        </div>
      )}

      {d.lowStockItems.length > 0 && (
        <div className="banner warn">
          <AlertTriangle size={16} />
          <span><span className="bold">Low stock alert:</span> {d.lowStockItems.slice(0, 4).map((it) => `${it.name} (${it.qty} ${it.unit} left · ${it.area || 'Dispensing'})`).join(', ')}{d.lowStockItems.length > 4 ? ` and ${d.lowStockItems.length - 4} more` : ''}.</span>
          <span className="spacer" />
          <Button size="sm" variant="primary" onClick={() => navigate('inventory')}>Open inventory</Button>
        </div>
      )}

      <div className="stat-grid">
        <div className="card stat">
          <div className="stat-icon"><Banknote size={18} /></div>
          <div className="stat-label">Today's revenue</div>
          <div className="stat-value">{formatNaira(d.today.total)}</div>
          <div className="stat-hint">{d.today.orders} paid order{d.today.orders === 1 ? '' : 's'}</div>
        </div>
        <div className="card stat">
          <div className="stat-icon" style={{ background: 'linear-gradient(135deg,#10b981,#047857)' }}><Receipt size={18} /></div>
          <div className="stat-label">Average ticket</div>
          <div className="stat-value">{formatNaira(d.today.avgTicket)}</div>
          <div className="stat-hint">per order today</div>
        </div>
        <div className="card stat">
          <div className="stat-icon" style={{ background: 'linear-gradient(135deg,#34d399,#059669)' }}><PillIcon size={18} /></div>
          <div className="stat-label">Awaiting dispensing</div>
          <div className="stat-value">{d.kot.pending + d.kot.preparing}</div>
          <div className="stat-hint">{d.prescriptions.pending} prescription{d.prescriptions.pending === 1 ? '' : 's'} pending · {d.kot.ready} ready</div>
        </div>
        <div className="card stat">
          <div className="stat-icon" style={{ background: 'linear-gradient(135deg,#0d9488,#065f46)' }}><Users size={18} /></div>
          <div className="stat-label">Patients</div>
          <div className="stat-value">{d.counts.patients}</div>
          <div className="stat-hint">{d.counts.continuousPatients} on continuous treatment</div>
        </div>
      </div>

      <MyAttendanceCard me={d.myAttendance} onChanged={() => { void reload(); }} />

      <TeamAttendanceToday attendance={d.attendance} onOpen={() => navigate('shifts')} />

      <div className="grid-2">
        <Card>
          <div className="card-head">
            <div>
              <div className="card-title">Last 7 days</div>
              <div className="card-sub">Completed sales per day</div>
            </div>
            <Pill tone="ok">{formatNaira(d.week.reduce((a, w) => a + w.total, 0))}</Pill>
          </div>
          <BarChart week={d.week} />
        </Card>

        <Card>
          <div className="card-head">
            <div>
              <div className="card-title">Stock alerts</div>
              <div className="card-sub">{d.counts.lowStock} item{d.counts.lowStock === 1 ? '' : 's'} at or below the low-stock level</div>
            </div>
            <Button size="sm" variant="ghost" onClick={() => navigate('inventory')}>Inventory</Button>
          </div>
          {d.lowStockItems.length === 0 ? (
            <EmptyState title="All stock levels are healthy" hint="Low stock items will appear here automatically." />
          ) : (
            <div className="stack" style={{ gap: 8 }}>
              {d.lowStockItems.map((it) => (
                <div key={it.id} className="row between" style={{ padding: '8px 12px', borderRadius: 14, background: 'var(--surface)' }}>
                  <div>
                    <div className="bold small">{it.name}</div>
                    <div className="muted small">{it.area || 'Dispensing'} · Low level: {it.low_stock} {it.unit}</div>
                  </div>
                  <Pill tone={it.qty <= 0 ? 'danger' : 'warn'}>{it.qty} {it.unit} left</Pill>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <div className="card row wrap" style={{ gap: 8, alignItems: 'center' }}>
        <SearchInput value={query} onChange={setQuery} placeholder="Search recent sales and patients…" />
        <span className="pill info">{recentSales.length} sales · {topPatients.length} patients</span>
        {query && <Button size="sm" variant="ghost" onClick={() => setQuery('')}>Clear search</Button>}
      </div>

      <div className="grid-2">
        <Card>
          <div className="card-head">
            <div>
              <div className="card-title">Recent sales</div>
              <div className="card-sub">Latest completed orders from all cashiers</div>
            </div>
            <Button size="sm" variant="ghost" onClick={() => navigate('reports')}>View reports</Button>
          </div>
          {d.recentSales.length === 0 ? (
            <EmptyState title="No sales yet" hint="Open the Point of Sale and take your first order." />
          ) : recentSales.length === 0 ? (
            <EmptyState title="No sales match your search" hint="Change the search text." />
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead><tr><th>Receipt</th><th>Cashier</th><th>Time</th><th className="num">Total</th></tr></thead>
                <tbody>
                  {recentSales.map((s) => (
                    <tr key={s.id}>
                      <td className="mono strong">{s.receipt_no}</td>
                      <td>{s.cashier_name}</td>
                      <td className="muted">{fmtTime(s.created_at)}</td>
                      <td className="num strong">{formatNaira(s.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card>
          <div className="card-head">
            <div>
              <div className="card-title">Top patients</div>
              <div className="card-sub">By total spent at the pharmacy</div>
            </div>
            <Button size="sm" variant="ghost" onClick={() => navigate('patients')}>All patients</Button>
          </div>
          {d.topPatients.length === 0 ? (
            <EmptyState title="No patient purchases yet" hint="Link a registered patient to a sale at the till to see them here." />
          ) : topPatients.length === 0 ? (
            <EmptyState title="No patients match your search" hint="Change the search text." />
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead><tr><th>Patient</th><th>Care</th><th className="num">Visits</th><th className="num">Spent</th></tr></thead>
                <tbody>
                  {topPatients.map((c) => (
                    <tr key={c.id}>
                      <td><div className="strong">{c.name}</div><div className="muted small">{c.code}</div></td>
                      <td>{c.care_type === 'continuous' ? <Pill tone="ok">Continuous treatment</Pill> : <Pill>Outpatient</Pill>}</td>
                      <td className="num">{c.visits}</td>
                      <td className="num">{formatNaira(c.totalSpent)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      {(role === 'admin' || role === 'manager' || role === 'dev') && (
        <Card>
          <div className="row wrap" style={{ gap: 18 }}>
            <div className="row"><Pill tone={license.state === 'active' ? 'ok' : 'warn'}>License {license.state}</Pill><span className="muted small">Expires {license.expiresAt ? new Date(license.expiresAt).toLocaleDateString() : '—'}</span></div>
            {role === 'dev' && sync && (
              <div className="row"><Pill tone={!sync.enabled ? '' : sync.online ? 'ok' : 'warn'}>{!sync.enabled ? 'Sync off' : sync.online ? 'Online' : 'No internet'}</Pill><span className="muted small">Last sync {timeAgo(sync.last_push_at)}{sync ? ` · ${sync.pending} queued` : ''}</span></div>
            )}
            <div className="spacer" />
            {loading && <span className="muted small">Refreshing…</span>}
          </div>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Cashier: own till and own shift only
// ---------------------------------------------------------------------------

function CashierView({ data: d, name, navigate, reload }: { data: CashierDashboard; name: string; navigate: (p: PageKey) => void; reload: () => Promise<void> }) {
  const totalPrescriptions = d.prescriptions.pending + d.prescriptions.dispensing + d.prescriptions.dispensed;
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const recentSales = d.recentSales.filter((s) => !q || s.receipt_no.toLowerCase().includes(q) || (s.patient_name ?? 'Walk-in').toLowerCase().includes(q));
  return (
    <div className="stack">
      <PageHeader
        title={`Welcome back, ${name.split(' ')[0]}`}
        subtitle="Your till today. Only your own sales are shown here."
        actions={
          <>
            <Button variant="success" onClick={() => navigate('pos')}><ShoppingBag size={15} /> New sale</Button>
            <Button variant="ghost" onClick={() => navigate('prescriptions')}><ClipboardList size={15} /> Prescriptions</Button>
          </>
        }
      />

      <div className="stat-grid">
        <div className="card stat">
          <div className="stat-icon"><Banknote size={18} /></div>
          <div className="stat-label">My sales today</div>
          <div className="stat-value">{formatNaira(d.today.total)}</div>
          <div className="stat-hint">{d.today.orders} order{d.today.orders === 1 ? '' : 's'} taken by you</div>
        </div>
        <div className="card stat">
          <div className="stat-icon" style={{ background: 'linear-gradient(135deg,#10b981,#047857)' }}><Wallet size={18} /></div>
          <div className="stat-label">Cash taken today</div>
          <div className="stat-value">{formatNaira(d.today.cashSales)}</div>
          <div className="stat-hint">Card / transfer: {formatNaira(d.today.nonCashSales)}</div>
        </div>
        <div className="card stat">
          <div className="stat-icon" style={{ background: 'linear-gradient(135deg,#34d399,#059669)' }}><ClipboardList size={18} /></div>
          <div className="stat-label">Prescriptions pending</div>
          <div className="stat-value">{d.prescriptions.pending}</div>
          <div className="stat-hint">{d.prescriptions.dispensing} dispensing · {d.prescriptions.dispensed} dispensed</div>
        </div>
        <div className="card stat">
          <div className="stat-icon" style={{ background: 'linear-gradient(135deg,#0d9488,#065f46)' }}><Clock size={18} /></div>
          <div className="stat-label">Cash drawer</div>
          <div className="stat-value">{d.shift ? 'Open' : 'Not started'}</div>
          <div className="stat-hint">
            {d.shift ? `Since ${fmtTime(d.shift.opened_at)} · float ${formatNaira(d.shift.opening_float)}` : 'Your cash drawer is not open now'}
          </div>
        </div>
      </div>

      <MyAttendanceCard me={d.myAttendance} onChanged={() => { void reload(); }} />

      <div className="grid-2">
        <Card>
          <div className="card-head">
            <div>
              <div className="card-title">My last 7 days</div>
              <div className="card-sub">Your completed sales per day</div>
            </div>
            <Pill tone="ok">{formatNaira(d.week.reduce((a, w) => a + w.total, 0))}</Pill>
          </div>
          <BarChart week={d.week} />
        </Card>

        <Card>
          <div className="card-head">
            <div>
              <div className="card-title">Pharmacy now</div>
              <div className="card-sub">Prescriptions and dispensing tickets your team can act on</div>
            </div>
          </div>
          <div className="stack" style={{ gap: 8 }}>
            <div className="row between" style={{ padding: '8px 12px', borderRadius: 14, background: 'var(--surface)' }}>
              <span className="row small bold"><ClipboardList size={14} /> Prescriptions</span>
              <Pill tone="ok">{d.prescriptions.pending} pending of {totalPrescriptions}</Pill>
            </div>
            <div className="row between" style={{ padding: '8px 12px', borderRadius: 14, background: 'var(--surface)' }}>
              <span className="row small bold"><Users size={14} /> In dispensing</span>
              <span className="row"><Pill tone="warn">{d.prescriptions.dispensing} dispensing</Pill><Pill tone="ok">{d.prescriptions.dispensed} dispensed</Pill></span>
            </div>
            <div className="row between" style={{ padding: '8px 12px', borderRadius: 14, background: 'var(--surface)' }}>
              <span className="row small bold"><ClipboardList size={14} /> Tickets ready to collect</span>
              <Pill tone={d.readyKot > 0 ? 'ok' : ''}>{d.readyKot}</Pill>
            </div>
            <div className="row between" style={{ padding: '8px 12px', borderRadius: 14, background: 'var(--surface)' }}>
              <span className="row small bold"><Landmark size={14} /> My held orders</span>
              <Pill>{d.heldCount}</Pill>
            </div>
          </div>
          <div className="row wrap" style={{ marginTop: 12 }}>
            <Button size="sm" onClick={() => navigate('pos')}><ShoppingBag size={14} /> Open Point of Sale</Button>
            <Button size="sm" variant="ghost" onClick={() => navigate('pharmacist')}><ClipboardList size={14} /> Dispensing</Button>
          </div>
        </Card>
      </div>

      {d.lowStockAlerts.length > 0 && (
        <Card>
          <div className="card-head">
            <div>
              <div className="card-title">Low stock alerts for your area</div>
              <div className="card-sub">Items in your pharmacy areas are running low</div>
            </div>
            <Button size="sm" variant="primary" onClick={() => navigate('inventory')}>Record usage</Button>
          </div>
          <div className="stack" style={{ gap: 8 }}>
            {d.lowStockAlerts.map((it) => (
              <div key={it.id} className="row between" style={{ padding: '8px 12px', borderRadius: 14, background: 'var(--surface)' }}>
                <div><div className="bold small">{it.name}</div><div className="muted small">{it.area} · Low level: {it.low_stock} {it.unit}</div></div>
                <Pill tone={it.qty <= 0 ? 'danger' : 'warn'}>{it.qty} {it.unit} left</Pill>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Card>
        <div className="card-head">
          <div>
            <div className="card-title">My recent sales</div>
            <div className="card-sub">Only orders that you completed</div>
          </div>
          <Button size="sm" variant="ghost" onClick={() => navigate('pos')}><CreditCard size={14} /> Take payment</Button>
        </div>
        <div className="row wrap" style={{ gap: 8, marginBottom: 10 }}>
          <SearchInput value={query} onChange={setQuery} placeholder="Search my sales by receipt or patient…" />
          <span className="pill info">{recentSales.length} of {d.recentSales.length}</span>
        </div>
        {d.recentSales.length === 0 ? (
          <EmptyState title="No sales yet on your profile" hint="Open the Point of Sale and take your first order." />
        ) : recentSales.length === 0 ? (
          <EmptyState title="No sales match your search" hint="Change the search text." />
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Receipt</th><th>Patient</th><th>Time</th><th className="num">Total</th></tr></thead>
              <tbody>
                {recentSales.map((s) => (
                  <tr key={s.id}>
                    <td className="mono strong">{s.receipt_no}</td>
                    <td>{s.patient_name ?? 'Walk-in'}</td>
                    <td className="muted">{fmtTime(s.created_at)}</td>
                    <td className="num strong">{formatNaira(s.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Storekeeper / pharmacist: no money information
// ---------------------------------------------------------------------------

function StaffView({ data: d, name, navigate, role, reload }: {
  data: StaffDashboard; name: string; navigate: (p: PageKey) => void; role: string; reload: () => Promise<void>;
}) {
  return (
    <div className="stack">
      <PageHeader
        title={`Welcome back, ${name.split(' ')[0]}`}
        subtitle={role === 'storekeeper' ? 'Floor and dispensing status for your shift.' : 'Dispensing tickets waiting for you.'}
        actions={
          role === 'storekeeper'
            ? <Button variant="primary" onClick={() => navigate('prescriptions')}><ClipboardList size={15} /> Prescriptions</Button>
            : <Button variant="primary" onClick={() => navigate('pharmacist')}><ClipboardList size={15} /> Dispensing</Button>
        }
      />
      {d.lowStockAlerts.length > 0 && (
        <div className="banner danger">
          <AlertTriangle size={16} />
          <div style={{ flex: 1, minWidth: 200 }}>
            <div className="bold">Low stock alert</div>
            <div className="small" style={{ marginTop: 3 }}>
              {d.lowStockAlerts.slice(0, 5).map((it) => `${it.name}: ${it.qty} ${it.unit} left (${it.area})`).join(' · ')}
            </div>
          </div>
          <Button size="sm" variant="primary" onClick={() => navigate('inventory')}>Open inventory</Button>
        </div>
      )}

      <div className="stat-grid">
        <div className="card stat">
          <div className="stat-icon"><ClipboardList size={18} /></div>
          <div className="stat-label">Pending prescriptions</div>
          <div className="stat-value">{d.prescriptions.pending}</div>
          <div className="stat-hint">waiting to be dispensed</div>
        </div>
        <div className="card stat">
          <div className="stat-icon" style={{ background: 'linear-gradient(135deg,#0d9488,#065f46)' }}><Users size={18} /></div>
          <div className="stat-label">Prescriptions dispensing</div>
          <div className="stat-value">{d.prescriptions.dispensing}</div>
          <div className="stat-hint">{d.prescriptions.dispensed} dispensed in total</div>
        </div>
        <div className="card stat">
          <div className="stat-icon" style={{ background: 'linear-gradient(135deg,#059669,#064e3b)' }}><ClipboardList size={18} /></div>
          <div className="stat-label">Dispensing pending</div>
          <div className="stat-value">{d.kot.pending}</div>
          <div className="stat-hint">{d.kot.preparing} preparing</div>
        </div>
        <div className="card stat">
          <div className="stat-icon" style={{ background: 'linear-gradient(135deg,#10b981,#047857)' }}><Receipt size={18} /></div>
          <div className="stat-label">Ready to collect</div>
          <div className="stat-value">{d.kot.ready}</div>
          <div className="stat-hint">tickets marked ready</div>
        </div>
      </div>

      <MyAttendanceCard me={d.myAttendance} onChanged={() => { void reload(); }} />

      <Card>
        <div className="card-head">
          <div>
            <div className="card-title">Inventory for your area</div>
            <div className="card-sub">{role === 'pharmacist' ? 'Dispensary, cold room and controlled drugs' : 'Retail shelf and dispensary items'} · record what you use</div>
          </div>
          <Button size="sm" variant="ghost" onClick={() => navigate('inventory')}>Open inventory</Button>
        </div>
        {d.lowStockAlerts.length === 0 ? (
          <EmptyState title="All stock levels are OK" hint="Low stock items in your area will show here automatically." />
        ) : (
          <div className="stack" style={{ gap: 8 }}>
            {d.lowStockAlerts.map((it) => (
              <div key={it.id} className="row between" style={{ padding: '8px 12px', borderRadius: 14, background: 'var(--surface)' }}>
                <div><div className="bold small">{it.name}</div><div className="muted small">{it.area} · Low level: {it.low_stock} {it.unit}</div></div>
                <Pill tone={it.qty <= 0 ? 'danger' : 'warn'}>{it.qty} {it.unit} left</Pill>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
