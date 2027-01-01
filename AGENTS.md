# AGENTS.md — VitaRx Pharmacy
Offline + Online POS & Management System)

This file is the entry point for every agent or developer who works on this repository.
Read it fully before you change anything. Then read `docs/CONTEXT.md` and `docs/PLAN.md`.

## 1. What this product is

**VitaRx Pharmacy** is a pharmacy management system for a single pharmacy business.
It is **offline-first**: every daily function works with no internet. When the internet is
available, data syncs to Supabase (cloud) and back.

It is sold as a **SaaS**: the business pays a monthly fee. The license is enforced offline
with a signed token. The admin device renews online and gets a code (token). Any device can
accept that code and unlocks. If the license expires, **every device locks** (only the lock
screen and code entry work) until a valid code is entered.

| Surface | Tech | Users |
| --- | --- | --- |
| Desktop app | Electron + React + TypeScript | Admin, Manager, Cashier, Storekeeper (view), Dispensing |
| Mobile app | React Native (Expo) | Storekeeper, Dispensing, other floor staff |
| Local database | SQLite (Node built-in `node:sqlite` on desktop, expo-sqlite on mobile) | all |
| Cloud database | Supabase (Postgres + Auth + Edge Functions) | sync + licensing |

The pharmacy name is **VitaRx Pharmacy**. The real owner logo is in
`apps/desktop/src/renderer/assets/logo.png` and `apps/mobile/assets/logo.png` (source:
`logo.png` in the repo root). The brand color is **orange `#0f9d76`**, sampled from the
logo fill. Do not rename the brand.

The developer credit is **Design & Developed by BLACK-BOX TECH** with the BLACK-BOX logo
(`apps/desktop/src/renderer/assets/blackbox-logo.png`, `apps/mobile/assets/blackbox-logo.png`).
It shows on the desktop sidebar, login, lock and Settings screens, and on the mobile login,
lock, main, Settings screens. Clicking it opens `https://blackboxtech.online`. Keep this
credit on every new screen footer.

## 2. Repository map

```
AGENTS.md                 this file
docs/                     plan, context, architecture, data model, sync + licensing
agents/                   agent role definitions (orchestrator, organizer, sub, skill, tool)
packages/core/            shared pure TypeScript: money, cart math, cashback, permissions,
                          license token verify, sync protocol types, CSV
apps/desktop/             Electron app (main + preload + React renderer)
  src/main/               Node side: SQLite, IPC handlers, auth, sync worker, backup, license
  src/preload/            contextBridge -> window.vitarx.rpc
  src/renderer/           React UI, liquid glass design system (styles/glass.css), pages
apps/mobile/              Expo React Native app (separate npm project, not a workspace)
supabase/migrations/      Postgres schema for cloud mirror + licenses + devices
supabase/functions/       Edge Functions (vitarx-renew-license)
scripts/                  dev tools (key generation, seed smoke test)
keys/                     dev-only license key pair (NEVER use in production)
```

## 3. Commands

Run from the repo root.

```bash
npm install                 # install workspaces (core + desktop)
npm run typecheck           # tsc --noEmit for core and desktop
npm run build               # build desktop main/preload (esbuild) + renderer (vite)
npm run desktop             # build + start Electron
npm run smoke               # node smoke test of DB + checkout + cashback + license
npm run keys                # generate a new Ed25519 license key pair (script prints both)
cd apps/mobile && npm install && npm run typecheck   # mobile (needs Expo toolchain)
# UI probe (needs Electron binary): from apps/desktop, VRX_SMOKE_UI=1 ../../node_modules/.bin/electron .
```

There is no test suite yet. `npm run smoke` is the minimum check for changes to
`packages/core` or `apps/desktop/src/main` logic.

## 4. Architecture rules (do not break)

1. **The renderer never touches SQLite or the network.** All data goes through
   `window.vitarx.rpc(method, params)` (see `apps/desktop/src/shared/rpc.ts`).
2. **The main process is the source of truth for money.** Renderer sends cart lines
   (product id, size, qty). Main recomputes prices, discount, VAT, cashback and totals with
   `@vitarx/core`. Never trust totals from the renderer.
3. **Every write is a local SQLite write inside one transaction.** Sync is asynchronous and
   must never block a sale. A sale succeeds with no internet.
4. **Every synced table has `id TEXT PRIMARY KEY`, `updated_at TEXT`, `deleted_at TEXT`.**
   Deletes are soft deletes (set `deleted_at`). Last-write-wins by `updated_at`. Synced
tables are listed in `packages/core/src/sync.ts` (`SYNCED_TABLES`, which includes `kot`).
5. **Every write to a synced table calls `outbox(table, id)`** in the same transaction so the
   sync worker can push it. Do not add a synced table without outbox + cloud migration.
6. **License lock is enforced in main, not only in UI.** Permission checks reject all RPC
   methods except license/auth ones when the license is expired.
7. **Secrets stay in main.** Supabase service keys, license signing keys are never in the
   renderer bundle. Only the anon key and URL may be in renderer-visible config.
8. **No new dependency without a reason.** Core has zero runtime dependencies on purpose.

## 5. Money, tax and cashback rules

- Currency is **NGN (₦)**. All amounts are numbers rounded with `round2` (2 decimals).
- Cart math lives in `packages/core/src/cart.ts`: `subtotal`, `discount` (amount or percent,
  capped at subtotal), `net = subtotal - discount`, `vat` (exclusive or inclusive, from
  settings), `redeemApplied` (capped at net), `total`, `eligibleAmount`, `cashbackEarned`.
- **Cashback = 5% default** of `eligibleAmount = net` (VAT excluded, redeemed cashback
  excluded, discounts excluded). Rate comes from settings (`cashback_rate`).
- Cashback is credited only on a completed sale. Redeeming is capped by wallet balance,
  `net`, and the configured minimum (`cashback_min_redeem`). Cashback cannot be used to pay
  VAT (it is capped at net, before VAT in exclusive mode).
- Every cashback change writes a `cashback_ledger` row (`earn`, `redeem`, `reversal`,
  `adjust`, `expiry`) with `balance_after`.
- Refund/void reverses the earned cashback of that sale; if the patient already spent it,
  the balance may go negative (documented rule) and the ledger records it.
- Cashiers cannot edit wallet balances. Only `admin`/`manager` can create an `adjust` entry.

## 5b. Inventory linked to sales

- A product takes stock on sale in two ways: a direct stock item (`products.stock_item_id`, one
  unit per sale) or recipe rows (`recipes`, `qty * line qty`). Both can be set on the Menu page.
- `sales.checkout` checks stock before it saves the sale. If a linked item or recipe ingredient
  cannot cover the whole order, the sale fails with `Not enough stock for <item>…`. The order is
  all-or-nothing, so stock never goes negative.
- Every stock change is a `stock_movements` row: opening stock (`in`), `sale` (negative),
  `refund` (positive, on refund or void), `in`, `out`, `waste`, `adjust`. `inventory_items.qty`
  is always the sum of that ledger. Migration 7 adds one deterministic opening row
  (`open-<itemId>`) per item so old data also sums to qty.
- `inventory.availability` returns stock left per linked product (whole pieces for a direct link,
  whole portions for a recipe, limited by the lowest ingredient). POS shows it on each tile,
  blocks adding more than is left, and Menu shows it on each product card.
- `inventory.list` also returns `links`: the products that take each stock item on sale. The
  Inventory page shows `Deducted on sale: …` under each item.
- Wi-Fi sharing (LAN): quantity changes travel as movement deltas, never as an item quantity
  overwrite. A new item row carries the starting quantity; when the item is already on the device,
  each new movement moves its quantity by the signed value and duplicates are ignored. Catch-up
  sends movements before item rows. Received rows are queued in the outbox for cloud sync.
- Cloud sync: `inventory_items.qty` is not taken from the cloud row (no last-write-wins on qty).
  After each pull the worker recomputes qty from the merged `stock_movements` ledger, so sales
  made offline on two devices are both counted.

## 6. Roles and permissions

Source of truth: `packages/core/src/permissions.ts`.

- `admin` and `manager` — the same person, so the same rights: everything except `sync.manage`
  (staff, devices, license, backup, settings, tables, menu, inventory, patients, expenses,
  reports, void/refund, cashback adjust).
- `dev` — all rights, including `sync.manage`. Hidden role, not assignable.
- `cashier` — POS, patients, held orders, own cash drawer shift, clock in / out, receipt reprint.
- `storekeeper` — tables, held orders, DISPENSE view, create orders (desktop view + mobile), clock in / out.
- `dispensing` — DISPENSE only (mobile app: mark preparing / ready), clock in / out.

Staff shifts: `shifts.assign` and `shifts.view` are owner rights (admin, manager, dev). Every
role has `shifts.clock` to clock in and out on their own dashboard. Staff with a non-owner role
need a shift assigned for today (status `scheduled`) before they can clock in. Admin, manager
and dev can clock in without an assigned shift. The old cash drawer `shifts.*` (`shift.manage`)
is separate from the staff schedule (`staff_shifts`) and attendance (`clock_records`).

Shift rules:
- `shifts.save` creates or edits one shift. `shifts.assignMany` creates one shift on many dates at
  once (every day, chosen weekdays or picked dates). Dates that overlap an existing shift for the
  same staff member are skipped and returned in `skipped` with a reason.
- The Assign shift window has one or more shift blocks. Each block has its own shift time (a saved
  preset or a custom time) and its own days or dates. So the admin can give Morning to Mon, Wed,
  Fri and Afternoon or Evening to Tue, Thu. The UI calls `shifts.assignMany` once per block.
- In the Multiple dates option the admin picks the shift time for each date, or chooses "Same time
  for all dates" to use the block time for every date. The UI groups dates with the same time and
  calls `shifts.assignMany` once per time group.
- Login screen: staff pick their role from a dropdown that lists all active non-dev staff.
- Saved shift times (Morning, Afternoon, Evening…) live in the `shift_presets` setting as a JSON
  array of `{ id, name, startTime, endTime }`. `shifts.savePresets` updates them. The UI fills the
  start and end time from the chosen preset; the admin can still type a custom time.
- `myAttendance()` returns every scheduled shift from today onward (limit 200), plus
  `onAdminNetwork` and `adminDeviceName`. The staff dashboard shows the full schedule and a
  countdown to the next shift.
- Clock in and out need the same Wi-Fi network as the admin dashboard. A session with role
  `admin`, `manager` or `dev` is the admin dashboard itself and is always allowed. Other roles are
  allowed only when `lanChat().peers()` has a peer with role `admin`, `manager` or `dev`. The
  dashboard shows this rule and locks the clock buttons when the network check fails.
- Reports: the Reports page lets the admin tick more than one report. Export CSV writes all ticked
  reports into one CSV file as sections; Print / PDF prints every ticked report with a page break.

## 6b. Staff phones over Wi-Fi

- The desktop LAN server (`apps/desktop/src/main/lan-chat.ts`) also serves the staff phone app:
  `GET /mobile/ping`, `POST /mobile/sync`, and desktop-to-desktop `/shift` and `/clock`. The
  desktop Settings page shows the Wi-Fi address and port for pairing (`lan.info`, public RPC).
- `mobileSync()` in `lan-chat.ts` pushes phone changes first (`stock_movements` before
  `inventory_items`, `kot`, `prescriptions`) and returns rows changed since the phone's
  last server time: `users` (never `pin_hash`), `prescriptions`, `kot`, `inventory_items`,
  `stock_movements`, `staff_shifts`, `clock_records`, `licenses`. Received rows are queued in the
  desktop outbox so any device with internet pushes them to the cloud. Stock stays ledger-only
  (movement deltas).
- Staff phone PIN sign in is checked on the desktop (`mobileLogin`); `pin_hash` stays on the
  desktop/cloud and is not sent to phones. Clock in / out is checked on the desktop
  (`mobileClock`) with the same rules as the desktop: the admin dashboard must be on this Wi-Fi
  network, non-owners need a scheduled shift today, no double clock in. Records are queued in
  the desktop outbox and published to desktop peers.
- The mobile app (`apps/mobile`): the staff list, shifts, clock records, tickets, tables, stock
  and license are saved in local SQLite. `src/lib/lan.ts` syncs with the desktop every 5 s; the
  phone address is entered on the sign-in screen. `src/lib/sync.ts` syncs with Supabase when
  configured (`staff_shifts`, `clock_records` and `users` added to the pull list). `src/lib/remote.ts`
  is shared by both: last-write-wins by `updated_at`, `inventory_items.qty` never overwritten,
  stock reconciled from `stock_movements`. "My Shift" tab shows today's shifts, upcoming work
  times with countdown, and clock in / out (locked when the admin dashboard is not on the Wi-Fi).
  With no desktop or cloud configured the app runs with local sample data and demo sign-in.

Void, refund, and discount above the cashier limit require an admin/manager PIN re-entry
(`authorizedBy` in the RPC payload). The main process verifies that PIN itself.

## 7. Licensing rules

- Token format `vrx1.<base64url(payload)>.<base64url(sig)>`, Ed25519 signature over the
  bytes `vrx1.<payload>`. Payload: `{ v:1, sub: tenantId, plan, iat, exp, devices }`.
- Public key: `VRX_LICENSE_PUBLIC_KEY` (PEM) or `resources/license-public.pem`; falls back to
  the dev key in `packages/core/src/license.ts` **only in development**.
- States: `active` (exp > now + warn window), `expiring` (≤ 7 days), `expired` (locked).
- Renewal is online only (admin device). `vitarx-renew-license` Edge Function signs a new token.
  Any device accepts the token via `license.activate`. All devices also receive it through
  the `licenses` row in sync.
- See `docs/SYNC-AND-LICENSING.md` for the full flow. Never weaken the lock to make a
  feature convenient.

## 7b. App updates (no app store)

- Updates use only GitHub (`releases/manifest.json` and GitHub Release files) and the
  pharmacy Wi-Fi. No Play Store or App Store. See `docs/UPDATES.md`.
- `packages/core/src/updates.ts` has the manifest types, version compare and the forced rule:
  the update box can be closed until `published_at + force_after_days` (default 3 days). After
  that it cannot be closed until the device updates. The rule uses the saved `published_at`,
  so it works offline.
- Desktop: `apps/desktop/src/main/updates.ts` (`UpdateManager`) caches the manifest in
  `sync_state` key `app_update_manifest`, downloads the file to
  `<userData>/updates/<platform>/<version>/`, checks SHA-256, and shares it over LAN
  (`/update/manifest`, `/update/file/<platform>/<version>`, GET/HEAD). `update.status/check/download/install`
  are public and allowed on the expired-license lock screen. `components/UpdateModal.tsx`
  renders in `App.tsx` above all screens.
- Mobile: `src/lib/updates.ts` reads the manifest from GitHub, then the Wi-Fi desktop
  (`getLanBaseUrl()`), then its saved copy. `src/screens/UpdateModal.tsx` shows above all
  screens; Android opens the APK link in the browser (Wi-Fi file first when available).
- Publish with `npm run release:update -- --platform desktop|mobile --version X --file key=path --notes "..." [--upload] [--push]`.
  Bump `apps/desktop/package.json` and `apps/mobile/app.json` version before building.

## 8. Design system (UI)

- Visual language: **iOS 26 "Liquid Glass"**. Large radii (20–32px panels, pill buttons),
  translucent white panels with `backdrop-filter: blur(28px) saturate(180%)`, 1px light
  border, inner top highlight, soft multi-layer shadow, slow drifting color blobs behind.
- All tokens and reusable classes are in
  `apps/desktop/src/renderer/styles/glass.css` (`.glass`, `.glass-strong`, `.btn`,
  `.btn-primary`, `.btn-ghost`, `.pill`, `.field`, `.segment`, `.card`, `.sheet`, ...).
- Use `lucide-react` icons. Use the UI primitives in
  `apps/desktop/src/renderer/components/ui.tsx`. Do not write one-off modal or button
  styles in pages.
- Accent: brand orange (`--accent: #0f9d76`, `--accent-2: #34d399`, `--accent-ink: #065f46`),
  sampled from the logo. Primary buttons use dark ink text on the orange gradient. Backdrop:
  soft mint with orange, rose, violet and teal blobs. Mobile `theme.ts` uses the same
  `#0f9d76`.
- Motion: 180–320ms cubic-bezier(.2,.9,.25,1). Respect `prefers-reduced-motion`.

## 9. Agent team

The build team is defined in `agents/`:

| Agent | File | Job |
| --- | --- | --- |
| Orchestrator | `agents/orchestrator.md` | owns the phase plan, sequences work, gate checks |
| Organizer | `agents/organizer.md` | keeps docs, file map, phase board and status current |
| Sub-agent | `agents/sub.md` | does one scoped implementation task at a time |
| Skill agent | `agents/skill.md` | owns reusable procedures (checklists for each feature) |
| Tool agent | `agents/tool.md` | owns scripts, build, keys, smoke and migrations |

Any agent must: read `AGENTS.md` + `docs/CONTEXT.md`, work only inside its scope, run the
smallest check, and update `docs/PLAN.md` status when a phase item is done.

## 10. Current status

See `docs/PLAN.md` § Status board. Phases 0–5 are implemented in this repository
(planning, core, desktop app, cloud schema + sync + license, mobile staff app with offline
SQLite + cloud sync + Wi-Fi desktop sync + shifts/clock + license lock). The mobile app
typechecks but has not been run on a phone, so the Wi-Fi phone flow is not yet tried on real devices.
Cloud sync and the Edge Function have not been run against a live Supabase project. The
LAN hub for multi-terminal offline sync (P6) is designed but not built. Packaging,
suppliers/purchase orders, SMS and the real payment gateway are P7. Treat the status board
as the truth and keep it updated.
