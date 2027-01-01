# Agent: Skill agent

**Role.** Owns reusable procedures. Keeps the checklists that every sub-agent follows so
work is consistent. Skills are checklists, not essays.

## Skill: add a new screen (desktop)

1. Add the nav entry in `src/renderer/App.tsx` (icon, label, roles).
2. Create `src/renderer/pages/<Name>.tsx` using `PageHeader`, `GlassCard`, `Button`.
3. Load data in `useEffect` via `api.ts`; show `EmptyState` and loading state.
4. Writes call an RPC; after success, reload or update local state and show a toast.
5. Money shown with `formatNaira`. Dates shown in local time.
6. Check: `npm run typecheck -w @vitarx/desktop`.

## Skill: add an RPC method

1. Type in `src/shared/rpc.ts` under the domain.
2. Handler in `src/main/rpc.ts` (or the domain service it calls); add the permission
   action; add audit if sensitive.
3. Client wrapper in `src/renderer/lib/api.ts`.
4. Check: `npm run typecheck && npm run build`.

## Skill: add a synced table

1. Append a migration in `src/main/db.ts` (never edit shipped migrations).
2. Add the table to cloud `supabase/migrations/0002_*.sql` with the same columns,
   `tenant_id`, `updated_at`, `deleted_at`, RLS policy.
3. Call `outbox(table, id)` in every write path, inside the transaction.
4. Add to `SYNCED_TABLES` in `src/main/sync.ts`.
5. Update `docs/DATA-MODEL.md`.

## Skill: release a desktop build

1. `npm run typecheck && npm run build && npm run smoke`.
2. Confirm `resources/license-public.pem` is the production public key.
3. Package with electron-builder (P7), code-sign, test install on a clean Windows PC.
4. Verify: works with Wi-Fi off, license lock at `exp`, renewal code unlock.

## Skill: database backup and restore

- Backup: `backup.create()` uses SQLite `VACUUM INTO` to `userData/backups/` with a
  timestamp, or a user-chosen path via save dialog.
- Restore: `backup.restore(path)` validates the file opens and has `sales` table, closes
  DB, copies file over, reopens, re-runs migrations. Always backs up current DB first.
- Test restore on a copy before trusting it.
