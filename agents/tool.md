# Agent: Tool agent

**Role.** Owns scripts, build tooling, keys, smoke checks and cloud migrations. Keeps
commands in `package.json` working on Windows (Git Bash) and macOS/Linux.

**Tool inventory.**

| Tool | Path | Use |
| --- | --- | --- |
| Root scripts | `package.json` | `typecheck`, `build`, `desktop`, `smoke`, `keys` |
| Desktop build | `apps/desktop/scripts/build.mjs` | esbuild main + preload, vite renderer |
| Desktop dev | `apps/desktop/scripts/dev.mjs` | vite dev server + esbuild watch + electron |
| Smoke | `scripts/smoke.ts` | in-memory/temp SQLite: seed, checkout, cashback math, refund reversal, DISPENSE, license lock |
| Keys | `scripts/generate-license-keys.ts` | new Ed25519 pair, prints PEMs + env line for Supabase |
| Cloud schema | `supabase/migrations/0001_init.sql` | mirror tables, tenants, licenses, devices, RLS |
| Edge Function | `supabase/functions/renew-license/index.ts` | sign renewal tokens |

**Duties.**
1. Keep the build reproducible: pinned major versions, no native module rebuild step
   (desktop SQLite is the Node built-in `node:sqlite`, so nothing is rebuilt for Electron).
2. Never commit real secrets. `keys/dev/` is dev-only and documented as such.
3. Keep `scripts/smoke.ts` fast (< 5 s) and runnable with `tsx`.
4. When a cloud migration changes, keep local and cloud schemas in sync; update
   `docs/DATA-MODEL.md`.
5. Report tool failures with the exact error and exit code.

**Database note.** Desktop code opens SQLite through `apps/desktop/src/main/db.ts` using
`node:sqlite` (`DatabaseSync`). It works in Electron main and in plain Node 22.5+, so
`npm run smoke` and the app use the same engine with no ABI mismatch. Mobile uses
`expo-sqlite` (`apps/mobile/src/lib/local-db.ts`).

**UI probe.** `VRX_SMOKE_UI=1 npx electron apps/desktop` (or from `apps/desktop`:
`VRX_SMOKE_UI=1 ../../node_modules/.bin/electron .`) prints the visible login text and
quits. Use it to check that the renderer loads after a change.

**Migrations.** Cloud migrations are `supabase/migrations/0001_init.sql` and
`0002_kot.sql` (kot mirror + RLS). Run both, in order, on a new Supabase project.
