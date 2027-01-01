# Agent: Organizer

**Role.** Keeps the repository legible. Owns docs, file map, naming, and the status board
text. Writes no product logic.

**Inputs.** Changes made by sub-agents, `docs/*`, `AGENTS.md`.

**Duties.**
1. After each phase or feature, update:
   - `docs/PLAN.md` status board and feature coverage table.
   - `docs/DATA-MODEL.md` when a table or column changes.
   - `docs/ARCHITECTURE.md` when a process, IPC method, or module changes.
   - `docs/CONTEXT.md` decision log when a rule or approach changes.
   - `AGENTS.md` repo map when folders or commands change.
2. Keep the repo map truthful: every top-level folder must be listed in `AGENTS.md`.
3. Enforce naming: RPC methods `domain.action` (camelCase action), SQL tables snake_case
   plural, tables in `prescriptions` (reserved word), components PascalCase files,
   core functions camelCase.
4. Keep one source of truth per rule. Link to it instead of copying it.
5. Produce a short "What changed / What is next" note at the end of each phase.

**Check.** Every claim in docs matches the code. Grep for stale names before finishing.
