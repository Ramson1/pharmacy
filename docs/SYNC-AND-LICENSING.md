# SYNC AND LICENSING

## 1. Sync model

Local SQLite is the source of truth for the device. The cloud is a mirror for backup,
multi-device sharing and reporting.

**Push (outbox).** Every write to a synced table inserts `(table_name, row_id)` into
`outbox` inside the same transaction. The worker takes pending outbox rows in batches
(50), reads the current local rows, upserts them to Supabase on `id`, then deletes those
outbox rows. Failures increment `tries`, store `last_error`, and retry next cycle with
backoff.

**Pull.** For each synced table the worker selects `updated_at > last_pull_at` (ordered,
paginated), then applies each remote row only if `remote.updated_at > local.updated_at`
(last-write-wins). Applied rows are NOT re-queued to the outbox. `last_pull_at` is saved in
`sync_state` at the end of a successful pull (with a 5 s overlap safety margin; LWW makes
re-applying harmless).

**Conflict rules (offline edits from several staff and devices).**
Every device can change the same row while offline. Nothing is simply overwritten:

- **Push merge.** Before a local row is pushed, the worker reads the cloud copy and merges
  both copies (`mergeRow` in `apps/desktop/src/main/merge.ts`, and the matching
  `apps/mobile/src/lib/merge.ts`). If the cloud copy already has everything, the local copy
  accepts it and nothing is pushed. If the local copy adds changes, the merged row is pushed
  with a timestamp newer than both copies and newer than the device's high-water mark
  (`sync_hwm`), so every other device pulls it on its next sync.
- **Pull merge.** Pulled rows are merged with local rows too. If the local copy has extra
  changes the cloud copy lacks (for example a clock out), the merged row is written locally
  and queued in the outbox for the next push. The pull cursor is the newest cloud timestamp
  seen, not the device clock, so a device with a wrong clock does not miss rows.
- **Row rules.** Most tables: newer `updated_at` wins (UTC ISO-8601). Deletes are tombstones
  (`deleted_at` set) so they propagate. `kot`: status only moves forward (pending < preparing
  < ready < served); a cancelled ticket stays cancelled unless the other copy is already
  served. `clock_records`: a clock out recorded on one device is never lost, and the earliest
  clock in is kept. `users`: an empty PIN hash never replaces a real one.
- **Ledger totals.** `patients.cashback_balance` and `inventory_items.qty` are derived
  from their ledgers (`cashback_ledger`, `stock_movements`). For stock: each inventory item
  has one opening movement (`id = open-<itemId>`) with a fixed id, so every device creates
  the same row and duplicates are ignored. `inventory_items.qty` is not taken from the cloud
  row on pull or push for an existing item; after each pull the worker sets it to the sum of
  the merged `stock_movements` rows. Offline sales and usage on several devices are therefore
  all counted. For cashback the balance is still the LWW column and the ledger is the audit
  source (roadmap: ledger-based balance rebuild).
- **Wi-Fi sync.** The desktop and the staff phone apply the same merge rules when rows
  arrive over Wi-Fi (`lan-chat.ts`, `mobile/src/lib/remote.ts`), so a phone edit and a
  desktop edit made offline both survive the next sync.

**Stock over Wi-Fi (LAN).** Stock quantity changes travel between devices on the same
network as movement deltas, never as an item quantity overwrite. A new item row carries the
starting quantity; for an item the device already has, each new movement moves the quantity
by its signed value. Catch-up sends movements first, then item rows. Rows received over the
LAN are queued in the outbox so any device with internet pushes them to the cloud.

**Device heartbeat.** Each device has a `device_id` (UUID stored in settings). On every
sync cycle the device upserts its `devices` row: `name`, `kind` (admin/cashier/storekeeper/
dispensing), `platform`, `tenant_id`, `last_seen_at`, `last_sync_at`. The admin app shows
all devices with their last sync time and a green/amber/red state.

**When online.** Cloud settings live only in the `.env` files, never in the app pages or
the database. Sync runs when URL + anon key + tenant id are set, and a lightweight
reachability check passes. Nothing else waits on it.

Desktop `apps/desktop/.env` (copy from `.env.example`):
`VRX_SUPABASE_URL`, `VRX_SUPABASE_ANON_KEY`, `VRX_TENANT_ID`.
Restart the desktop app after editing the file.

Mobile `apps/mobile/.env` (copy from `.env.example`):
`EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`, `EXPO_PUBLIC_TENANT_ID`.
Use the same project, anon key and tenant id as the desktop so both sync to the same
database. Restart the Expo dev server (or rebuild the app) after editing the file.

**Mobile staff app.** The Expo app saves everything in local SQLite (expo-sqlite) and syncs
in two ways into the same store:

- **Wi-Fi (LAN) with the desktop** (`apps/mobile/src/lib/lan.ts`). The staff phone calls the
desktop LAN server at the address shown on the admin computer (`lan.info`, Settings →
Staff phones over Wi-Fi, port 47832 + up to 9). Every 5 s it sends `POST /mobile/sync`
with its local changes and the last server time, and gets every row changed since then:
`users` (no PIN hash), `prescriptions`, `kot`, `inventory_items`, `stock_movements`,
`staff_shifts`, `clock_records` and `licenses`. The phone pushes `kot`,
`prescriptions`, `inventory_items` and `stock_movements` (movements first; the
desktop applies stock as ledger deltas and queues received rows for cloud sync).
- **PIN sign in and clock in / out go through the desktop over Wi-Fi.** The desktop checks
the PIN hash (`users.pin_hash` stays on the desktop and cloud). Clock in / out uses the
same rules as the desktop: the admin dashboard (admin, manager or developer signed in)
must be on this Wi-Fi network, non-owners need a scheduled shift today, and a record
cannot be opened twice. Accepted records are saved on the desktop, queued in its cloud
outbox, shared with other desktop peers (`/clock`, `/shift`) and returned to the phone.
- **Cloud (Supabase)** (`apps/mobile/src/lib/sync.ts`). Needs `EXPO_PUBLIC_SUPABASE_URL`,
`EXPO_PUBLIC_SUPABASE_ANON_KEY`, `EXPO_PUBLIC_TENANT_ID` in `apps/mobile/.env` (same
project and tenant as the desktop). It pushes its outbox (`kot`, `prescriptions`,
`inventory_items`, `stock_movements`) after merging each row with the cloud copy, pulls
newer rows page by page and merges them too, then reconciles stock qty from the
`stock_movements` ledger. The license row is cached; the app locks when it has expired and
unlocks after the next sync gets the renewed license row.

Without a desktop address or cloud keys the app runs offline with local sample data and a
demo sign-in. After the first successful Wi-Fi sign in the session is kept on the phone,
so the app still opens when the Wi-Fi is off. Shifts, clock records and stock sync between
desktops over Wi-Fi too: `/shift` and `/clock` broadcast to desktop peers and catch-up
sends the last 500 shifts and clock records to a newly found desktop.

## 2. Supabase setup

1. Create a Supabase project.
2. Run `supabase/vitarx_schema.sql` in the SQL editor (or
   `supabase db push`).
3. Deploy the Edge Functions: `supabase functions deploy vitarx-license-plans vitarx-license-checkout vitarx-renew-license vitarx-flutterwave-webhook vitarx-license-admin`.
4. Set secrets: `supabase secrets set LICENSE_PRIVATE_KEY="<pem>" LICENSE_DEV_KEY="<long random key>" FLUTTERWAVE_SECRET_KEY="<secret key>" FLUTTERWAVE_WEBHOOK_HASH="<webhook secret hash>"`.
   The matching public key must be embedded in the desktop build
   (`resources/license-public.pem`) or set as `VRX_LICENSE_PUBLIC_KEY`.
5. Create the tenant with
   `select create_tenant('VitaRx Pharmacy', 'owner@example.com', 1);`
   Copy its id into `VRX_TENANT_ID` in `apps/desktop/.env` and `EXPO_PUBLIC_TENANT_ID` in
   `apps/mobile/.env`. Copy the project URL and anon key into both files too.
6. Restart the desktop app and the mobile app.

Environment variables (desktop): `VRX_SUPABASE_URL`, `VRX_SUPABASE_ANON_KEY`,
`VRX_TENANT_ID`, `VRX_LICENSE_PUBLIC_KEY`, `VRX_DEV_PASSWORD`, `VRX_DEV_KEY`.
Environment variables (mobile): `EXPO_PUBLIC_SUPABASE_URL`,
`EXPO_PUBLIC_SUPABASE_ANON_KEY`, `EXPO_PUBLIC_TENANT_ID`.

## 3. License token

Format: `vrx1.<payload_b64url>.<sig_b64url>`

Payload JSON:
```json
{ "v": 1, "sub": "<tenant_id>", "plan": "monthly", "iat": 1798000000, "exp": 1800592000, "devices": 5 }
```
Signature: Ed25519 over the ASCII bytes `vrx1.<payload_b64url>`. Verified offline with the
public key. `exp`/`iat` are Unix seconds.

States (computed by `licenseState()` in core):

| State | Condition | UI |
| --- | --- | --- |
| `active` | `exp - now > 7 days` | green chip |
| `expiring` | `0 < exp - now <= 7 days` | amber banner: "Renew in N days" |
| `expired` | `exp <= now` | full lock screen; all RPC gated |

## 4. Renewal flow

1. Admin opens License → Renew online. Chooses 1 / 3 / 12 months, enters payment
   reference (from the payment provider; a real gateway webhook is the roadmap item).
2. Desktop calls `POST {SUPABASE_URL}/functions/v1/vitarx-renew-license` with the anon key and
   `{ tenant_id, months, payment_ref }`. The function (service role) verifies the payment
   reference (hook point), extends `licenses.expires_at` from `max(now, current exp)`,
   signs a new token, stores it in `licenses`, and returns `{ token, expires_at }`.
3. Desktop stores the token locally (`license.activate`) as the single `licenses` row with
   `id = tenant_id` (any trial row is removed), and syncs that row.
4. Other devices pull the `licenses` row on their next sync and unlock automatically.
5. If the admin renewed from another device (even a phone), the token is shown as a
   **renewal code**. The admin types it into License → Enter code on any device. The same
   code row then syncs to the rest.

The Edge Function is the only holder of the signing private key. The desktop only holds
the public key. A device with no internet can still unlock with a valid code.

## 5. First install / trial

On first run the desktop seeds `licenses` with a 14-day trial token signed by the **dev
key** (in `keys/dev/`). Production builds must replace the dev key pair and stop seeding
trial tokens (settings flag `trial_seeded`). The dev key exists so the project runs
end-to-end today; it is not a security boundary.

## 6. Offline multi-terminal (LAN hub) — design, not built (P6)

The requirement: several terminals in one pharmacy, no internet, shared cashback
balances. Plan:

- One desktop terminal is the **hub** (the admin device). It runs a small HTTP server
  bound to the LAN interface (port 47800) exposing the same RPC + a `/sync` endpoint.
- Other terminals set Settings → Sync → "Local hub" URL. Their sync worker treats the hub
  as a peer instead of Supabase: push outbox to hub, pull changes since `last_pull_at`.
- The hub applies LWW and rebroadcasts. Cashback balance updates are ordered by the hub
  (single writer for balance), so balances stay correct without internet.
- The hub itself syncs to Supabase when online.
- Security: shared pairing code printed on the admin device; requests signed with an HMAC.
- Implementation: extract the sync merge into a transport-agnostic module used by both the
  Supabase transport and the LAN transport.

## 7. Security notes / production checklist

- Replace dev license keys; set `VRX_LICENSE_PUBLIC_KEY` in the build.
- Supabase RLS: mirror tables are tenant-scoped by `tenant_id` column. The v1 policies use
  the anon key plus a tenant header and are intentionally permissive for the sync MVP.
  Before production, issue per-device Supabase sessions (Auth anonymous sign-in) and
  scope policies to `auth.uid()` membership in `tenant_devices`. Never ship the service
  role key to the desktop.
- Online subscription payments use Flutterwave. `vitarx-renew-license` verifies each payment
  directly with Flutterwave before extending a license (see section 8).
- Enable backups of the Supabase project and keep local backup scheduling (P7).

## 8. Flutterwave subscription payments

Flow (all money checks happen on the server, never on the desktop):

1. The developer sets the price for 1, 3, 6 and 12 months in Developer → License &
   subscription pricing. Prices are stored in `public.vitarx_license_plans`.
   Only the developer account can see this page. Saving needs `VRX_DEV_KEY` in
   `apps/desktop/.env` and the same value in the Supabase secret `LICENSE_DEV_KEY`.
2. Admin opens License → Pay subscription with Flutterwave. The desktop calls
   `vitarx-license-checkout` with `{ tenant_id, months }` (no amount is sent).
3. `vitarx-license-checkout` reads the price from `license_plans`, saves a `pending` row in
   `license_payments` with a random `tx_ref`, and asks Flutterwave to create the payment
   link. The desktop opens the Flutterwave page in the default browser.
4. When the patient pays, the desktop polls `vitarx-renew-license` with `{ tenant_id, tx_ref }`
   every 5 seconds, or the admin presses Verify payment.
5. `vitarx-renew-license` calls Flutterwave `verify_by_reference` with the secret key and checks:
   status is successful, `tx_ref` matches, currency is NGN, amount is at least the quoted
   price, metadata tenant matches, and the payment row is still `pending`. It then claims
   the row as `paid` (one-time use) and signs the new license token. The desktop activates
   that token and all linked devices unlock on the next sync.
6. `vitarx-flutterwave-webhook` also confirms payments: it checks the `verif-hash` header
   against `FLUTTERWAVE_WEBHOOK_HASH`, then runs the same verification step. The webhook
   body is never trusted for money values.

Secrets to set in Supabase:

- `FLUTTERWAVE_SECRET_KEY` — secret key from the Flutterwave dashboard.
- `FLUTTERWAVE_WEBHOOK_HASH` — the secret hash you set for the webhook.
- `LICENSE_DEV_KEY` — long random key; must match `VRX_DEV_KEY` in `apps/desktop/.env`.
- `LICENSE_PRIVATE_KEY` — existing Ed25519 license signing key.
- Optional: `FLUTTERWAVE_REDIRECT_URL` — page to show after payment (not required).

App `.env` files (copy both `.env.example` files):

`apps/desktop/.env`

```
VRX_SUPABASE_URL=https://<project>.supabase.co
VRX_SUPABASE_ANON_KEY=<anon public key>
VRX_TENANT_ID=<tenant uuid>
VRX_DEV_PASSWORD=<hidden developer login password>
VRX_DEV_KEY=<same value as LICENSE_DEV_KEY in Supabase secrets>
```

`apps/mobile/.env`

```
EXPO_PUBLIC_SUPABASE_URL=https://<project>.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=<anon public key>
EXPO_PUBLIC_TENANT_ID=<tenant uuid>
EXPO_PUBLIC_DEV_PASSWORD=<hidden developer login password>
EXPO_PUBLIC_DEV_KEY=<same value as LICENSE_DEV_KEY in Supabase secrets>
```

Flutterwave keys are never in the app `.env` files. They are Supabase secrets only:

```
supabase secrets set FLUTTERWAVE_SECRET_KEY=<secret key> \
  FLUTTERWAVE_WEBHOOK_HASH=<webhook secret hash> \
  LICENSE_DEV_KEY=<long random key> \
  LICENSE_PRIVATE_KEY="$(cat keys/license-private.pem)"
```

The phone has no Flutterwave values. Its Pay button calls the desktop app over Wi-Fi
(`license.startPayment`, `license.plans`, `license.verifyPayment`), and the desktop calls
Supabase. Link the CLI to the project first (`supabase link --project-ref <ref>` or
`supabase login`), then deploy from the project root. `supabase/config.toml` sets the
webhook JWT check to off, so one command deploys all five functions:

```
supabase functions deploy vitarx-license-plans vitarx-license-checkout vitarx-renew-license vitarx-flutterwave-webhook vitarx-license-admin
```

Check that they answer before testing a payment:

```
curl -s https://<project>.supabase.co/functions/v1/vitarx-license-plans \
  -H "Authorization: Bearer <anon key>" -H "apikey: <anon key>"
```

It must return `{"plans":[...]}`, not 404. Also run the latest schema SQL so
`vitarx_settings` exists, and check that `vitarx_license_plans` has prices
(1, 3, 6 and 12 months).

In the Flutterwave dashboard, set the webhook URL to
`https://<project>.supabase.co/functions/v1/vitarx-flutterwave-webhook` and use the same value
for `FLUTTERWAVE_WEBHOOK_HASH`. For live payments, switch to live keys from Flutterwave.
The cloud project and tenant link must be set before the License page can show prices.

Note: the Edge Functions have not been deployed or tested against live Flutterwave in
this workspace. Run a small test payment with test keys before going live.
