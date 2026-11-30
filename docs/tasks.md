# MoneyPilot task queue

Source: full audit, 2026-11-30 (security, architecture, UX). Statuses: PLANNED, IN_PROGRESS, IN_REVIEW, DONE, BLOCKED.
Pipeline per task: coder → qa-expert → code-reviewer → push (owner granted push and deploy authority 2026-11-30).

## Owner decisions (2026-11-30)
- Scope: run every phase, 0–4.
- Password reset: hide "Forgot password" for now (no email provider). T13 becomes "remove the hole and hide the UI".
- DB migrations: the owner runs `npx prisma migrate deploy` against the live database. Any task that changes the schema commits its migration, but the code that depends on it is pushed only after the owner confirms the migration ran. Batch schema changes so the owner runs as few migrations as possible.

## Phase 0 — Foundation (enables safe change)
- T01 DONE Tooling: flat eslint.config.mjs; Vitest; npm scripts `test`, `typecheck`; untrack tsconfig.tsbuildinfo; remove unused html2canvas and @types/html2canvas; swap uuid for crypto.randomUUID.
- T02 DONE Prisma migration for LendBorrowTransaction (missing from prisma/migrations, so a fresh `migrate deploy` DB 500s on /api/data). Fix or remove the broken seed.ts. Use migrations only.
- T03 DONE `todayLocal()` / local month helpers replacing all `toISOString().split("T")[0]` (wrong day 00:00–06:00 in BD). Fix UTC parse of "YYYY-MM-DD". Unit tests.

## Phase 1 — Security & data integrity (Critical/High)
- T10 DONE Shared zod validation layer. Whitelist fields on all 7 `[id]` PATCH routes (mass assignment lets a user move or plant rows in another account), every create, settings upsert (userId squat), import (cap rows, map fields), merchant-map, budgets, snapshots. Bad id → 404 not 500. Client `id` accepted on create (UUID only, needed for optimistic updates); server-issued ids belong to T20.
- T11 DONE Per-user category ids. Seed defaults on register. Make /api/reset and /api/categories/reset transactional and collision-free. Today the second user to reset loses all categories.
- T12 DONE Auth hardening: rate limits on login and register (AI-route limits moved to T14; forgot-password is now 410). JWT_SECRET under 32 chars warns rather than throws, so a short live secret cannot take the site down; owner to rotate. Password minimum 8. Normalise email. Constant-time login. Pin JWT alg and require a secret of at least 32 bytes. tokenVersion so reset and logout revoke sessions. /api returns 401 JSON, not a redirect. Fix the middleware's `includes(".")` bypass.
- T13 DONE Password reset: remove the token log and the token in the response. Store a hashed token. Real email link plus a reset page (needs an email provider; owner decision). Until then, hide "Forgot password".
- T14 DONE AI routes: requireAuth, per-user rate limits (reuse src/lib/rate-limit.ts), input caps, generic errors, privacy note that data goes to Groq.
- T15 DONE CSV export escaping and formula-injection guard. Security headers (CSP with nonce, frame-ancestors, HSTS, nosniff, Referrer-Policy).

- T16 IN_PROGRESS AI hardening follow-ups (T14 review): optional fail-closed limiter for Groq routes; refund quota when Groq fails; client cooldown on 401/5xx; drain Groq error body; strip \p{Cf} + NFKC in cleanForPrompt; fuller privacy copy (amounts, counts, totals); tests for abort-during-body-read and timer cleanup.

## Phase 2 — Correctness & reliability
- T20 DONE Store `mutate()` helper: optimistic update with rollback and a "not saved, retry" toast. Savings sends deltas.
- T21 DONE Recurring auto-apply as an idempotent server endpoint: catch up on overdue periods, keep month-end dates stable, make it atomic.
- T22 DONE Lend/borrow ↔ transaction linked by a deterministic paired id (sha256 of the entry id; decision 2026-12-01: no schema change). Server-side atomic create/edit/delete of both rows; one-way cascade (paired transactions are read-only on the Transactions page).
- T23 DONE Schema: user relations with onDelete Cascade (no category FKs: refs are bare strings incl. "overall"); `@@index([userId, date])`. Decision 2026-11-30: money stays Float (Decimal would change every API payload to strings for an invisible rounding gain; amounts are displayed at 2 dp). Revisit only if a real rounding bug appears.
- T24 DONE Anomaly detection: need 2+ prior months and a minimum floor; exclude transfers and lend/borrow. Net-worth snapshots server-side. Budget month picker.

- T25 DONE Client data quirks found in T10: liability type read back as `other_liability` (client expects "other"); goals unlink sends `category: undefined` so it never persists; a bad CSV row 400s the whole import with no user feedback (show per-row errors); importer should strip the export guard apostrophe before = + - @.

- T26 PLANNED Follow-ups (T24/T21/T20): [store action for snapshot merge done in T20]; re-run ensure and recurring apply on month change/visibilitychange; recurring merge should update only nextDueDate on existing rows (T21 review); hook/store tests for useApplyRecurring and applyRecurringResult; detect squatted deterministic ids in recurring apply.

## Phase 3 — UX
- T30 PLANNED Confirm dialog plus Undo on every delete; category-in-use guard; typed RESET.
- T31 DONE First-run "Get started" card and "Load demo data".
- T32 PLANNED Mobile bottom nav (Home, Transactions, +, Budget, More) and global quick-add.
- T33 IN_PROGRESS Accessibility: Modal and Drawer dialog semantics, focus trap, aria-labels, toast live region, chart text alternatives, contrast tokens, reduced motion.
- T34 DONE Forms: shared Input with error, hint and ৳ currency variant. en-IN lakh/crore formatting; `-৳5` not `৳-5`.
- T35 DONE app/error.tsx, per-page skeletons, Calendar/Reports empty states.
- T36 DONE README rewrite (Postgres, JWT, Groq, setup).

- T37 IN_PROGRESS Money input follow-ups (T34 review): CSV parseSignedAmount accepts en-IN grouping (৳1,23,456.50); round >2-decimal amounts on edit-load (or enforce 2 dp server-side + CSV); CurrencyInput shows a message on rejected paste, maps Bengali digits; formatCurrencyShort(999.5) -> 1K; "-5" message says must be > 0; category label target when inline create is open; lend-borrow page form uses CurrencyInput + compact formatting.

## Phase 4 — Features (owner to choose)
- T40 PLANNED Accounts/wallets (Cash, bKash, Nagad, bank), transfers, per-account balance.
- T41 PLANNED Navigation regroup into 6 sections with redirects.
- T42 PLANNED PWA manifest/icons; "Due this week" reminders card; transaction search in Ctrl+K.
- Later: split transactions, receipts, offline queue, Playwright smoke suite.
