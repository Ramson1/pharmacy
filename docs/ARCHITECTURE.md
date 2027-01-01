# ARCHITECTURE.md

## Process view (desktop)

```
┌──────────────────────────── Electron ────────────────────────────┐
│ Renderer (React, sandboxed, no Node)                             │
│   pages -> lib/api.ts -> window.vitarx.rpc(method, params) │
│            ▲ events (sync status, license state)                 │
│            │ contextBridge (preload/index.ts)                    │
│ Main process (Node)                                              │
│   rpc.ts  ── permission gate ── license gate ── handlers         │
│   db.ts (node:sqlite DatabaseSync, WAL, migrations, outbox)      │
│   auth.ts (scrypt PIN hash, session, re-auth)                    │
│   services: sales, catalog, patients, tables, kot, inventory,   │
│             expenses, reports, staff, shifts, backup, license    │
│   sync.ts (outbox push / pull, device heartbeat)                 │
│   license.ts (Ed25519 verify, state, lock)                       │
│   files: userData/vitarx.db, backups/, app-assets/          │
└───────────────────────────────────────────────────────────────────┘
              │ optional, async, never blocks a sale
              ▼
        Supabase (Postgres + RLS + Edge Function vitarx-renew-license)
```

## IPC contract

One channel: `rpc` with `{ method, params }`; one event channel `event` for push messages.
Types live in `apps/desktop/src/shared/rpc.ts` (the `Rpc` interface). `rpc.ts` in main
wraps every handler with:

1. auth check (logged-in user for operational methods),
2. role permission check via `@vitarx/core` `can(role, action)`,
3. license gate (if expired, only `auth.*` and `license.*` pass),
4. audit log for sensitive actions (`void`, `refund`, `staff.save`, `settings.save`,
   `license.activate`, `backup.restore`, `cashback adjust`, `inventory.adjust`).

The main process keeps the session in memory. Renderer reload logs out.

## Local database

SQLite file `vitarx.db` in Electron `userData`. `journal_mode=WAL`,
`synchronous=FULL` (power-failure safe), `foreign_keys=ON`. Migrations are numbered SQL
strings in `src/main/db.ts` applied in order with `PRAGMA user_version`.

The desktop uses the Node built-in `node:sqlite` module (`DatabaseSync`) through a small
adapter, so no native module rebuild is needed for Electron. Node 22.5 or newer is needed
for the smoke test as well.

Prescriptions are listed in `docs/DATA-MODEL.md`. Synced tables carry `updated_at` and
`deleted_at`; local-only tables are `outbox`, `sync_state`, `audit_logs`, `shifts`,
`settings`, `held_orders`. `kot` is a synced table since migration 2, so the staff mobile
app receives dispensing tickets from the desktop and pushes status changes back.

## Checkout transaction (the critical path)

`services/sales.ts checkout(payload)` in ONE SQLite transaction:

1. License must be active (gate).
2. Load products and settings; rebuild lines with real names/prices.
3. `computeSale()` from core -> subtotal, discount, VAT, total, eligible, cashback earned.
4. Validate payments sum to total (allow split across cash/pos/transfer).
5. If redeem > 0: patient must exist, balance >= redeem, redeem >= min, redeem <= net.
6. Insert `sales`, `sale_items`, `sale_payments`; update `patients.cashback_balance` and
   insert `cashback_ledger` rows (earn and/or redeem).
7. Deduct stock: recipe rows (qty * line qty) and/or linked stock item for retail products.
   Insert `stock_movements`. Low-stock flag computed on read.
8. Create `kot` ticket for dispensing items (status `pending`).
9. Set table `available` when walk-in sale is paid; clear held order if it came from one.
10. `outbox()` for sale, items, payments, ledger, patient, inventory rows, kot.
11. Return sale + receipt data.

Void/refund: authorized by admin/manager PIN verified in main; reverses stock, creates
`reversal` ledger and adjusts balance (may go negative), marks sale `voided`/`refunded`.
Refund is full (partial refund is in roadmap).

## Sync

`sync.ts` runs on a timer (default 60 s) and on manual `sync.now`. See
`docs/SYNC-AND-LICENSING.md`. Sync config (URL, anon key, tenant id, device id, enabled)
is stored in the local `settings` table, set in Settings → Sync or by env
`VRX_SUPABASE_URL`, `VRX_SUPABASE_ANON_KEY`, `VRX_TENANT_ID`.

## License

`license.ts` verifies the stored token offline with the Ed25519 public key and computes
state (`active`, `expiring`, `expired`, days left). Local `licenses` table keeps one row
(tenant, plan, expires_at, token, device limit). Every device stores the same row so all
devices lock/unlock together after sync. The lock screen and RPC gate both use the same
state.

## Design system

`glass.css` holds tokens (colors, radii, shadows, blur) and classes. `ui.tsx` holds
React primitives: `Button`, `GlassCard`, `Modal` (sheet), `Field`, `Input`, `Select`,
`Badge`, `Segmented`, `Toggle`, `EmptyState`, `Stat`, `Toast` (provider + hook),
`ConfirmDialog`. Table pages use plain semantic tables with glass card wrappers and
`.data-table` class.

## Mobile (P5)

Expo app with its own SQLite (expo-sqlite) and Supabase client. Screens: Login, Dispensing
(DISPENSE board), Prescriptions. Theme mirrors the desktop tokens and the brand orange `#0f9d76`.

- `src/lib/local-db.ts` holds the SQLite schema (`kot`, `prescriptions`, `licenses`,
  `outbox`, `sync_state`). SQLite is the source of truth on the device.
- `src/lib/sync.ts` pushes outbox rows to Supabase, pulls newer `kot` and
  `prescriptions` rows (last-write-wins by `updated_at`), and caches the tenant
  `licenses` row. It runs on a 20 s timer and on every ticket status change.
- `src/lib/data.ts` reads SQLite first. When no cloud env vars are set, sample tickets
  and tables are inserted once for offline review.
- `App.tsx` locks the app when the cached license `expires_at` is in the past. The lock
  clears after the next sync brings a renewed license row.
- Staff sign-in on mobile is still a demo: any 4 to 6 digit PIN signs in. Verifying
  `users.pin_hash` on the phone needs a PIN hashing scheme shared with Node (roadmap).
