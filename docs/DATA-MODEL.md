# DATA-MODEL.md

Local SQLite schema (desktop, `apps/desktop/src/main/db.ts`). Cloud mirror in
`supabase/migrations/0001_vitarx_schema.sql` uses the same columns (text ids, ISO-8601
UTC timestamps, `deleted_at` tombstone). Every Supabase table name starts with `vitarx_`
(for example local `sales` maps to Supabase `vitarx_sales`; the sync code adds the
prefix with `cloudTable()`). Money columns are REAL (numbers rounded to 2dp
by core). Booleans are INTEGER 0/1 locally and BOOLEAN in Postgres.

## Synced tables (have `updated_at`, `deleted_at`, and outbox)

| Table | Columns (besides id, updated_at, deleted_at) |
| --- | --- |
| `users` | name, role, username UNIQUE, pin_hash, active, phone, created_at |
| `categories` | name, color, sort |
| `products` | category_id, name, sku, price, cost, sizes_json, image, available, is_special, special_price, stock_item_id, created_at |
| `patients` | code UNIQUE, name, phone, birthday, cashback_balance, loyalty_points, created_at |
| `prescriptions` | name, seats, status (`available`/`occupied`/`reserved`) |
| `inventory_items` | name, unit, qty, cost, low_stock, expiry_date, created_at |
| `recipes` | product_id, item_id, qty (composite logical key, own id) |
| `stock_movements` | item_id, type (`open` uses `in` with id `open-<itemId>`, `in`/`out`/`sale`/`adjust`/`waste`/`refund`), qty, reason, ref, user_id, area, used_by, created_at. `inventory_items.qty` is the sum of these rows. |
| `sales` | receipt_no UNIQUE, patient_id, user_id, order_type, table_id, subtotal, discount, vat, total, cashback_earned, cashback_redeemed, status, note, created_at |
| `sale_items` | sale_id, product_id, name, size, qty, unit_price, total |
| `sale_payments` | sale_id, method, amount, reference |
| `cashback_ledger` | patient_id, sale_id, type, amount, balance_after, reason, user_id, created_at |
| `expenses` | category, description, amount, method, date, user_id, created_at |
| `kot` | sale_id, table_id, table_name, section, items_json, status, created_at (pending_at), ready_at, served_at, deleted_at |
| `licenses` | tenant_id, plan, expires_at, token, max_devices |
| `devices` | name, kind, platform, tenant_id, last_seen_at, last_sync_at |

`licenses` has one row per tenant with `id = tenant_id` (the trial row is removed when a
renewal code for another tenant is entered). The cloud mirror includes `vitarx_kot`,
so the mobile app can pull tickets.

IDs are UUID strings from `crypto.randomUUID()`.

## Local-only tables

| Table | Purpose |
| --- | --- |
| `settings` | key/value JSON-ish text: pharmacy profile, vat_rate, prices_include_vat, cashback_rate, cashback_enabled, cashback_min_redeem, discount_limit_cashier, currency, receipt footer, sync config |
| `outbox` | id, table_name, row_id, created_at, tries, last_error — pending pushes |
| `sync_state` | key/value: last_pull_at per table, last_push_at, last_error, state |
| `held_orders` | id, label, order_type, table_id, patient_id, cart_json, note, user_id, created_at |
| `shifts` | id, user_id, opened_at, opening_float, closed_at, counted_cash, expected_cash, note, status |
| `audit_logs` | id, user_id, user_name, action, entity, entity_id, detail, created_at |

## Staff shifts and attendance (local migration 6, cloud schema `vitarx_staff_shifts` and `vitarx_clock_records`)

| Table | Purpose |
| --- | --- |
| `staff_shifts` | id, user_id, shift_date (YYYY-MM-DD), start_time, end_time (HH:MM), position, note, status (scheduled / cancelled), assigned_by, assigned_by_name, created_at, updated_at, deleted_at — work shift assigned by an admin or manager |
| `clock_records` | id, user_id, shift_id (nullable), clock_in_at, clock_out_at (null while on duty), clock_in_note, clock_out_note, created_at, updated_at, deleted_at — one staff clock-in to clock-out period |

Saved shift times (Morning, Afternoon, Evening…) are stored in `settings` under `shift_presets` as a JSON array of `{ id, name, startTime, endTime }`. Clock in and out also need a LAN peer with role `admin`, `manager` or `dev` (the admin dashboard) on the same Wi-Fi network, or a session with one of those roles.

## Relationships

```
patients 1──* sales 1──* sale_items
                 │ 1──* sale_payments
                 │ 1──* cashback_ledger *──1 patients
                 │ 1──1 kot (when dispensing items exist)
products *──1 categories
products 1──* recipes *──1 inventory_items
inventory_items 1──* stock_movements
tables 1──* sales (table_id nullable)
users 1──* sales (cashier)
```

## Mobile local schema (`apps/mobile/src/lib/local-db.ts`)

The staff app stores only what it needs: `kot`, `prescriptions`, `licenses` (same
columns as the desktop, minus `tenant_id`), plus local `outbox(table_name, row_id,
created_at)` and `sync_state(key, value)`.

## Cloud-only additions

- `tenants` (id, name, admin_email, status, created_at) — the SaaS tenant.
- `licenses` row per tenant is the current token; Edge Function writes new `expires_at`
  and `token`.
- RLS: devices use the public anon key; policies allow tenant-scoped read/write on mirror
  tables and read on `licenses` where `tenant_id = current_setting('app.tenant_id')`
  (set by the client via a header handled in the sync client — see note in the migration).
  For production, move sync to per-device Supabase auth tokens. This is flagged in
  `docs/SYNC-AND-LICENSING.md` § Security notes.

## Settings keys and defaults

| Key | Default |
| --- | --- |
| `pharmacy_name` | VitaRx Pharmacy |
| `pharmacy_phone`, `pharmacy_address` | placeholder |
| `currency_symbol` | ₦ |
| `vat_rate` | 7.5 |
| `prices_include_vat` | false |
| `cashback_enabled` | true |
| `cashback_rate` | 5 |
| `cashback_min_redeem` | 500 |
| `cashback_expiry_days` | 0 (never) |
| `discount_limit_cashier` | 0 (cashier cannot discount without manager PIN) |
| `receipt_footer` | Thank you for dining with us |
| `dispensing_stations` | Main Dispensing, Cold Chain, Controlled Drugs |
| `auto_backup_hours` | 24 |
| `sync_url`, `sync_anon_key`, `tenant_id`, `device_id`, `device_name`, `sync_enabled` | empty / false |
