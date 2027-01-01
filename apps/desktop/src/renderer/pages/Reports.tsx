import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, FileText, Layers, Printer } from 'lucide-react';
import { formatNaira, toCsv } from '@vitarx/core';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { todayKey } from '../lib/format';
import { Button, Card, EmptyState, Field, Input, PageHeader, SearchInput, Select, useLoad, useToast } from '../components/ui';
import type { ReportKind, ReportResult } from '../../shared/types';

type ReportDef = { value: ReportKind; label: string };
const REPORT_GROUPS: Array<{ label: string; reports: ReportDef[] }> = [
  {
    label: 'Orders & transactions',
    reports: [
      { value: 'transactions', label: 'Transaction details (all orders)' },
      { value: 'order_items', label: 'Order item details (every item sold)' },
      { value: 'sales_summary', label: 'Daily sales summary' },
    ],
  },
  {
    label: 'Sales analysis',
    reports: [
      { value: 'best_sellers', label: 'Best-selling items' },
      { value: 'least_sellers', label: 'Least-selling items' },
      { value: 'by_payment', label: 'Sales by payment method' },
      { value: 'by_category', label: 'Sales by category' },
    ],
  },
  {
    label: 'Staff',
    reports: [
      { value: 'by_cashier', label: 'Sales by staff' },
    ],
  },
  {
    label: 'Patients',
    reports: [
      { value: 'top_patients', label: 'Top patients (by total spent)' },
    ],
  },
  {
    label: 'Money, stock & expenses',
    reports: [
      { value: 'profit_loss', label: 'Profit & loss' },
      { value: 'expenses', label: 'Expenses' },
      { value: 'inventory', label: 'Stock & inventory' },
    ],
  },
];
const ALL_REPORTS: ReportKind[] = REPORT_GROUPS.flatMap((g) => g.reports.map((r) => r.value));

const MONEY_COL = /amount|total|revenue|value|balance|cashback|profit|cost|spent|wallet|discount|vat|expenses|price/i;
const WRAP_COL = /items|payments|reason|description/i;

function monthStartKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}
function yearStartKey(): string {
  return `${new Date().getFullYear()}-01-01`;
}

export default function Reports() {
  const { settings } = useApp();
  const toast = useToast();
  const [report, setReport] = useState<ReportKind>('transactions');
  const [selected, setSelected] = useState<ReportKind[]>(['transactions']);
  const [from, setFrom] = useState(todayKey(-6));
  const [to, setTo] = useState(todayKey());
  const [printing, setPrinting] = useState(false);
  const [printData, setPrintData] = useState<ReportResult[] | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [query, setQuery] = useState('');
  const { data, loading } = useLoad<ReportResult>(() => api.rpc('reports.run', { report, from, to }), [report, from, to]);
  const q = query.trim().toLowerCase();
  const shownRows = (data?.rows ?? []).filter((row) => !q || row.some((cell) => String(cell).toLowerCase().includes(q)));
  const generated = useMemo(() => new Date(), [data]);

  // Ticked reports in the same order as the report list.
  const exportKinds = useMemo(() => ALL_REPORTS.filter((k) => selected.includes(k)), [selected]);

  const quick = (f: string, t: string) => { setFrom(f); setTo(t); };

  const pickReport = (k: ReportKind) => {
    setReport(k);
    setSelected((list) => (list.includes(k) ? list : [...list, k]));
  };
  const toggleSelected = (k: ReportKind) => {
    setSelected((list) => (list.includes(k) ? list.filter((x) => x !== k) : [...list, k]));
  };

  const fmtCell = (cell: string | number | null | undefined, column: string): string => {
    if (cell === null || cell === undefined) return '';
    if (typeof cell === 'number') {
      if (MONEY_COL.test(column)) return formatNaira(cell);
      return Number.isInteger(cell) ? cell.toLocaleString() : String(cell);
    }
    return String(cell);
  };

  const loadReports = async (kinds: ReportKind[]): Promise<ReportResult[]> =>
    Promise.all(kinds.map((k) => api.rpc('reports.run', { report: k, from, to })));

  /** CSV rows for one report, with the totals row when the report has totals. */
  const csvRows = (res: ReportResult): Array<Array<string | number>> => {
    const rows: Array<Array<string | number>> = res.rows.map((r) => [...r]);
    if (res.totals && res.totals.some((v) => v !== null && v !== undefined)) {
      rows.push(res.columns.map((_, j) => {
        const v = res.totals![j];
        if (j === 0 && (v === null || v === undefined)) return 'TOTAL';
        return v ?? '';
      }));
    }
    return rows;
  };

  const exportCsv = async () => {
    if (exportKinds.length === 0) return toast('Select at least one report to export.', 'error');
    setExportBusy(true);
    try {
      const results = await loadReports(exportKinds);
      const stamp = new Date().toLocaleString();
      const sections = results.map((res) => [
        settings.pharmacy_name,
        res.title,
        `Period: ${from} to ${to}`,
        `Generated: ${stamp}`,
        '',
        toCsv(res.columns, csvRows(res)),
      ].join('\r\n'));
      const csv = '\uFEFF' + sections.join('\r\n\r\n') + '\r\n';
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = results.length === 1 ? `${exportKinds[0]}_${from}_to_${to}.csv` : `reports_${results.length}_${from}_to_${to}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast(results.length === 1 ? 'CSV exported. Open it in Excel.' : `${results.length} reports exported to one CSV file. Open it in Excel.`, 'ok');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not export the reports.', 'error');
    } finally {
      setExportBusy(false);
    }
  };

  const doPrint = async () => {
    if (exportKinds.length === 0) return toast('Select at least one report to print.', 'error');
    setExportBusy(true);
    try {
      const results = await loadReports(exportKinds);
      setPrintData(results);
      setPrinting(true);
      setTimeout(() => {
        window.print();
        setPrinting(false);
        setPrintData(null);
      }, 150);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not prepare the reports for printing.', 'error');
    } finally {
      setExportBusy(false);
    }
  };

  const firstRow = data?.rows[0] ?? [];
  const numCol = (index: number) => typeof firstRow[index] === 'number';
  const hasTotals = Boolean(data?.totals && data.totals.some((v) => v !== null && v !== undefined));

  return (
    <div className="stack">
      <PageHeader
        title="Reports & Analytics"
        subtitle="Detailed order, staff, sales, stock, expense and profit reports. Tick more than one report to export them together. Only completed (non‑voided, non‑refunded) sales are counted; developer account transactions never show in a report. Item‑level revenue is before sale‑level discounts."
        actions={<>
          <Button onClick={() => void exportCsv()} disabled={!data || exportKinds.length === 0 || exportBusy}><Download size={15} /> Export CSV{exportKinds.length > 1 ? ` (${exportKinds.length})` : ''}</Button>
          <Button variant="primary" onClick={() => void doPrint()} disabled={!data || exportKinds.length === 0 || exportBusy}><Printer size={15} /> Print / PDF{exportKinds.length > 1 ? ` (${exportKinds.length})` : ''}</Button>
        </>}
      />

      <Card>
        <div className="row wrap" style={{ gap: 12, alignItems: 'flex-end' }}>
          <Field label="Report">
            <Select value={report} onChange={(e) => pickReport(e.target.value as ReportKind)} style={{ minWidth: 290 }}>
              {REPORT_GROUPS.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.reports.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                </optgroup>
              ))}
            </Select>
          </Field>
          <Field label="From"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 160 }} /></Field>
          <Field label="To"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ width: 160 }} /></Field>
          <div className="row wrap" style={{ gap: 6, marginLeft: 'auto' }}>
            <Button size="sm" variant="ghost" onClick={() => quick(todayKey(), todayKey())}>Today</Button>
            <Button size="sm" variant="ghost" onClick={() => quick(todayKey(-6), todayKey())}>7 days</Button>
            <Button size="sm" variant="ghost" onClick={() => quick(monthStartKey(), todayKey())}>This month</Button>
            <Button size="sm" variant="ghost" onClick={() => quick(yearStartKey(), todayKey())}>This year</Button>
            <Button size="sm" variant="ghost" onClick={() => quick(todayKey(-3650), todayKey())}>All time</Button>
          </div>
        </div>
      </Card>

      <Card>
        <div className="card-head">
          <div>
            <div className="card-title"><Layers size={17} /> Reports to export</div>
            <div className="card-sub">Tick one or more reports. Export CSV and Print / PDF include every ticked report. The report in the menu above is shown on this page.</div>
          </div>
          <div className="row wrap" style={{ gap: 6 }}>
            <Button size="sm" variant="ghost" onClick={() => setSelected([...ALL_REPORTS])}>Select all</Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected([report])}>Only shown report</Button>
          </div>
        </div>
        <div className="stack" style={{ gap: 10 }}>
          {REPORT_GROUPS.map((g) => (
            <div key={g.label}>
              <div className="small muted bold" style={{ marginBottom: 5 }}>{g.label}</div>
              <div className="row wrap" style={{ gap: 6 }}>
                {g.reports.map((r) => {
                  const on = selected.includes(r.value);
                  return (
                    <label
                      key={r.value}
                      className="pill"
                      style={{
                        cursor: 'pointer', gap: 6, display: 'inline-flex', alignItems: 'center',
                        border: on ? '1px solid #059669' : '1px solid transparent',
                        background: on ? 'rgba(5,150,105,0.14)' : 'var(--surface)',
                      }}
                    >
                      <input type="checkbox" checked={on} onChange={() => toggleSelected(r.value)} />
                      {r.label}
                    </label>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        <div className="small muted" style={{ marginTop: 10 }}>
          {exportKinds.length === 0
            ? 'Select at least one report to export.'
            : `${exportKinds.length} report${exportKinds.length === 1 ? '' : 's'} selected for export${exportKinds.length > 1 ? ' (one CSV file and one print job with every selected report)' : ''}.`}
        </div>
      </Card>

      {data && (
        <div className="card report-head">
          <div>
            <div className="report-rest">{settings.pharmacy_name}</div>
            <div className="report-title">{data.title}</div>
            <div className="report-period">Period: {from} to {to}</div>
          </div>
          <div className="report-side">
            <span className="pill info">{shownRows.length} of {data.rows.length} rows</span>
            <span className="small muted">Generated {generated.toLocaleString()}</span>
          </div>
        </div>
      )}

      {data && data.summary.length > 0 && (
        <div className="row wrap" style={{ gap: 10 }}>
          {data.summary.map((s) => (
            <div key={s.label} className="card" style={{ padding: '12px 18px', minWidth: 190, flex: '1 1 190px' }}>
              <div className="small muted">{s.label}</div>
              <div style={{ fontSize: 21, fontWeight: 780, letterSpacing: '-0.4px' }}>{s.value}</div>
            </div>
          ))}
        </div>
      )}

      <div className="card row wrap" style={{ gap: 8, alignItems: 'center' }}>
        <SearchInput value={query} onChange={setQuery} placeholder="Search in report rows (staff, receipt, item, patient, table…)" />
        <span className="pill info">{shownRows.length} of {data?.rows.length ?? 0} rows</span>
        {query && <Button size="sm" variant="ghost" onClick={() => setQuery('')}>Clear search</Button>}
      </div>

      <Card style={{ padding: 10 }}>
        {loading || !data ? (
          <div className="empty">Loading report…</div>
        ) : data.rows.length === 0 ? (
          <EmptyState title="No data for this period" hint="Try a wider date range or another report." />
        ) : shownRows.length === 0 ? (
          <EmptyState title="No rows match your search" hint="Change the search text to see more rows." />
        ) : (
          <div className="table-wrap">
            <table className="data-table report-table">
              <thead>
                <tr>
                  <th style={{ width: 46 }}>#</th>
                  {data.columns.map((c, i) => (
                    <th key={c} style={{ textAlign: numCol(i) ? 'right' : 'left' }}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shownRows.map((row, i) => (
                  <tr key={i}>
                    <td className="small muted">{i + 1}</td>
                    {row.map((cell, j) => (
                      <td
                        key={j}
                        className={`${numCol(j) ? 'num' : ''} ${WRAP_COL.test(data.columns[j] ?? '') ? 'wrap-cell' : ''}`.trim()}
                      >
                        {fmtCell(cell, data.columns[j] ?? '')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
              {hasTotals && data.totals && (
                <tfoot>
                  <tr className="report-total-row">
                    <td />
                    {data.columns.map((c, j) => (
                      <td key={c} className={numCol(j) ? 'num' : ''}>
                        {j === 0 && (data.totals![0] === null || data.totals![0] === undefined) ? 'TOTAL' : fmtCell(data.totals![j], c)}
                      </td>
                    ))}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </Card>

      {printing && printData && createPortal(
        <div className="print-area">
          {printData.map((res, idx) => {
            const printFirst = res.rows[0] ?? [];
            const printNum = (index: number) => typeof printFirst[index] === 'number';
            const printTotals = Boolean(res.totals && res.totals.some((v) => v !== null && v !== undefined));
            return (
              <div key={res.title} className="report-print" style={{ pageBreakAfter: idx < printData.length - 1 ? 'always' : 'auto' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', borderBottom: '2px solid #333', paddingBottom: 10, marginBottom: 12 }}>
                  <div>
                    <div style={{ fontSize: 18, fontWeight: 800 }}>{settings.pharmacy_name}</div>
                    <div style={{ fontSize: 15, fontWeight: 700, marginTop: 4 }}>{res.title}</div>
                    <div style={{ fontSize: 11, color: '#555' }}>Period: {from} to {to}</div>
                  </div>
                  <div style={{ fontSize: 10, color: '#666', textAlign: 'right' }}>
                    <div>Generated {generated.toLocaleString()}</div>
                    <div>{res.rows.length} rows</div>
                  </div>
                </div>
                {res.summary.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, marginBottom: 12 }}>
                    {res.summary.map((s) => (
                      <div key={s.label}>
                        <div style={{ fontSize: 10, color: '#666' }}>{s.label}</div>
                        <div style={{ fontSize: 14, fontWeight: 700 }}>{s.value}</div>
                      </div>
                    ))}
                  </div>
                )}
                <table>
                  <thead>
                    <tr>{res.columns.map((c, i) => <th key={c} style={{ textAlign: printNum(i) ? 'right' : 'left' }}>{c}</th>)}</tr>
                  </thead>
                  <tbody>
                    {res.rows.map((row, i) => (
                      <tr key={i}>
                        {row.map((cell, j) => (
                          <td key={j} className={printNum(j) ? 'num' : ''}>{fmtCell(cell, res.columns[j] ?? '')}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                  {printTotals && res.totals && (
                    <tfoot>
                      <tr>
                        {res.columns.map((c, j) => (
                          <td key={c} className={printNum(j) ? 'num' : ''}>
                            {j === 0 && (res.totals![0] === null || res.totals![0] === undefined) ? 'TOTAL' : fmtCell(res.totals![j], c)}
                          </td>
                        ))}
                      </tr>
                    </tfoot>
                  )}
                </table>
                <div style={{ marginTop: 14, fontSize: 10, color: '#666' }}>
                  <FileText size={11} style={{ verticalAlign: -1 }} /> {settings.pharmacy_name} — {res.title} — {from} to {to}. Developer account transactions are not included.
                </div>
              </div>
            );
          })}
        </div>,
        document.body,
      )}
    </div>
  );
}
