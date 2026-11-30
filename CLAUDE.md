# MoneyPilot

Personal-finance app owned by a single owner. Next.js 15.5 (App Router), React 19, Prisma 7 + Postgres (`@prisma/adapter-pg`), Tailwind 4, Zustand, jose (JWT sessions), Recharts.

## Commands (run from the repo root)

- `npm run dev` - dev server (Turbopack)
- `npm run build` - `prisma generate && next build` (needs `DATABASE_URL` and `JWT_SECRET` in the environment)
- `npm test` - Vitest (`vitest run`); tests live next to the code as `*.test.ts`
- `npm run lint` - ESLint flat config (`eslint.config.mjs`)
- `npm run typecheck` - `tsc --noEmit`

Run typecheck, lint, test and build before handing work over.

## Rules

- Never print or commit `.env` or any secret value. `.env.example` holds placeholders only.
- Every API route must scope its queries by `session.userId`. Never trust a client-supplied user id or row id without that scope.
- No new runtime dependencies without a task in `docs/tasks.md`.
- `docs/tasks.md` is the task queue and source of truth for status; `docs/specs/` holds specs.
- Client code uses `crypto.randomUUID()`, which browsers only expose on HTTPS or localhost; test on a LAN IP via HTTPS or a tunnel.
- Schema changes need a Prisma migration in `prisma/migrations`. The owner applies migrations manually with `npx prisma migrate deploy`; do not run them against the live database, and push code that depends on a new migration only after the owner confirms it ran.
- Generated Prisma client lives in `src/generated/prisma` and is git-ignored.
