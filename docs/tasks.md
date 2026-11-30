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

- T16 DONE AI hardening follow-ups (T14 review): optional fail-closed limiter for Groq routes; refund quota when Groq fails; client cooldown on 401/5xx; drain Groq error body; strip \p{Cf} + NFKC in cleanForPrompt; fuller privacy copy (amounts, counts, totals); tests for abort-during-body-read and timer cleanup.

## Phase 2 — Correctness & reliability
- T20 DONE Store `mutate()` helper: optimistic update with rollback and a "not saved, retry" toast. Savings sends deltas.
- T21 DONE Recurring auto-apply as an idempotent server endpoint: catch up on overdue periods, keep month-end dates stable, make it atomic.
- T22 DONE Lend/borrow ↔ transaction linked by a deterministic paired id (sha256 of the entry id; decision 2026-12-01: no schema change). Server-side atomic create/edit/delete of both rows; one-way cascade (paired transactions are read-only on the Transactions page).
- T23 DONE Schema: user relations with onDelete Cascade (no category FKs: refs are bare strings incl. "overall"); `@@index([userId, date])`. Decision 2026-11-30: money stays Float (Decimal would change every API payload to strings for an invisible rounding gain; amounts are displayed at 2 dp). Revisit only if a real rounding bug appears.
- T24 DONE Anomaly detection: need 2+ prior months and a minimum floor; exclude transfers and lend/borrow. Net-worth snapshots server-side. Budget month picker.

- T25 DONE Client data quirks found in T10: liability type read back as `other_liability` (client expects "other"); goals unlink sends `category: undefined` so it never persists; a bad CSV row 400s the whole import with no user feedback (show per-row errors); importer should strip the export guard apostrophe before = + - @.

- T26 DONE Follow-ups (T24/T21/T20): [store action for snapshot merge done in T20]; re-run ensure and recurring apply on month change/visibilitychange; recurring merge should update only nextDueDate on existing rows (T21 review); hook/store tests for useApplyRecurring and applyRecurringResult; detect squatted deterministic ids in recurring apply.

- T27 DONE Follow-ups (T26 review): exponential backoff in rerun-watcher on failure (cap ~10 min); recurring apply skips only a squatted item instead of rolling back all; reconcile a nextDueDate merge skipped due to a pending edit (merge when the key clears); hook tests for useApplyRecurring/useEnsureNetWorthSnapshot.

## Phase 3 — UX
- T30 DONE Confirm dialog plus Undo on every delete; category-in-use guard; typed RESET.
- T31 DONE First-run "Get started" card and "Load demo data".
- T32 DONE Mobile bottom nav (Home, Transactions, +, Budget, More) and global quick-add.
- T33 DONE Accessibility: Modal and Drawer dialog semantics, focus trap, aria-labels, toast live region, chart text alternatives, contrast tokens, reduced motion.
- T34 DONE Forms: shared Input with error, hint and ৳ currency variant. en-IN lakh/crore formatting; `-৳5` not `৳-5`.
- T35 DONE app/error.tsx, per-page skeletons, Calendar/Reports empty states.
- T36 DONE README rewrite (Postgres, JWT, Groq, setup).

- T37 DONE Money input follow-ups (T34 review): CSV parseSignedAmount accepts en-IN grouping (৳1,23,456.50); round >2-decimal amounts on edit-load (or enforce 2 dp server-side + CSV); CurrencyInput shows a message on rejected paste, maps Bengali digits; formatCurrencyShort(999.5) -> 1K; "-5" message says must be > 0; category label target when inline create is open; lend-borrow page form uses CurrencyInput + compact formatting.

- T38 DONE Accessibility follow-ups (T33/T32/T42): move resolveDueDate into src/lib/recurring.ts (shared by due-this-week and recurring-apply); pure helper + test for Header search flat index/ARIA; transactions page Add button should use global quick add (keep local drawer for edit); DOM-level tests for useDialogA11y/Header overlay (needs a dev-only jsdom/happy-dom dependency, decide then); table toggle for dashboard charts; manual phone-width keyboard pass.

- T39 DONE Follow-ups (T30): category usage guard and reassign also cover savings goals (goal.category); test clicking Retry after Undo; replace the delete-failure toast when a restore is queued.

- T43 PLANNED Manual phone-width keyboard/screen-reader pass (bottom nav, More slide-over, quick add, dialogs, search overlay, chart tables) in a real browser; record results. Owner or orchestrator with a logged-in session.

## Phase 4 — Features (owner to choose)
- T40 PLANNED Accounts/wallets (Cash, bKash, Nagad, bank), transfers, per-account balance.
  HELD INTEGRATION: local branch `t40-held` = t40a-schema + T40c + T40d + T40e + T40f + T40g + T40h + T40k + T40l (all approved; 2656 tests green). Push only after the owner confirms migration 7 ran.
  Spec: [docs/specs/accounts.md](specs/accounts.md). Broken into T40a to T40n below (planned 2026-12-01).
  Rollout gate (decision in spec): ONLY the migration directory and the db-runbook entry from T40a are pushed
  immediately. Everything else (including the `schema.prisma` change, because the generated client selects every
  column) is held until the owner confirms `prisma migrate deploy` ran. Server tasks (T40c to T40f) are pushed
  before UI tasks (T40g onward). One task = one coder run (~40 tool calls). DB-level checks run on the pglite
  harness from the scratchpad (not committed); record outputs in the task notes.

  - T40a IN_REVIEW Migration 7: Account table, `AccountType` enum, `accountId`/`toAccountId` on Transaction and RecurringTransaction, FKs (NO ACTION), index, CHECK, backfill default "Cash" per user. Coder: backend-developer. Depends: none. Spec: accounts.md "Migration SQL outline". [Migration pushed d6847c8. schema.prisma commit held on local branch t40a-schema until the owner confirms migrate deploy ran.]
    - Acceptance: `prisma/migrations/<ts>_accounts/migration.sql` is idempotent and additive, with rollback SQL in the header comment; `schema.prisma` updated (Account model, columns, relations, enum) so `prisma migrate diff --from-config-datasource --to-schema` is empty on a migrated pglite DB; `docs/db-runbook.md` gains "Migration 7" (what it does, expected interim diff while `schema.prisma` is old, quiet-time note, verify query counting users without an account and transactions with null `accountId`, rollback note) and Step 2/3b allow-lists updated.
    - Acceptance (pglite, outputs recorded): on a legacy DB (migrations 1 to 6 plus seeded users, transactions, an orphan transaction) the migration creates one Cash account per user, assigns all non-orphan transactions, skips orphans; second run changes nothing; old-code column-set INSERT/SELECT on Transaction still works; deleting a user with accounts and transactions succeeds; deleting a referenced account fails; CHECK rejects `toAccountId` on a non-transfer and `toAccountId = accountId`.
    - Push note: push migration dir + runbook only; hold `schema.prisma`.
  - T40b DONE Pure account logic: types, rules, balance, schemas. Coder: backend-developer. Depends: none (pure; may be pushed before the migration if it imports nothing generated). Spec: accounts.md "Data model", "Balance computation". [Note: accountFieldsShape exported but wired into transaction/recurring schemas in T40d/T40e; md5 default id verified against Postgres in pglite for 54 ids.]
    - Acceptance: `src/types` gains `Account`, `AccountType`, optional `accountId`/`toAccountId` on `Transaction` and `RecurringTransaction`; `src/lib/account-rules.ts` (account type list as a const, `accountRef` lenient UUID-shape check, `validateAccountFields`, `defaultAccountId(userId)` matching the SQL `md5` form, `resolveDefaultAccount`); `src/lib/account-balance.ts` (`computeAccountBalances`, `totalBalance`; integer-paisa sums); zod `accountCreateSchema`/`accountUpdateSchema` and `accountId`/`toAccountId` added to transaction create/update/import and recurring create/update schemas, strict, no zod defaults.
    - Tests: balance (opening, income/expense, transfer both sides, incomplete transfer ignored, null/unknown account to default, archived excluded from total, 0.1+0.2, 1e12), rules (self-transfer, non-transfer with destination), schemas (strict, rejects `userId`, bad ref). typecheck, lint, test pass.
  - T40c IN_REVIEW Accounts API, `/api/data` and lazy default seed. Coder: backend-developer. Depends: T40a (migrated), T40b. Spec: accounts.md "API". [Approved; held on local branch worktree-agent-a6729f1389e488144 until migration 7 confirmed. Follow-ups for T40g/T40m: 409 text on id clash; guard deleting default account while NULL-accountId rows exist; unused _a in accounts.test.ts.]
    - Acceptance: `GET|POST /api/accounts`, `PATCH|DELETE /api/accounts/[id]` (requireAuth, userId-scoped, strict zod, 409 name clash, 409 delete when a transaction or recurring row references it, 404 foreign id); `src/lib/accounts-server.ts` (`ensureDefaultAccount` with deterministic id and skipDuplicates, `assertOwnedAccounts`, `resolveDefaultAccountId`, `nextSortOrder`); `/api/data` returns `accounts` and seeds when the user has none, a seed failure does not fail the load; `/api/reset` deletes transactions, recurring, then accounts and re-seeds in one `$transaction`; P2021/P2022 hint log in `/api/data` and `handlePrismaError`.
    - Tests: mocked-Prisma route tests (scoping by `session.userId`, foreign id 404/400, delete 409, mass-assignment); pglite run of CRUD, seed, reset, user cascade (recorded).
  - T40d IN_REVIEW Transaction write paths carry accounts. Coder: backend-developer. Depends: T40c. Spec: accounts.md "API" (transactions). [Approved; held on local branch worktree-agent-a76c8cff562400dc7 (on top of T40c + t40a-schema) until migration 7 confirmed. Decisions: incomplete transfer allowed on create; PATCH transfer->expense with toAccountId stored = 400; import row fallback (unowned->default, owned archived kept, bad toAccountId->null, {count, remapped}). T40i note: PATCH accountId:null on a stored-null legacy transfer now 400s; form must not echo accountId:null, or treat null->null as unchanged.]
    - Acceptance: `POST /api/transactions` fills the default account when omitted, enforces transfer rules and account ownership/archived checks; `PATCH /api/transactions/[id]` validates the merged state inside `$transaction` only when type or account fields are in the patch; `/api/transactions/import` accepts per-row `accountId`, verifies the distinct ids with one query, accepts transfer rows without destination; client `src/lib/api.ts` import mapper forwards `accountId`/`toAccountId`; `Transaction` rows returned include both fields.
    - Tests: route tests for each rule above, legacy incomplete transfer title edit still succeeds, foreign/archived account 400, import with mixed accounts; update `mass-assignment.test.ts` and `client-payloads.test.ts`; pglite run of create/patch/import (recorded).
  - T40e IN_REVIEW Recurring carries accounts (server). Coder: backend-developer. Depends: T40d. Spec: accounts.md "API" (recurring). [Approved; held on local branch worktree-agent-a6ba594fdb2a8239c until migration 7 confirmed.]
    - Acceptance: recurring create/update routes accept and verify `accountId`/`toAccountId` (same rules as transactions); `applyRecurring` copies both onto each occurrence, falling back to the default active account when the stored one is archived or missing; deterministic occurrence ids unchanged; idempotency and claim logic untouched.
    - Tests: extend `recurring-apply.test.ts` and route tests (account copied, archived fallback, transfer recurring copies destination, replay creates no duplicates); pglite replay check (recorded).
  - T40f IN_REVIEW Lend/borrow pair carries an account (server). Coder: backend-developer. Depends: T40d. Spec: accounts.md "API" (lend/borrow). [Approved; held.]
    - Acceptance: `lendBorrowCreateSchema`/`UpdateSchema` accept optional `accountId`; `createLendBorrowWithPair` writes it (default when omitted) onto the paired Transaction; update patches the pair's `accountId` only when given (legacy-pair path included); no column added to `LendBorrowTransaction`; `pairedTransactionPatch` semantics for other fields unchanged; ownership verified inside the existing `$transaction`.
    - Tests: extend `lend-borrow.test.ts` and `lend-borrow-pair.test.ts`; foreign account rejected; pglite check of create/update/delete pair (recorded).
  - T40g IN_REVIEW Store: accounts slice, hydration, `AccountSelect`. Coder: frontend-developer. Depends: T40c, T40d (server pushed). Spec: accounts.md "UI". [Approved; held on local branch worktree-agent-aa7e36121a288c422 (e9596e6) until migration 7 confirmed. Follow-ups: AccountSelect DOM test after rebase on main (happy-dom); edit forms treat value resolved from null as unchanged.]
    - Acceptance: `accounts` list slice (add/update/archive/delete through `mutate`, rollback, delete skips when referenced locally), hydrated from `/api/data`, included in `LIST_SLICES` and `resetAll` (re-hydrate accounts on reset success); `api.accounts` client; `AccountSelect` component (active accounts, default preselected, hidden when there are none); `FilterState.accountId` added with default `""`.
    - Tests: store tests for optimistic add/archive/delete and failure rollback with toast; `AccountSelect` hides when empty; resetAll rollback test updated.
  - T40h IN_REVIEW `/accounts` page. Coder: frontend-developer. Depends: T40g. Spec: accounts.md "UI". [Approved; merged into t40-held.]
    - Acceptance: page and sidebar entry; list shows type icon, name, balance (from `computeAccountBalances`), archived section; create/edit modal (name, type, opening balance, errors via shared Input/CurrencyInput); archive with confirm when balance is non-zero; Delete shown only for unreferenced accounts, otherwise Archive; up/down reorder; empty and loading states; basic a11y (labels, dialog semantics via existing Modal).
    - Tests: pure helpers (sort, delete-eligibility) unit-tested; typecheck, lint, test, build pass.
  - T40i IN_PROGRESS TransactionForm, list and filter. Coder: frontend-developer. Depends: T40g, T40d. Spec: accounts.md "UI".
    - Acceptance: form shows account picker (default preselected); Transfer shows From/To pickers with validation (both required, different), hides Category (stores `cat-others`), edit prefills, type switch away from transfer clears `toAccountId`; list rows show an account chip and "bKash -> Cash" for transfers and "Transfer (no destination)" for legacy ones; `TransactionFilters` account select and `useFilteredTransactions` account filter match resolved from OR to; locked lend/borrow rows unchanged.
    - Tests: `useFilteredTransactions` account filter cases (null account resolves to default, transfer matches either side); form validation helper unit tests.
  - T40j IN_PROGRESS Dashboard balances. Coder: frontend-developer. Depends: T40h. Spec: accounts.md "UI".
    - Acceptance: "Total Balance" stat card uses the sum of active account balances (legacy income minus expense when no active account); new `AccountBalances` card lists active accounts with balances and links to `/accounts`; monthly income/expense/savings-rate cards unchanged and still exclude transfers.
    - Tests: stat computation helper unit-tested including a transfer (total unchanged) and opening balance.
  - T40k IN_REVIEW CSV import account picker and demo-data regression. Coder: frontend-developer. Depends: T40d, T40g. Spec: accounts.md "Compatibility". [Approved; merged into t40-held.]
    - Acceptance: import page has "Import into account" (default preselected) and attaches `accountId` to every row at submit; summary shows how many transfer rows will not move money; `csv-import.ts` row parsing unchanged; demo data loads and removes with no account fields (server assigns default) and its transfer rows render as "no destination"; import with no accounts available still works.
    - Tests: payload builder unit test, existing `csv-import*.test.ts` and `demo-data.test.ts` still pass.
  - T40l IN_REVIEW Recurring and lend/borrow pickers. Coder: frontend-developer. Depends: T40e, T40f, T40g. Spec: accounts.md "UI". [Note from T40e/T40d: forms must not echo accountId:null on a stored-null legacy transfer, and changing accountId on a destination-less transfer 400s unless a destination is sent.] [Approved; merged into t40-held.]
    - Acceptance: recurring page form and TransactionForm's "create recurring template" path send the chosen account (transfer template: from/to); lend/borrow form has an optional account picker (default preselected) and edit prefills from the paired transaction (`pairIdFor`); store `addLendBorrow`/`updateLendBorrow` optimistic paired row carries the account and rolls back with the pair.
    - Tests: store tests for lend/borrow optimistic pair with account and rollback; recurring payload tests.
  - T40m PLANNED Regression sweep and runbook/README closure. Coder: fullstack-developer. Depends: T40a to T40l. Spec: accounts.md "Testing strategy", "Acceptance criteria". [Include: undo toast should skip when restore hit a tolerated 409; recurring From-picker fallback hint when no active account qualifies; contract test running buildRecurringAccountFields/buildAccountPatch output through route merge logic; consolidate account-form.ts and transaction-accounts.ts helpers; lend-borrow "(optional)" label wording; T40c 409 text on id clash.]
    - Acceptance: tests asserting transfers (with accounts) do not change income/expense totals, `getMonthlyData`, reports data and anomaly output; end-to-end pglite script covering migrate legacy data, then accounts CRUD, transfer, CSV import, recurring apply, lend/borrow, reset, user delete (output recorded in task notes); README feature list and `docs/db-runbook.md` verify step updated (drift check empty after the code lands); full `typecheck`, `lint`, `test`, `build` pass.
  - T40n PLANNED (stretch, optional) Move or merge transactions between accounts. Coder: fullstack-developer. Depends: T40m. Spec: accounts.md "Edge cases" (existing history lands in "Cash").
    - Acceptance: `POST /api/accounts/[id]/merge {into}` moves all transactions and recurring rows (both columns) to the target in one `$transaction`, then archives the source; both accounts must be the user's; 400 for same or archived target; UI action on `/accounts` with confirm; store mutate with rollback; tests for scoping, transfer rows that would become self-transfers (rejected or destination cleared, state the rule in the PR).
- T41 DONE Navigation regroup into 6 sections with redirects.
- T42 DONE PWA manifest/icons; "Due this week" reminders card; transaction search in Ctrl+K.
- Later: split transactions, receipts, offline queue, Playwright smoke suite.
