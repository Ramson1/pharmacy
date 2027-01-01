-- VitaRx Pharmacy: continuous-treatment patients and detailed prescriptions.
-- Safe to run more than once.

alter table public.vitarx_patients add column if not exists care_type text not null default 'outpatient';
alter table public.vitarx_patients add column if not exists diagnosis text not null default '';
alter table public.vitarx_patients add column if not exists doctor_name text not null default '';
alter table public.vitarx_patients add column if not exists treatment_plan text not null default '';
alter table public.vitarx_patients add column if not exists treatment_start text;
alter table public.vitarx_patients add column if not exists treatment_end text;

alter table public.vitarx_prescriptions add column if not exists patient_id text;
alter table public.vitarx_prescriptions add column if not exists prescription_date text not null default '';
alter table public.vitarx_prescriptions add column if not exists priority text not null default 'normal';
alter table public.vitarx_prescriptions add column if not exists diagnosis text not null default '';
alter table public.vitarx_prescriptions add column if not exists refills integer not null default 0;
alter table public.vitarx_prescriptions add column if not exists dispensed_by text not null default '';
alter table public.vitarx_prescriptions add column if not exists dispensed_at text;
