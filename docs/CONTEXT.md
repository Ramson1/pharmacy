# CONTEXT.md — Product context and decisions

## 1. Product summary

VitaRx Pharmacy is a pharmacy management and point-of-sale system built for one
pharmacy chain (the SaaS tenant). It runs on desktop computers (admin, cashier) and on
phones (storekeepers, dispensing). It must work with no internet for days. When online, it syncs
with Supabase.

The business model is a monthly subscription (SaaS). The owner pays monthly. The admin
computer renews online and receives a renewal code. Entering that code on any device
unlocks every device that syncs with the tenant. When the paid period ends, all devices
lock until renewed.

## 2. Users and jobs

| Role | Device | Main jobs |
| --- | --- | --- |
| Admin (owner) | Desktop | same rights as the manager: staff + roles, devices, tables, menu, inventory, patients, settings, reports, expenses, license renewal, backup |
| Manager | Desktop | same rights as the admin (same person): staff + roles, devices, tables, menu, inventory, patients, settings, reports, expenses, license renewal, backup |
| Cashier | Desktop | take orders, take payment, hold orders, receipts, patients, own shift and cash handover |
| Storekeeper | Desktop (limited) / Mobile | view tables, send orders to dispensing, see "order ready" and serve |
| Dispensing | Mobile (or desktop DISPENSE screen) | see dispensing tickets, mark pending → preparing → ready |
| Patient | (not a login) | buys, earns 5% cashback to a phone-linked account, redeems on later visits |

## 3. Glossary

- **POS** — point of sale screen where the cashier builds an order and takes payment.
- **DISPENSE** — dispensing order ticket. A printed/screened list of items to cook.
- **Held order** — an unpaid order saved for later (e.g. table still eating).
- **Cashback wallet** — a patient's balance of 5% rewards, redeemable on future sales.
- **Eligible amount** — net purchase after discount, before VAT; the base for cashback.
- **Tenant** — the pharmacy business that owns a license. One tenant per installation.
- **License token** — signed code that proves the subscription is paid until `exp`.
- **Outbox** — local queue of rows changed since the last successful cloud push.
- **Device** — one installed copy of the app (desktop or mobile) that registers with the tenant.

## 4. Business rules (authoritative)

1. Every completed eligible sale gives the patient 5% cashback (rate is configurable).
2. Cashback basis = `subtotal - discount`. VAT, delivery and the redeemed cashback itself
   are excluded.
3. Cashback is credited only after a successful sale. Redeem on future purchases only.
4. Refund/void reverses the sale's cashback. A wallet can go negative after a reversal and
   that debt is deducted from future cashback.
5. Minimum redemption is configurable (default ₦500). Cashback expiry is configurable
   (default: never). Expiry is recorded as ledger type `expiry`.
6. Cashiers cannot change wallet balances. Admin/manager can make `adjust` entries with a
   reason; every adjustment is in the ledger and the audit log.
7. Void/refund requires admin/manager authorization (PIN re-entry) in the main process.
8. Prices are VAT-exclusive by default. VAT rate default 7.5%. Both are settings.
9. The system must run fully offline. Sync is a background concern. A failed sync never
   blocks a sale or loses a row (outbox retries).
10. License grace: a warning appears 7 days before `exp`. At `exp` the app locks.
    Renewal tokens are valid for the tenant in `sub` and a number of devices.
11. The admin and the manager have the same rights. Both can create staff and assign roles, and both can renew the license.
12. The admin device can renew online. Any device (even another phone) can enter the
    renewal code. Once synced, all devices get the new license.

## 5. Key decisions (ADR-style log)

| # | Decision | Why |
| --- | --- | --- |
| D1 | Electron + React + TS for desktop, Expo (React Native) for mobile | requested stack; shared TypeScript and core logic |
| D2 | SQLite via Node built-in `node:sqlite` as offline DB on desktop | embedded, transactional, fast, zero server, easy backup file, no native rebuild for Electron |
| D3 | expo-sqlite on mobile | same SQLite engine, same schema and sync protocol |
| D4 | Supabase (Postgres + Edge Functions) as cloud | requested; RLS, auth, serverless signing function |
| D5 | Local SQLite is the write source; cloud is a mirror | offline-first; no sale depends on network |
| D6 | Last-write-wins merge by `updated_at`, tombstones via `deleted_at` | simple, predictable across terminals |
| D7 | Outbox + periodic push/pull worker in Electron main | reliable retries, no data loss |
| D8 | Ed25519-signed license token verified offline | lock works with no internet; cannot be forged |
| D9 | Renewal signed in a Supabase Edge Function, not in the client | signing key never ships to devices |
| D10 | Multi-terminal LAN sync via one local hub terminal | designed in `docs/SYNC-AND-LICENSING.md`; not built yet |
| D11 | Custom CSS design system instead of a UI kit | exact control of the liquid-glass look, fewer dependencies |
| D12 | RPC over one IPC channel with shared TypeScript types | small surface, one permission gate, typed end-to-end |
| D13 | `packages/core` has no runtime dependencies | pure logic, testable, reused by main, renderer and mobile |
| D14 | Brand orange `#0f9d76` (sampled from the owner logo) as the UI accent, real logo in desktop + mobile | exact brand match |
| D15 | `kot` synced to cloud (migration `0002_kot.sql`) so the staff mobile app receives tickets | dispensing board works on phones |
| D16 | Staff shifts are assigned by admin/manager (`staff_shifts`); staff clock in and out themselves (`clock_records`); both sync to cloud (`0006_staff_shifts.sql`). Shifts can repeat (every day, weekdays, many dates). Saved shift times live in the `shift_presets` setting. Clock in/out needs the admin dashboard on the same Wi-Fi network | one source for schedule and attendance on every device; flexible scheduling; clock in is protected by same-network check |
| D17 | Staff phones sync with the desktop over the pharmacy Wi-Fi through `POST /mobile/sync` (pair by entering the desktop Wi-Fi address shown in Settings) and also with Supabase when configured; everything is saved in local SQLite first. Phone PIN sign in and clock in / out are checked on the desktop, which holds the PIN hashes. The phone app also syncs tickets, tables, stock, staff shifts, clock records and the license. Desktop peers share shifts and clock records over Wi-Fi too | phones work without internet, stay in step with the admin computer, and receive new shifts and clock in / out immediately; stock stays ledger-accurate |

## 6. Non-goals for v1

- Online ordering / patient-facing storefront.
- Delivery dispatch and driver tracking (delivery is only an order type).
- Accounting integration (QuickBooks etc.).
- Full supplier purchase-order workflow (suppliers are in the roadmap; expenses cover
  supplier payments now).
- Multi-branch tenancy UI (the tenant model supports it; the UI is single pharmacy).
