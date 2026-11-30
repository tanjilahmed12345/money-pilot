# MoneyPilot

MoneyPilot is a personal finance web app. Each user signs up with an email and password, and their data is stored in a Postgres database. The app tracks income, expenses and transfers, budgets, recurring items, savings goals, net worth, and money lent to or borrowed from other people. It also offers optional AI features (powered by Groq) that categorise merchants and write a short spending summary.

## Features

Every page requires a signed-in account. Visiting any page while signed out redirects to `/auth`. `/` redirects to `/dashboard`.

| Page | Route | What it does |
|---|---|---|
| Dashboard | `/dashboard` | Stat cards, stats bar, budget alerts, spending anomaly alerts, month-over-month comparison, top spending, recent transactions, spending breakdown, cash flow trend, and the AI spending insight. A new account with no transactions sees a dismissible "Get started" card instead, with a "Load demo data" option (three months of sample ৳ data, removable from the banner shown while it exists). |
| Transactions | `/transactions` | Add, edit, delete and duplicate income, expense and transfer transactions. Filter by type, category, date range and amount, sort, search, and choose the page size. Filters are kept in the URL. |
| Analytics | `/analytics` | An Overview tab (category pie chart, monthly bar chart, spending trend, anomaly cards) and a Trends tab (category trends over time and a this-month versus average table). |
| Budget | `/budget` | Monthly budgets, overall or per category, with progress bars. Status turns to Warning at 75% and Critical at 90% of the budget. Copy the previous month's budgets into the selected month. |
| Calendar | `/calendar` | Month grid of daily spending. Select a day with transactions to see them. |
| Goals | `/goals` | Savings goals with a name, icon, colour, target and deadline. Add or withdraw funds, and track progress, remaining days and the required monthly amount. |
| Net Worth | `/net-worth` | Assets (bank, investment, property, cash, other) and liabilities (loan, credit card, mortgage, other). Monthly net worth snapshots feed a net-worth-over-time chart. |
| Recurring | `/recurring` | Templates for repeating transactions (daily, weekly, monthly, yearly) with a tag (subscription, bill, income, other). Pause or resume templates, and apply the next occurrence manually. Due items are applied automatically by the server; the apply endpoint is idempotent. |
| Lend & Borrow | `/lend-borrow` | Record money you lent or borrowed, with person, amount, date, payment method (Cash, Bank, bKash, Nagad, Other or custom) and a note. Totals per person, with search and a lent/borrowed filter. |
| Reports | `/reports` | Monthly or yearly summary with income, expenses, net savings, savings rate, top categories and biggest expense. Export as PDF, PNG, JPG or WebP. |
| Import CSV | `/import` | Upload a bank statement CSV, preview the rows, auto-categorise them, flag duplicates of existing transactions, and import the rows you select. Dates in ISO, MM/DD/YYYY and DD/MM/YYYY formats are recognised. A single import is limited to 5,000 rows. |
| Settings | `/settings` | Theme (light, dark, system), currency (৳, $, €), category management, JSON export, CSV export, JSON import, and Reset All Data. |

Other: a search box in the header (focus it with Ctrl+K or Cmd+K) and a Log out button.

### AI features (Groq)

AI features are optional. They need `GROQ_API_KEY` on the server. Without it, the AI endpoints return a generic "AI features are unavailable right now" error (HTTP 503) and the rest of the app keeps working. The model is `llama-3.3-70b-versatile`, called from the server only, with a 15 second timeout.

- **Auto-categorise.** When you add a transaction or import a CSV, the category comes from, in order: your saved merchant rules, built-in keyword rules, and then Groq if nothing matched. Limit: 60 requests per user per hour. After a rate-limit or unavailable response, the client stops calling the API for a cooldown period and falls back to the other rules.
- **Spending summary.** The dashboard's AI Spending Insight card writes a short summary of the last 7 days compared with the 7 days before. It runs only when you click Generate or Refresh. The latest summary is stored in the database. Limit: 10 generations per user per day.

**Privacy.** When these features run, data leaves your server and goes to Groq:

- Auto-categorise sends the merchant name and your category ids and names.
- The summary sends your category names, per-category amounts and transaction counts, income and expense totals, and the currency symbol for the two periods.

The app shows a note about this next to each feature. Nothing else is sent, and the API key is never exposed to the browser. If you do not want any data sent to Groq, do not set `GROQ_API_KEY`.

### Security

- Accounts use an email and a password of 8 to 128 characters. Passwords are stored as bcrypt hashes (cost 12).
- Sessions are JWTs (HS256, 7 days) stored in an HttpOnly, SameSite=Lax cookie, which is also Secure in production.
- Login is rate limited: 5 attempts per IP and email per 15 minutes, and 30 per IP per 15 minutes. Registration is limited to 5 per IP per hour. Counters live in Postgres (the `RateLimit` table) and store hashed keys only.
- Logging out revokes every session for that user, on all devices. Each user has a `tokenVersion` that is bumped on logout, and a token is valid only while its version matches.
- Every API route outside `/api/auth/` requires a session and scopes its queries to the signed-in user. Request bodies are validated with zod.
- Responses carry security headers: Content-Security-Policy, Strict-Transport-Security, X-Content-Type-Options, X-Frame-Options (`DENY`), Referrer-Policy and Permissions-Policy. See `next.config.ts`.

**Password reset is currently unavailable.** `/api/auth/forgot-password` and `/api/auth/reset-password` return HTTP 410, and the sign-in page has no reset option, because there is no email provider. Contact the site owner if you are locked out.

## Tech stack

- [Next.js](https://nextjs.org/) 15 (App Router) and [React](https://react.dev/) 19
- TypeScript
- [Tailwind CSS](https://tailwindcss.com/) 4
- [Zustand](https://zustand.docs.pmnd.rs/) for client state
- [Recharts](https://recharts.org/) for charts
- [Prisma](https://www.prisma.io/) 7 with PostgreSQL through `@prisma/adapter-pg`
- [jose](https://github.com/panva/jose) for JWT sessions, and bcryptjs for password hashing
- [zod](https://zod.dev/) for request validation
- [Groq](https://groq.com/) for the AI features
- PapaParse (CSV import), and html-to-image with jsPDF (report export)

## Local setup

### Prerequisites

- Node.js 22.12 or later (`engines` in `package.json`)
- npm
- A PostgreSQL database for development. Do not point a dev checkout at a production database.

### Steps

1. Install dependencies. This also runs `prisma generate`.

   ```bash
   npm ci
   ```

2. Create your environment file and edit the values.

   ```bash
   cp .env.example .env
   ```

   | Variable | Required | Description |
   |---|---|---|
   | `DATABASE_URL` | Yes | Postgres connection string, `postgresql://USER:PASSWORD@HOST:PORT/DATABASE`. |
   | `JWT_SECRET` | Yes | Secret that signs session tokens. Use 32 or more random characters. The app fails to start without it and logs a warning if it is shorter than 32 characters. |
   | `GROQ_API_KEY` | No | Enables the AI features. Get a key at [console.groq.com](https://console.groq.com/). |

   Generate a secret with either command:

   ```bash
   openssl rand -base64 48
   node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"
   ```

   Never commit `.env`. `.env.example` holds placeholders only.

3. Apply the migrations to your development database.

   ```bash
   npx prisma migrate deploy
   ```

4. Start the dev server (Turbopack).

   ```bash
   npm run dev
   ```

   Open [http://localhost:3000](http://localhost:3000) and create an account on the sign-in page.

**Note:** The client uses `crypto.randomUUID()`, which browsers expose only on HTTPS or on `localhost`. Opening the dev server by a LAN IP address over plain HTTP will break creating records. Use `localhost`, HTTPS, or a tunnel.

## Scripts

Run these from the repository root.

| Command | What it does |
|---|---|
| `npm run dev` | Dev server with Turbopack. |
| `npm run build` | `prisma generate && next build`. Needs `DATABASE_URL` and `JWT_SECRET` in the environment. |
| `npm start` | Serve the production build. |
| `npm test` | Run the Vitest suite once (`vitest run`). |
| `npm run lint` | ESLint. |
| `npm run typecheck` | `tsc --noEmit`. |
| `npm run db:status` | `prisma migrate status`. |
| `npm run db:deploy` | `prisma migrate deploy`. Applies pending migrations. |
| `npm run db:migrate` | `prisma migrate dev`. Development databases only. **Never run it against production.** It can offer to reset the database, which deletes all data. |
| `npm run db:studio` | Open Prisma Studio. |

## Deployment

MoneyPilot is deployed on Vercel. Set `DATABASE_URL`, `JWT_SECRET` and (optionally) `GROQ_API_KEY` as environment variables for the project.

Database migrations are not run by the build. Apply them manually, following [docs/db-runbook.md](docs/db-runbook.md): back up first, check state with `npx prisma migrate status`, then run `npx prisma migrate deploy`. Do not use `prisma db push`.

The login rate limiter reads the client IP from headers that Vercel's edge sets. Outside Vercel those headers can be spoofed by clients, which weakens the limit.

## Testing

Tests use [Vitest](https://vitest.dev/) in a Node environment (`vitest.config.mts`), with each test file in its own process.

```bash
npm test
```

Tests sit next to the code they cover, as `*.test.ts` files under `src/`:

- `src/app/api/**` for API routes (auth, AI routes, recurring apply, net worth snapshots, savings goals, validation and mass-assignment checks)
- `src/lib/**` for auth, rate limiting, validation, CSV import, recurring logic, anomaly detection and more
- `src/store/**` for the client store's optimistic updates
- `src/utils/**` for date and formatting helpers
- `src/middleware.test.ts` and `src/next-config.test.ts` for route protection and security headers

Before handing work over, run `npm run typecheck`, `npm run lint`, `npm test` and `npm run build`.

## Project structure

```
prisma/
  schema.prisma          Data model
  migrations/            SQL migrations (applied manually in production)
docs/
  db-runbook.md          Production migration procedure
  tasks.md               Task queue and status
  specs/                 Specs
src/
  app/                   App Router pages (one folder per route listed above, plus auth/)
  app/api/               API routes (auth, transactions, budgets, categories, recurring,
                         savings-goals, assets, liabilities, net-worth-snapshots,
                         lend-borrow, settings, merchant-map, ai-summary,
                         spending-summary, categorize-merchant, data, reset)
  components/            UI primitives, charts, dashboard widgets, shared layout
  hooks/                 Hydration, recurring apply, net worth snapshot, filters
  lib/                   auth, rate limiting, Groq client, zod validation, Prisma client,
                         CSV import, recurring and anomaly logic
  store/                 Zustand store and optimistic mutation helper
  utils/                 Date and formatting helpers
  middleware.ts          Redirects or rejects unauthenticated requests
next.config.ts           Security headers and CSP
```

The generated Prisma client is written to `src/generated/prisma` and is git-ignored.
