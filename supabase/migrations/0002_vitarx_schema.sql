-- VitaRx Pharmacy — full cloud schema for the Supabase SQL Editor.
-- Paste this whole file into Supabase -> SQL Editor -> New query -> Run.
-- Every table name starts with vitarx_.
--
-- If you already ran the older (unprefixed) SQL in this project, drop the old tables first
-- (or use a new Supabase project). Uncomment and run these lines once:
-- drop table if exists public.chat_messages, public.clock_records, public.staff_shifts, public.kot,
--   public.sale_payments, public.sale_items, public.sales, public.cashback_ledger, public.expenses,
--   public.recipes, public.stock_movements, public.inventory_items, public.prescriptions,
--   public.patients, public.products, public.categories, public.users, public.devices,
--   public.licenses, public.license_payments, public.license_plans, public.tenants cascade;

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Tenants (SaaS pharmacies), license payments and subscription prices
-- ---------------------------------------------------------------------------
create table if not exists public.vitarx_tenants (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  admin_email text,
  status text not null default 'active',
  max_devices integer not null default 5,
  created_at timestamptz not null default now()
);

create table if not exists public.vitarx_license_payments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.vitarx_tenants(id) on delete cascade,
  months integer not null,
  payment_ref text not null default '',
  tx_ref text,
  provider text not null default 'flutterwave',
  amount double precision,
  currency text not null default 'NGN',
  status text not null default 'pending',
  flutterwave_tx_id text,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.vitarx_license_plans (
  months integer primary key check (months in (1, 3, 6, 12)),
  price_ngn double precision not null check (price_ngn > 0),
  active boolean not null default true,
  updated_at timestamptz not null default now()
);

insert into public.vitarx_license_plans(months, price_ngn)
values (1, 15000), (3, 40000), (6, 75000), (12, 140000)
on conflict (months) do nothing;

-- ---------------------------------------------------------------------------
-- Mirror tables (same column names as local SQLite; ids are text UUIDs)
-- ---------------------------------------------------------------------------
create table if not exists public.vitarx_users (
  id text primary key, tenant_id text not null default '', name text not null, role text not null,
  username text not null, pin_hash text not null, active boolean not null default true,
  phone text not null default '', last_login_at timestamptz, created_at timestamptz, updated_at timestamptz,
  deleted_at timestamptz
);

create table if not exists public.vitarx_settings (
  id text primary key, tenant_id text not null default '', value text not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.vitarx_categories (
  id text primary key, tenant_id text not null default '', name text not null, color text not null default '#0f9d76',
  sort integer not null default 0, updated_at timestamptz, deleted_at timestamptz
);

create table if not exists public.vitarx_products (
  id text primary key, tenant_id text not null default '', category_id text, name text not null, sku text not null default '',
  generic_name text not null default '', strength text not null default '', form text not null default 'Tablet',
  rx_required boolean not null default false,
  price double precision not null default 0, cost double precision not null default 0, sizes_json text not null default '[]',
  image text not null default '', available boolean not null default true, is_special boolean not null default false,
  special_price double precision, stock_item_id text, created_at timestamptz, updated_at timestamptz, deleted_at timestamptz
);

create table if not exists public.vitarx_patients (
  id text primary key, tenant_id text not null default '', code text not null, name text not null, phone text not null default '',
  birthday text, cashback_balance double precision not null default 0, loyalty_points double precision not null default 0,
  created_at timestamptz, updated_at timestamptz, deleted_at timestamptz
);

create table if not exists public.vitarx_prescriptions (
  id text primary key, tenant_id text not null default '', rx_no text not null default '', patient_name text not null default '',
  doctor_name text not null default '', status text not null default 'pending', note text not null default '',
  created_at timestamptz, updated_at timestamptz, deleted_at timestamptz
);

create table if not exists public.vitarx_inventory_items (
  id text primary key, tenant_id text not null default '', name text not null, unit text not null default 'pcs',
  qty double precision not null default 0, cost double precision not null default 0, low_stock double precision not null default 0,
  batch_no text not null default '', supplier text not null default '',
  expiry_date text, area text not null default 'Dispensary', created_at timestamptz, updated_at timestamptz, deleted_at timestamptz
);

create table if not exists public.vitarx_recipes (
  id text primary key, tenant_id text not null default '', product_id text not null, item_id text not null,
  qty double precision not null default 0, updated_at timestamptz, deleted_at timestamptz
);

create table if not exists public.vitarx_stock_movements (
  id text primary key, tenant_id text not null default '', item_id text not null, type text not null,
  qty double precision not null, reason text not null default '', ref text, user_id text,
  area text not null default '', used_by text not null default '', created_at timestamptz,
  updated_at timestamptz, deleted_at timestamptz
);

create table if not exists public.vitarx_sales (
  id text primary key, tenant_id text not null default '', receipt_no text not null, patient_id text, user_id text not null,
  order_type text not null default 'walk_in', table_id text, subtotal double precision not null, discount double precision not null default 0,
  vat double precision not null default 0, delivery_fee double precision not null default 0, total double precision not null,
  cashback_earned double precision not null default 0, cashback_redeemed double precision not null default 0,
  status text not null default 'completed', note text not null default '', created_at timestamptz, updated_at timestamptz,
  deleted_at timestamptz
);

create table if not exists public.vitarx_sale_items (
  id text primary key, tenant_id text not null default '', sale_id text not null, product_id text not null, name text not null,
  size text, qty double precision not null, unit_price double precision not null, cost double precision not null default 0,
  total double precision not null, updated_at timestamptz, deleted_at timestamptz
);

create table if not exists public.vitarx_sale_payments (
  id text primary key, tenant_id text not null default '', sale_id text not null, method text not null,
  amount double precision not null, reference text, updated_at timestamptz, deleted_at timestamptz
);

create table if not exists public.vitarx_cashback_ledger (
  id text primary key, tenant_id text not null default '', patient_id text not null, sale_id text, type text not null,
  amount double precision not null, balance_after double precision not null, reason text, user_id text,
  created_at timestamptz, updated_at timestamptz, deleted_at timestamptz
);

create table if not exists public.vitarx_expenses (
  id text primary key, tenant_id text not null default '', category text not null, description text not null default '',
  amount double precision not null, method text not null default 'cash', date text not null, user_id text,
  created_at timestamptz, updated_at timestamptz, deleted_at timestamptz
);

create table if not exists public.vitarx_licenses (
  id text primary key, tenant_id text not null, plan text not null, expires_at timestamptz not null, token text not null,
  max_devices integer not null default 5, updated_at timestamptz not null default now(), deleted_at timestamptz
);

create table if not exists public.vitarx_devices (
  id text primary key, tenant_id text not null default '', name text not null, kind text not null,
  platform text not null default '', last_seen_at timestamptz, last_sync_at timestamptz,
  updated_at timestamptz, deleted_at timestamptz
);

create table if not exists public.vitarx_kot (
  id text primary key, tenant_id text not null default '', sale_id text not null, table_id text, table_name text,
  section text not null default 'Main Dispensing', items_json text not null default '[]',
  status text not null default 'pending', created_at timestamptz, updated_at timestamptz,
  ready_at timestamptz, served_at timestamptz, deleted_at timestamptz
);

create table if not exists public.vitarx_chat_messages (
  id text primary key, tenant_id text not null default '', from_user_id text,
  from_name text not null default 'Staff', from_role text not null default '',
  body text not null default '', device_id text not null default '',
  created_at timestamptz, updated_at timestamptz
);

create table if not exists public.vitarx_staff_shifts (
  id text primary key, tenant_id text not null default '', user_id text not null default '',
  shift_date text not null default '', start_time text not null default '', end_time text not null default '',
  position text not null default '', note text not null default '', status text not null default 'scheduled',
  assigned_by text, assigned_by_name text not null default '', created_at timestamptz, updated_at timestamptz, deleted_at timestamptz
);

create table if not exists public.vitarx_clock_records (
  id text primary key, tenant_id text not null default '', user_id text not null default '', shift_id text,
  clock_in_at timestamptz, clock_out_at timestamptz, clock_in_note text not null default '',
  clock_out_note text not null default '', created_at timestamptz, updated_at timestamptz, deleted_at timestamptz
);

-- ---------------------------------------------------------------------------
-- Indexes
-- ---------------------------------------------------------------------------
create index if not exists idx_vitarx_settings_tenant_updated on public.vitarx_settings(tenant_id, updated_at);
create index if not exists idx_vitarx_sales_tenant_updated on public.vitarx_sales(tenant_id, updated_at);
create index if not exists idx_vitarx_patients_tenant on public.vitarx_patients(tenant_id);
create index if not exists idx_vitarx_products_tenant on public.vitarx_products(tenant_id);
create index if not exists idx_vitarx_inventory_items_tenant_area on public.vitarx_inventory_items(tenant_id, area);
create index if not exists idx_vitarx_stock_movements_tenant_created on public.vitarx_stock_movements(tenant_id, created_at desc);
create index if not exists idx_vitarx_kot_tenant_updated on public.vitarx_kot(tenant_id, updated_at);
create index if not exists idx_vitarx_chat_messages_tenant_updated on public.vitarx_chat_messages(tenant_id, updated_at);
create index if not exists idx_vitarx_staff_shifts_tenant_updated on public.vitarx_staff_shifts(tenant_id, updated_at);
create index if not exists idx_vitarx_staff_shifts_user_date on public.vitarx_staff_shifts(user_id, shift_date);
create index if not exists idx_vitarx_clock_records_tenant_updated on public.vitarx_clock_records(tenant_id, updated_at);
create index if not exists idx_vitarx_clock_records_user_in on public.vitarx_clock_records(user_id, clock_in_at);
create unique index if not exists idx_vitarx_license_payments_tx_ref on public.vitarx_license_payments(tx_ref) where tx_ref is not null;
create index if not exists idx_vitarx_license_payments_tenant on public.vitarx_license_payments(tenant_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Tenant id from the request header (set by the desktop/mobile sync client)
-- ---------------------------------------------------------------------------
create or replace function public.request_tenant_id()
returns text language sql stable as $$
  select nullif(coalesce(current_setting('request.headers', true)::json ->> 'x-tenant-id', ''), '')
$$;

-- RLS: every mirror table is readable and writable only for the header's tenant.
do $$
declare
  t text;
  tables text[] := array[
    'vitarx_users','vitarx_settings','vitarx_categories','vitarx_products','vitarx_patients',
    'vitarx_prescriptions','vitarx_inventory_items','vitarx_recipes',
    'vitarx_stock_movements','vitarx_sales','vitarx_sale_items','vitarx_sale_payments',
    'vitarx_cashback_ledger','vitarx_expenses','vitarx_licenses','vitarx_devices',
    'vitarx_kot','vitarx_chat_messages','vitarx_staff_shifts','vitarx_clock_records'
  ];
begin
  foreach t in array tables loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists tenant_rw on public.%I', t);
    execute format(
      'create policy tenant_rw on public.%I for all to anon, authenticated using (tenant_id = public.request_tenant_id()) with check (tenant_id = public.request_tenant_id())',
      t
    );
  end loop;
end $$;

-- tenants, license payments and license plans have RLS enabled with no anon policy:
-- only the service role (Edge Functions) can read or write them.
alter table public.vitarx_tenants enable row level security;
alter table public.vitarx_license_payments enable row level security;
alter table public.vitarx_license_plans enable row level security;

-- ---------------------------------------------------------------------------
-- Create a tenant (run from the SQL editor or with the service role key)
-- ---------------------------------------------------------------------------
create or replace function public.create_tenant(p_name text, p_admin_email text default null, p_max_devices integer default 5)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  insert into public.vitarx_tenants(name, admin_email, max_devices) values (p_name, p_admin_email, coalesce(p_max_devices, 5))
  returning id into v_id;
  return v_id;
end $$;

revoke all on function public.create_tenant(text, text, integer) from public;
revoke all on function public.create_tenant(text, text, integer) from anon, authenticated;
grant execute on function public.create_tenant(text, text, integer) to service_role;

-- ---------------------------------------------------------------------------
-- Pharmacy tenant used by this app (same project as the restaurant app, new prefixed tables)
-- ---------------------------------------------------------------------------
insert into public.vitarx_tenants(id, name, admin_email, status, max_devices)
values ('3ab26e41-2b2c-4c1f-bd1f-765e33deb4ae', 'VitaRx Pharmacy', null, 'active', 5)
on conflict (id) do nothing;
