import { useState } from 'react';
import { ClipboardList, Pencil, Plus, Trash2, UserRound } from 'lucide-react';
import { can, formatNaira } from '@vitarx/core';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { fmtDate, fmtDateTime, initials } from '../lib/format';
import { Button, ConfirmDialog, EmptyState, Field, Input, Modal, PageHeader, Pill, SearchInput, Select, Textarea, useAction, useLoad, useToast } from '../components/ui';
import type { CareType, PatientDetail, PatientRow } from '../../shared/types';

interface PatientForm {
  id?: string;
  name: string;
  phone: string;
  birthday: string;
  careType: CareType;
  diagnosis: string;
  doctorName: string;
  treatmentPlan: string;
  treatmentStart: string;
  treatmentEnd: string;
}

const EMPTY_FORM: PatientForm = {
  name: '', phone: '', birthday: '', careType: 'outpatient', diagnosis: '', doctorName: '',
  treatmentPlan: '', treatmentStart: '', treatmentEnd: '',
};

export default function Patients() {
  const { session } = useApp();
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [cohort, setCohort] = useState('all');
  const { data, reload } = useLoad(() => api.rpc('patients.list', { query }), [query]);
  const [edit, setEdit] = useState<PatientForm | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<PatientDetail | null>(null);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const { busy, run } = useAction();
  const allPatients: PatientRow[] = data ?? [];
  const patients = allPatients.filter((c) => {
    if (cohort === 'continuous') return c.care_type === 'continuous';
    if (cohort === 'outpatient') return c.care_type !== 'continuous';
    return true;
  });
  const continuousCount = allPatients.filter((c) => c.care_type === 'continuous').length;
  // Cashier can register a new patient. Edit and delete are for the administrator and managers only.
  const canCreate = can(session.role, 'patients.create');
  const canEdit = can(session.role, 'patients.edit');
  const canDelete = can(session.role, 'patients.delete');

  const openDetail = async (id: string) => {
    setDetailId(id);
    try { setDetail(await api.rpc('patients.get', { id })); } catch (e) { toast(e instanceof Error ? e.message : 'Could not load patient.', 'error'); }
  };

  const save = async () => {
    if (!edit) return;
    if (!edit.name.trim()) return toast('Enter the patient name.', 'error');
    if (edit.phone.trim().length < 7) return toast('Enter a valid phone number.', 'error');
    if (edit.treatmentStart && edit.treatmentEnd && edit.treatmentEnd < edit.treatmentStart) {
      return toast('The review date cannot be before the start date.', 'error');
    }
    const res = await run(
      () => api.rpc('patients.save', {
        id: edit.id, name: edit.name.trim(), phone: edit.phone.trim(), birthday: edit.birthday || null,
        careType: edit.careType, diagnosis: edit.diagnosis.trim(), doctorName: edit.doctorName.trim(),
        treatmentPlan: edit.treatmentPlan.trim(), treatmentStart: edit.treatmentStart || null, treatmentEnd: edit.treatmentEnd || null,
      }),
      edit.id ? 'Patient updated.' : 'Patient registered.',
    );
    if (res) { setEdit(null); void reload(); }
  };

  return (
    <div className="stack">
      <PageHeader
        title="Patients"
        subtitle={`${allPatients.length} registered patient${allPatients.length === 1 ? '' : 's'} · ${continuousCount} on continuous treatment (admitted care plan)`}
        actions={<>
          <SearchInput value={query} onChange={setQuery} placeholder="Search name, phone or ID…" />
          <Select value={cohort} onChange={(e) => setCohort(e.target.value)} style={{ width: 200 }} aria-label="Filter patients">
            <option value="all">All patients</option>
            <option value="continuous">Continuous treatment</option>
            <option value="outpatient">Outpatient</option>
          </Select>
          {canCreate && <Button variant="success" onClick={() => setEdit({ ...EMPTY_FORM })}><Plus size={15} /> New patient</Button>}
        </>}
      />

      {!canEdit && !canDelete && (
        <div className="banner info"><UserRound size={15} /> Patient records are read-only for your role. You can register a new patient, but you cannot edit or delete patient information.</div>
      )}

      <div className="card" style={{ padding: 10 }}>
        {patients.length === 0 ? (
          <EmptyState title="No patients found" hint="Register a patient at the till or with the New patient button." />
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>Patient</th><th>Phone</th><th>Care type</th><th>Diagnosis</th><th>Prescriber</th><th>Continuous treatment plan</th><th>Review date</th><th></th></tr>
              </thead>
              <tbody>
                {patients.map((c) => (
                  <tr key={c.id} style={{ cursor: 'pointer' }} onClick={() => void openDetail(c.id)}>
                    <td>
                      <div className="row">
                        <div className="avatar sm" style={{ background: 'linear-gradient(135deg,#17a38a,#34d399)' }}>{initials(c.name)}</div>
                        <div><div className="strong">{c.name}</div><div className="muted small mono">{c.code}</div></div>
                      </div>
                    </td>
                    <td>{c.phone}</td>
                    <td>{c.care_type === 'continuous' ? <Pill tone="ok">Continuous treatment</Pill> : <Pill>Outpatient</Pill>}</td>
                    <td className="small" style={{ maxWidth: 150 }}>{c.diagnosis || '—'}</td>
                    <td className="small">{c.doctor_name || '—'}</td>
                    <td className="small" style={{ maxWidth: 280 }}>{c.treatment_plan || '—'}</td>
                    <td className="muted small">{c.treatment_end ? fmtDate(c.treatment_end) : '—'}</td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <div className="row-actions">
                        {canEdit && <Button size="sm" variant="edit" title="Edit" onClick={() => setEdit({
                          id: c.id, name: c.name, phone: c.phone, birthday: c.birthday ?? '', careType: c.care_type === 'continuous' ? 'continuous' : 'outpatient',
                          diagnosis: c.diagnosis ?? '', doctorName: c.doctor_name ?? '', treatmentPlan: c.treatment_plan ?? '',
                          treatmentStart: c.treatment_start ?? '', treatmentEnd: c.treatment_end ?? '',
                        })}><Pencil size={14} /></Button>}
                        {canDelete && <Button size="sm" variant="danger" title="Delete" onClick={() => setRemoveId(c.id)}><Trash2 size={14} /></Button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / edit */}
      <Modal
        open={Boolean(edit)}
        onClose={() => setEdit(null)}
        title={edit?.id ? 'Edit patient' : 'Register patient'}
        subtitle="The patient gets a unique ID. Patients on continuous treatment get an admitted care plan."
        wide
        footer={<><Button variant="ghost" onClick={() => setEdit(null)}>Cancel</Button><Button variant={edit?.id ? 'edit' : 'success'} loading={busy} onClick={() => void save()}>Save patient</Button></>}
      >
        {edit && (
          <div className="form-stack">
            <div className="form-row">
              <Field label="Full name"><Input autoFocus value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="e.g. Ada Obi" /></Field>
              <Field label="Phone number"><Input value={edit.phone} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} placeholder="0803 000 0000" /></Field>
            </div>
            <div className="form-row">
              <Field label="Care type" hint="Continuous treatment: admitted for a long-term course of drugs with regular review.">
                <Select value={edit.careType} onChange={(e) => setEdit({ ...edit, careType: e.target.value as CareType })}>
                  <option value="outpatient">Outpatient (visit only)</option>
                  <option value="continuous">Continuous treatment (admitted care plan)</option>
                </Select>
              </Field>
              <Field label="Birthday (optional)"><Input type="date" value={edit.birthday} onChange={(e) => setEdit({ ...edit, birthday: e.target.value })} /></Field>
            </div>
            {edit.careType === 'continuous' && (
              <>
                <div className="form-row">
                  <Field label="Diagnosis / condition"><Input value={edit.diagnosis} onChange={(e) => setEdit({ ...edit, diagnosis: e.target.value })} placeholder="e.g. Type 2 Diabetes" /></Field>
                  <Field label="Prescribing doctor"><Input value={edit.doctorName} onChange={(e) => setEdit({ ...edit, doctorName: e.target.value })} placeholder="e.g. Dr. A. Adeyemi" /></Field>
                </div>
                <Field label="Continuous treatment plan">
                  <Textarea value={edit.treatmentPlan} onChange={(e) => setEdit({ ...edit, treatmentPlan: e.target.value })} placeholder="e.g. Metformin 500mg — 1 tablet twice daily, review every 90 days" />
                </Field>
                <div className="form-row">
                  <Field label="Treatment start"><Input type="date" value={edit.treatmentStart} onChange={(e) => setEdit({ ...edit, treatmentStart: e.target.value })} /></Field>
                  <Field label="Next review / end date"><Input type="date" value={edit.treatmentEnd} onChange={(e) => setEdit({ ...edit, treatmentEnd: e.target.value })} /></Field>
                </div>
              </>
            )}
          </div>
        )}
      </Modal>

      {/* Detail */}
      <Modal open={Boolean(detail)} onClose={() => { setDetail(null); setDetailId(null); }} title={detail?.patient.name ?? 'Patient'} subtitle={detail ? `${detail.patient.code} · ${detail.patient.phone}` : ''} wide>
        {detail && (
          <div className="stack">
            <div className="grid-3">
              <div className="glass-thin" style={{ padding: '12px 14px' }}>
                <div className="small muted">Care type</div>
                <div style={{ marginTop: 4 }}>
                  {detail.patient.care_type === 'continuous' ? <Pill tone="ok">Continuous treatment · admitted care plan</Pill> : <Pill>Outpatient</Pill>}
                </div>
              </div>
              <div className="glass-thin" style={{ padding: '12px 14px' }}>
                <div className="small muted">Total spent</div>
                <div style={{ fontSize: 23, fontWeight: 780 }}>{formatNaira(detail.sales.filter((s) => s.status === 'completed').reduce((a, s) => a + s.total, 0))}</div>
              </div>
              <div className="glass-thin" style={{ padding: '12px 14px' }}>
                <div className="small muted">Visits</div>
                <div style={{ fontSize: 23, fontWeight: 780 }}>{detail.sales.filter((s) => s.status === 'completed').length}</div>
              </div>
            </div>

            {detail.patient.care_type === 'continuous' ? (
              <div className="glass-thin" style={{ padding: 14 }}>
                <div className="card-title" style={{ marginBottom: 8 }}><ClipboardList size={15} /> Continuous treatment plan</div>
                <div className="summary-line"><span>Diagnosis</span><span className="bold">{detail.patient.diagnosis || '—'}</span></div>
                <div className="summary-line"><span>Prescribing doctor</span><span className="bold">{detail.patient.doctor_name || '—'}</span></div>
                <div className="summary-line"><span>Treatment plan</span><span className="bold" style={{ textAlign: 'right', maxWidth: '65%' }}>{detail.patient.treatment_plan || '—'}</span></div>
                <div className="summary-line"><span>Treatment start</span><span>{detail.patient.treatment_start ? fmtDate(detail.patient.treatment_start) : '—'}</span></div>
                <div className="summary-line"><span>Next review / end date</span><span>{detail.patient.treatment_end ? fmtDate(detail.patient.treatment_end) : '—'}</span></div>
              </div>
            ) : (
              <div className="muted small">Outpatient record. Set the care type to Continuous treatment to add an admitted care plan.</div>
            )}

            <div>
              <div className="card-title" style={{ marginBottom: 6 }}>Purchase history</div>
              {detail.sales.length === 0 ? <EmptyState title="No purchases yet" /> : (
                <div className="table-wrap" style={{ maxHeight: 190, overflowY: 'auto' }}>
                  <table className="data-table">
                    <thead><tr><th>Receipt</th><th>Date</th><th>Status</th><th className="num">Total</th></tr></thead>
                    <tbody>
                      {detail.sales.map((s) => (
                        <tr key={s.id}>
                          <td className="mono">{s.receipt_no}</td>
                          <td>{fmtDateTime(s.created_at)}</td>
                          <td><Pill tone={s.status === 'completed' ? 'ok' : 'danger'}>{s.status}</Pill></td>
                          <td className="num">{formatNaira(s.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(removeId)}
        title="Delete patient"
        message="Delete this patient record? Past sales stay in reports, but the patient record and care plan are removed."
        confirmLabel="Delete"
        danger
        busy={busy}
        onClose={() => setRemoveId(null)}
        onConfirm={async () => {
          const res = await run(() => api.rpc('patients.delete', { id: removeId! }), 'Patient deleted.');
          if (res !== undefined) { setRemoveId(null); void reload(); }
        }}
      />
    </div>
  );
}
