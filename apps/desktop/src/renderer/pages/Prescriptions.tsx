import { useEffect, useMemo, useState } from 'react';
import { ClipboardList, FilePlus2, Pencil, Trash2 } from 'lucide-react';
import { can } from '@vitarx/core';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { fmtDate, fmtDateTime } from '../lib/format';
import { Button, ConfirmDialog, EmptyState, Field, Input, Modal, PageHeader, Pill, SearchInput, Select, Textarea, useAction, useLoad, useToast } from '../components/ui';
import type { PatientRow, PrescriptionRow } from '../../shared/types';

type RxStatus = PrescriptionRow['status'];
type RxPriority = PrescriptionRow['priority'];

const STATUS_LABEL: Record<RxStatus, string> = {
  pending: 'Pending', dispensing: 'Dispensing', dispensed: 'Dispensed', cancelled: 'Cancelled',
};
const STATUS_TONE: Record<RxStatus, '' | 'ok' | 'warn' | 'danger' | 'info'> = {
  pending: 'warn', dispensing: 'info', dispensed: 'ok', cancelled: 'danger',
};

interface RxForm {
  id?: string;
  rxNo: string;
  patientId: string;
  patientName: string;
  doctorName: string;
  diagnosis: string;
  priority: RxPriority;
  refills: string;
  prescriptionDate: string;
  status: RxStatus;
  note: string;
}

function nextRxNo(existing: PrescriptionRow[]): string {
  const d = new Date();
  const ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const prefix = `RX-${ymd}-`;
  let max = 0;
  for (const r of existing) {
    if (r.rx_no.startsWith(prefix)) {
      const n = Number(r.rx_no.slice(prefix.length));
      if (Number.isFinite(n)) max = Math.max(max, n);
    }
  }
  return `${prefix}${String(max + 1).padStart(4, '0')}`;
}

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export default function Prescriptions() {
  const { session } = useApp();
  const canManage = can(session.role, 'prescriptions.manage');
  const toast = useToast();
  const { data, reload } = useLoad(() => api.rpc('prescriptions.list'), []);
  const patientsRes = useLoad(() => api.rpc('patients.list', {}), []);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [edit, setEdit] = useState<RxForm | null>(null);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const { busy, run } = useAction();

  const patients: PatientRow[] = patientsRes.data ?? [];
  const all = data ?? [];

  // Live update when the pharmacist moves a ticket in the Dispensing Queue.
  useEffect(() => {
    const off = api.onEvent((name) => {
      if (name === 'kot:changed' || name === 'data:changed') void reload();
    });
    return off;
  }, [reload]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (!q) return true;
      return [r.rx_no, r.patient_name, r.doctor_name, r.diagnosis, r.note].join(' ').toLowerCase().includes(q);
    });
  }, [all, query, statusFilter]);

  const openNew = () => setEdit({
    rxNo: nextRxNo(all), patientId: '', patientName: '', doctorName: '', diagnosis: '', priority: 'normal',
    refills: '0', prescriptionDate: todayKey(), status: 'pending', note: '',
  });
  const openEdit = (r: PrescriptionRow) => setEdit({
    id: r.id, rxNo: r.rx_no, patientId: r.patient_id ?? '', patientName: r.patient_name, doctorName: r.doctor_name,
    diagnosis: r.diagnosis ?? '', priority: r.priority === 'urgent' ? 'urgent' : 'normal', refills: String(r.refills ?? 0),
    prescriptionDate: r.prescription_date || todayKey(), status: r.status, note: r.note,
  });

  const save = async () => {
    if (!edit) return;
    if (!edit.rxNo.trim()) return toast('Enter the prescription number.', 'error');
    if (!edit.patientName.trim()) return toast('Enter the patient name.', 'error');
    if (!edit.doctorName.trim()) return toast('Enter the prescribing doctor.', 'error');
    if (!edit.note.trim()) return toast('Enter the prescribed medicines and directions.', 'error');
    const res = await run(() => api.rpc('prescriptions.save', {
      id: edit.id, rxNo: edit.rxNo.trim(), patientId: edit.patientId || null, patientName: edit.patientName.trim(),
      doctorName: edit.doctorName.trim(), diagnosis: edit.diagnosis.trim(), priority: edit.priority,
      refills: Number(edit.refills) || 0, prescriptionDate: edit.prescriptionDate || todayKey(),
      status: edit.status, note: edit.note.trim(),
    }), edit.id ? 'Prescription updated.' : 'Prescription added.');
    if (res) { setEdit(null); void reload(); }
  };

  const changeStatus = async (r: PrescriptionRow, status: RxStatus) => {
    const res = await run(() => api.rpc('prescriptions.setStatus', { id: r.id, status }), `Prescription marked ${STATUS_LABEL[status].toLowerCase()}.`);
    if (res) void reload();
  };

  return (
    <div className="stack">
      <PageHeader
        title="Prescriptions"
        subtitle={`${all.filter((r) => r.status === 'pending').length} pending · ${all.filter((r) => r.status === 'dispensing').length} dispensing · ${all.filter((r) => r.status === 'dispensed').length} dispensed`}
        actions={canManage ? <Button variant="success" onClick={openNew}><FilePlus2 size={15} /> New prescription</Button> : undefined}
      />

      {!canManage && (
        <div className="banner info"><ClipboardList size={15} /> Prescriptions are read-only for your role. Only the administrator, a manager or the dispensing lead can add, edit, dispense or cancel a prescription.</div>
      )}

      <div className="card row wrap" style={{ gap: 8, alignItems: 'center' }}>
        <SearchInput value={query} onChange={setQuery} placeholder="Search Rx number, patient, doctor, diagnosis or medicine…" />
        <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} style={{ width: 180 }} aria-label="Filter prescriptions by status">
          <option value="all">All statuses</option>
          <option value="pending">Pending</option>
          <option value="dispensing">Dispensing</option>
          <option value="dispensed">Dispensed</option>
          <option value="cancelled">Cancelled</option>
        </Select>
        <span className="pill info">{filtered.length} of {all.length}</span>
      </div>

      {all.length === 0 ? (
        <div className="card"><EmptyState title="No prescriptions yet" hint="Add a prescription when a patient brings one in, then link it in the Point of Sale under the Prescription order type." /></div>
      ) : filtered.length === 0 ? (
        <div className="card"><EmptyState title="No prescriptions match" hint="Change the search or status filter." /></div>
      ) : (
        <div className="card" style={{ padding: 10 }}>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Rx number</th><th>Patient</th><th>Prescriber (doctor)</th><th>Diagnosis</th>
                  <th>Medicines and directions</th><th>Refills</th><th>Status</th><th>Date</th><th></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <div className="mono strong">{r.rx_no}</div>
                      {r.priority === 'urgent' && <Pill tone="danger">Urgent</Pill>}
                    </td>
                    <td><div className="strong">{r.patient_name}</div><div className="muted small">{fmtDate(r.prescription_date || r.created_at)}</div></td>
                    <td><div className="strong small">{r.doctor_name || '—'}</div></td>
                    <td className="small" style={{ maxWidth: 150 }}>{r.diagnosis || '—'}</td>
                    <td className="small" style={{ maxWidth: 280, whiteSpace: 'pre-wrap' }}>{r.note || '—'}</td>
                    <td className="num">{r.refills ?? 0}</td>
                    <td>
                      <Pill tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Pill>
                      {r.status === 'dispensed' && r.dispensed_at && (
                        <div className="muted small" style={{ marginTop: 3 }}>{fmtDateTime(r.dispensed_at)}{r.dispensed_by ? ` · ${r.dispensed_by}` : ''}</div>
                      )}
                    </td>
                    <td className="muted small">{fmtDate(r.created_at)}</td>
                    <td>
                      <div className="row-actions">
                        {canManage && r.status === 'pending' && <Button size="sm" variant="primary" onClick={() => void changeStatus(r, 'dispensing')}>Start</Button>}
                        {canManage && r.status === 'dispensing' && <Button size="sm" variant="mint" onClick={() => void changeStatus(r, 'dispensed')}>Dispensed</Button>}
                        {canManage && r.status !== 'cancelled' && r.status !== 'dispensed' && <Button size="sm" variant="ghost" onClick={() => void changeStatus(r, 'cancelled')}>Cancel</Button>}
                        {canManage && <Button size="sm" variant="edit" title="Edit prescription" onClick={() => openEdit(r)}><Pencil size={13} /></Button>}
                        {canManage && <Button size="sm" variant="danger" title="Delete prescription" onClick={() => setRemoveId(r.id)}><Trash2 size={13} /></Button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="card row" style={{ gap: 10 }}>
        <ClipboardList size={18} style={{ color: 'var(--accent)' }} />
        <div className="small muted">
          A prescription starts as <b>Pending</b>. Choose it in the Point of Sale under the <b>Prescription</b> order type. When the sale is paid, the prescription moves to <b>Dispensing</b> and a ticket goes to the Dispensing Queue. The pharmacist verifies it, marks it ready, and marks it collected to make it <b>Dispensed</b>. Walk-in and delivery orders never link a prescription.
        </div>
      </div>

      <Modal
        open={Boolean(edit)}
        onClose={() => setEdit(null)}
        title={edit?.id ? 'Edit prescription' : 'New prescription'}
        subtitle="Record the prescription details so the pharmacist can verify and dispense it."
        wide
        footer={<><Button variant="ghost" onClick={() => setEdit(null)}>Cancel</Button><Button variant={edit?.id ? 'edit' : 'success'} loading={busy} onClick={() => void save()}>{edit?.id ? 'Save changes' : 'Add prescription'}</Button></>}
      >
        {edit && (
          <div className="form-stack">
            <div className="form-row">
              <Field label="Prescription number (Rx)"><Input autoFocus value={edit.rxNo} onChange={(e) => setEdit({ ...edit, rxNo: e.target.value })} placeholder="RX-2601-0001" /></Field>
              <Field label="Prescription date"><Input type="date" value={edit.prescriptionDate} onChange={(e) => setEdit({ ...edit, prescriptionDate: e.target.value })} /></Field>
            </div>
            <div className="form-row">
              <Field label="Registered patient (optional)" hint="Links the prescription to a patient record.">
                <Select
                  value={edit.patientId}
                  onChange={(e) => {
                    const id = e.target.value;
                    const p = patients.find((c) => c.id === id);
                    setEdit({ ...edit, patientId: id, patientName: p ? p.name : edit.patientName });
                  }}
                >
                  <option value="">Not linked / other patient</option>
                  {patients.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.code}{p.care_type === 'continuous' ? ' · continuous treatment' : ''}</option>)}
                </Select>
              </Field>
              <Field label="Patient name"><Input value={edit.patientName} onChange={(e) => setEdit({ ...edit, patientName: e.target.value })} placeholder="e.g. Ngozi Okafor" /></Field>
            </div>
            <div className="form-row">
              <Field label="Prescribing doctor (required)"><Input value={edit.doctorName} onChange={(e) => setEdit({ ...edit, doctorName: e.target.value })} placeholder="e.g. Dr. A. Adeyemi" /></Field>
              <Field label="Diagnosis / indication"><Input value={edit.diagnosis} onChange={(e) => setEdit({ ...edit, diagnosis: e.target.value })} placeholder="e.g. Bacterial throat infection" /></Field>
            </div>
            <div className="form-row">
              <Field label="Priority">
                <Select value={edit.priority} onChange={(e) => setEdit({ ...edit, priority: e.target.value as RxPriority })}>
                  <option value="normal">Normal</option>
                  <option value="urgent">Urgent</option>
                </Select>
              </Field>
              <Field label="Refills allowed">
                <Input type="number" min={0} value={edit.refills} onChange={(e) => setEdit({ ...edit, refills: e.target.value })} />
              </Field>
            </div>
            <Field label="Prescribed medicines and directions (required)">
              <Textarea value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} placeholder="e.g. Amoxicillin 500mg — 1 capsule three times daily for 7 days" />
            </Field>
            {edit.id && (
              <Field label="Status">
                <Select value={edit.status} onChange={(e) => setEdit({ ...edit, status: e.target.value as RxStatus })}>
                  <option value="pending">Pending</option>
                  <option value="dispensing">Dispensing</option>
                  <option value="dispensed">Dispensed</option>
                  <option value="cancelled">Cancelled</option>
                </Select>
              </Field>
            )}
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(removeId)}
        title="Delete prescription"
        message="Delete this prescription record? Past sales keep their records."
        confirmLabel="Delete" danger busy={busy}
        onClose={() => setRemoveId(null)}
        onConfirm={async () => {
          const res = await run(() => api.rpc('prescriptions.delete', { id: removeId! }), 'Prescription deleted.');
          if (res !== undefined) { setRemoveId(null); void reload(); }
        }}
      />
    </div>
  );
}
