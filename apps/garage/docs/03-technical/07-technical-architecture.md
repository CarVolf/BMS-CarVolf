# CarVolf BOS: Technical Architecture

| | |
| --- | --- |
| Document | 07 · Technical Architecture |
| Product | CarVolf BOS, built and deployed as **CarVolf Garage** |
| Version | 1.0 (draft for review) |
| Date | 23 Nov 2026 |
| Companions | [02 · Product Requirements](../01-business/02-product-requirements.md) (non-functional requirements PR-201 – PR-219), [03 · User Roles and Permissions](../01-business/03-user-roles-permissions.md), [05 · Functional Specification](../02-product-ux/05-functional-specification.md), [Data model](../architecture/data-model.md), [Operations runbook](../operations/runbook.md), [Performance](../operations/performance.md) |
| Source of truth | `package.json`, `next.config.ts`, `vercel.json`, `src/env.ts`, `src/proxy.ts`, `src/instrumentation.ts`, `src/server/**`, `src/app/**`, `drizzle/`, `.github/workflows/ci.yml`. Inspected on branch `Sufiyan/run-project-523140` (based on `bd184c4`, the last production deploy) |

### Conventions

| Label | Meaning |
| --- | --- |
| **Existing** | Built and in the repository today |
| **In progress** | Written on another branch, not merged |
| **Proposed** | Recommended by this document; not built. Collected in section 33 |
| **[Confirm]** | A fact the code can't show (account settings, provider choices) |

Sections 1–29 describe the existing architecture. Proposals appear only in clearly marked rows and in sections 31–33.

### Supabase

**Supabase is not used.** No Supabase package, client, project configuration, auth, storage or realtime exists in the repository. The word appears only in `.env.example` as one example of where a Postgres `DATABASE_URL` may point ("local Postgres, Neon, Supabase, RDS, …"), and in a legacy audit of the original prototype. The database is Neon Postgres, identity is Better Auth, storage is Vercel Blob. Section 30 (AD-04) records why Supabase is not adopted and the one role it could play.

---

## 1. System overview

CarVolf Garage is a multi-tenant SaaS for Indian car workshops: each garage (tenant) runs check-in, inspections, estimates, job cards, QC, invoicing with GST, payments, inventory and purchasing across one or more branches. CarVolf staff run a platform console to onboard garages, set plans and maintain shared master data.

| Property | Existing design |
| --- | --- |
| Shape | One full-stack Next.js 16 application (modular monolith): UI, server actions, route handlers and the domain layer in one deployable |
| Tenancy | Shared database, shared schema; every operational row carries `garage_id`; every query filters by it |
| Data | One PostgreSQL database for tenants, identity, operations, audit and rate-limit counters. No Redis, no queue |
| Hosting | Vercel (Node runtime, projects `garage-carvolf` and `volfconsole-carvolf`, functions in `sin1`) and Neon Postgres (`db-carvolf`, `quiet-cherry-82250960`, **Singapore**, since 15 Dec 2026; started empty); live at `garage.carvolf.com` and `volfconsole.carvolf.com`. Data in India is **not yet met** (TR-12) |
| Scale today | Pilot: a handful of garages. Measured headroom: lists stay under ~100 ms on a synthetic 3.25-million-row garage set (performance.md) |
| Codebase | 621 TypeScript files; 69 tables in 9 schema files; 13 SQL migrations; 20 route handlers; 43 server-action files |

## 2. High-level architecture

```mermaid
flowchart LR
  subgraph Clients
    B[Browser<br/>desk, tablet, phone]
    P[Public QR page<br/>/v/token]
    U[Uptime checker]
  end
  subgraph Vercel["Vercel · Node runtime"]
    PX[proxy.ts<br/>cookie redirect]
    APP[Next.js 16 App Router<br/>RSC pages · server actions · route handlers]
    DAL[DAL<br/>src/server/auth/session.ts]
    DOM[Domain services<br/>src/features/*/service.ts<br/>src/server/inventory/stock.ts]
    BA[Better Auth<br/>/api/auth/*]
  end
  subgraph Data
    NEON[(Neon Postgres 18<br/>Singapore<br/>pooled endpoint)]
    BLOB[(Vercel Blob<br/>public images)]
  end
  SEN[Sentry<br/>optional]
  B --> PX --> APP
  P --> APP
  U -->|/api/health| APP
  APP --> DAL --> DOM --> NEON
  APP --> BA --> NEON
  DOM --> BLOB
  APP -. errors .-> SEN
  B -. browser errors .-> SEN
```

Everything a request needs (identity, tenant context, permissions, data) is resolved inside the same Vercel function against the same database. There is no separate API service, no message broker and no cache server.

## 3. Technology stack inventory

| Layer | Technology | Version (package.json) | Role |
| --- | --- | --- | --- |
| Runtime | Node.js | CI 24; Vercel 22.x LTS [Confirm] | Server functions (Edge not used: `pg` and Better Auth need Node) |
| Framework | Next.js | 16.4.6 | App Router, React Server Components, server actions, Cache Components, partial prerendering, Turbopack |
| UI runtime | React, React DOM | 19.3.0 | `<ViewTransition>`, `useActionState`, Suspense streaming |
| Language | TypeScript | 5.x | Strict typing end to end |
| Styling | Tailwind CSS (+ `@tailwindcss/turbopack`), `tw-animate-css` | 4.3.3 | Ghost-UI tokens and slot styles |
| Components | Radix UI (`radix-ui`), Base UI (`@base-ui/react`), `cmdk`, `vaul`, `embla-carousel-react`, `react-day-picker`, `input-otp`, `react-resizable-panels`, `sonner`, `lucide-react` | | Ghost-UI component library kept in the repo |
| Tables | TanStack Table | 9.3 | Server-driven lists |
| Forms | React Hook Form + `@hookform/resolvers`, Zod | 7.92 / 4.6 | One schema validates the form and the server action |
| Charts | Recharts | 3.8 | Through the themed `chart` component |
| Database driver | `pg` (node-postgres) | 8.23 | Pool per instance |
| ORM / migrations | Drizzle ORM, drizzle-kit | 0.45 / 0.31 | Typed SQL, generated migrations in `drizzle/` |
| Identity | Better Auth | 1.7 | Email + password, sessions in our database, rate limits |
| Files | `@vercel/blob` | 2.9 | Public images (logos, garage icon, cover) |
| Errors | `@sentry/nextjs` | 11.12 | Server, edge and browser; loaded only with a DSN in production |
| Utilities | `date-fns`, `qrcode`, `clsx`, `tailwind-merge`, `class-variance-authority`, `server-only` | | |
| Local database | PGlite (`@electric-sql/pglite`, `pglite-socket`) | 0.5 | Postgres in WebAssembly for development and tests |
| Tests | Vitest, Playwright, `@axe-core/playwright` | 5.1 / 1.65 / 4.14 | Unit, integration, guardrail, end-to-end, accessibility |
| Lint | ESLint + `eslint-config-next` | 9 / 16.4.6 | |
| CI | GitHub Actions (`ci.yml`) with `postgres:17` service | | Typegen, typecheck, lint, migrate, test, build |
| Hosting | Vercel, Neon | | Production only (section 28) |

## 4. Application folder structure

```
.
├── src/
│   ├── app/                         Next.js App Router
│   │   ├── (auth)/login             Sign-in
│   │   ├── (garage)/…               Garage app, 65 pages (layout loads the session inside <Suspense>)
│   │   ├── admin/…                  Platform console, 26 pages
│   │   ├── api/auth/[...all]        Better Auth handler
│   │   ├── api/health               Liveness + database round trip
│   │   ├── api/notifications(/feed) Bell count and feed (polled)
│   │   ├── **/export/route.ts       CSV exports (GET), 16 handlers
│   │   ├── set-password, change-password, no-access, v/[token] (public vehicle page)
│   │   └── error.tsx, not-found     Error boundaries
│   ├── proxy.ts                     Optimistic cookie redirect (Next 16 "proxy", formerly middleware)
│   ├── instrumentation.ts           Server instrumentation: Sentry or structured log for request errors
│   ├── instrumentation-client.ts    Browser Sentry (only with a DSN)
│   ├── env.ts                       Zod-validated environment
│   ├── config/                      modules.ts, role-templates.ts, navigation.ts, status.ts, checklists.ts
│   ├── lib/                         Pure code: access.ts, money.ts, quantity.ts, numbering.ts, validation.ts, format.ts, action.ts
│   ├── server/                      Server-only infrastructure
│   │   ├── auth/                    auth.ts (Better Auth), session.ts (DAL and guards)
│   │   ├── db/                      index.ts (pool), schema/*.ts (69 tables), scope.ts, sequence.ts, id.ts
│   │   ├── inventory/stock.ts       The only code that changes stock
│   │   ├── audit.ts, platform-audit.ts   Activity logs
│   │   ├── rate-limit.ts, export.ts, storage.ts, documents/letterhead.ts
│   │   ├── notify/sms.ts            Placeholder (logs in development, sends nothing)
│   │   └── observability/           logger.ts, sentry.ts, scrub.ts
│   ├── features/<module>/           One folder per module: schemas.ts, queries.ts, service.ts, actions.ts, components
│   ├── components/                  ui/, layout/, data-table/, forms/, documents/, carvolf/, brand/
│   ├── hooks/, styles/              Client hooks; Ghost-UI colour tokens and slot styles
├── drizzle/                         SQL migrations + journal (committed)
├── tests/                           unit (35), integration (34), guardrails (7)
├── e2e/                             Playwright specs (7)
├── scripts/                         seed, demo data, perf seed, backup, restore drill, verify, bootstrap, docs export, design check
├── docs/                            Business, product, technical, design, operations, plan
├── next.config.ts, vercel.json, drizzle.config.ts, playwright.config.ts, vitest.config.mts
└── .github/workflows/ci.yml
```

## 5. Frontend architecture

| Concern | Existing design |
| --- | --- |
| Rendering | React Server Components by default. Pages fetch on the server through feature `queries.ts`; client components (`"use client"`) only for interactive parts: forms, tables' URL state, dialogs, charts |
| Cache Components and PPR | `cacheComponents: true`, `partialPrefetching: true`. The static shell prerenders; session-dependent parts stream inside `<Suspense>` (the garage layout wraps the session read) |
| Navigation | `<Link>` with partial prefetching; page bodies cross-fade through `<ViewTransition>` (`PageTransition`). No route `loading.tsx` (React's 300ms fallback hold would slow every navigation) |
| URL state | Lists keep search, filters, tabs, sort and page in the URL (`src/lib/list-params.ts`), so views are shareable and exports match the screen |
| Forms | React Hook Form + Zod resolver on the client; the same Zod schema re-validates in the server action; results come back as `ActionResult` |
| Client data | No client-side data store or fetch library. Mutations go through server actions; the server re-renders. The bell polls `/api/notifications` every 60 s while visible |
| Components | Ghost-UI in `src/components/ui` (Radix + Tailwind), CarVolf layout and data-table components; design rules enforced by `npm run check:design` and guardrail tests |
| Printing | A4 document pages (`src/components/documents/document.tsx`) printed by the browser; no server PDF |
| Bundling | Turbopack (dev and build) |

## 6. Backend architecture

The backend is the server half of the same Next.js app, layered as follows.

```mermaid
flowchart TD
  E1[Page · RSC] --> G1[requireModule / requirePlatform]
  E2[Server action · use server] --> G2[assertCan / assertPlatform]
  E3[Route handler · GET export, health, notifications, auth] --> G3[assertCan + rate limit / none for health]
  G1 --> Q[Feature queries.ts<br/>read models, garage-scoped]
  G2 --> V[Zod schema] --> T[db.transaction]
  T --> S[Feature service.ts<br/>domain rules, row locks]
  S --> ST[stock.ts]
  S --> SEQ[sequence.ts<br/>allocateNumber]
  S --> AU[audit.ts<br/>logActivity]
  S --> NO[notify]
  Q --> DB[(Postgres)]
  ST --> DB
  SEQ --> DB
  AU --> DB
  NO --> DB
  G3 --> Q
```

| Layer | Location | Responsibility |
| --- | --- | --- |
| Entry points | `src/app/**/page.tsx`, `actions.ts` (`"use server"`), `route.ts` | Thin: guard, parse, call the layer below, return |
| Guards (DAL) | `src/server/auth/session.ts` | Session, tenant, branch, plan modules and rights; throws `ForbiddenError` or redirects |
| Validation | `src/features/*/schemas.ts`, `src/lib/validation.ts` | Zod schemas shared with the client |
| Domain services | `src/features/*/service.ts`, `job-sheets/workflow.ts`, `src/server/inventory/stock.ts` | Business rules; run inside the caller's transaction; lock the rows they change in a fixed order (job → sheet → stock) |
| Read models | `src/features/*/queries.ts` | Garage- and branch-scoped queries for lists, stats and detail pages |
| Cross-cutting | `sequence.ts`, `audit.ts`, `notify.ts`, `rate-limit.ts`, `export.ts`, `storage.ts` | Numbering, audit, notifications, limits, CSV, files |
| Data access | Drizzle over `pg` | Typed SQL; tenant helpers `inGarage` / `liveInGarage` (`src/server/db/scope.ts`) |

## 7. Next.js architecture

| Feature | Use |
| --- | --- |
| App Router route groups | `(auth)`, `(garage)` and `admin` with their own layouts and shells |
| Server Components | All pages and layouts; data loading on the server |
| Server Actions | All mutations (43 action files); body limit 4 MB for image uploads (`experimental.serverActions.bodySizeLimit`) |
| Route Handlers | 20: Better Auth, health, two notifications endpoints, 16 CSV exports |
| `proxy.ts` | Next 16's request proxy (replaces `middleware.ts`): redirects requests without a session cookie to `/login?next=…`; excludes public paths |
| Cache Components | `"use cache"` with `cacheLife("days")` and `cacheTag` for branding and brand assets; `updateTag` on change; `revalidatePath` after numbering changes |
| `instrumentation.ts` | `register()` loads Sentry when configured; `onRequestError` reports to Sentry or the structured log |
| Typed routes | `next typegen` in CI; `PageProps<"/route">` types |
| Headers | `next.config.ts` sets CSP and security headers on every path (section 21) |
| Instant navigation insights | `experimental.instantInsights` at `manual-warning`: segments opt in with `export const instant` |

## 8. API architecture

The product has **no public REST or GraphQL API**. The browser talks to the server through three channels:

| Channel | Used for | Contract |
| --- | --- | --- |
| Server actions (RPC over POST) | Every create, update and workflow action | Typed function call; input validated by Zod; returns `ActionResult<T> = { ok: true, data, message? } \| { ok: false, message, fieldErrors? }` |
| Route handlers (HTTP GET/POST) | `/api/auth/*` (Better Auth), `/api/health`, `/api/notifications` (count, mark read), `/api/notifications/feed`, `GET …/export` (CSV) | JSON or `text/csv`; same DAL guards; exports rate-limited and audited |
| RSC payload | Page data | Streamed by Next; not a public contract |

Public, unauthenticated endpoints: `/api/health` (no details), `/v/[token]` (public vehicle history, rate-limited 60/min/IP), `/set-password` (rate-limited), `/delivery/gate` behind sign-in.

**Proposed:** a versioned REST API (`/api/v1`) with API keys per garage only when integrations need it (fleet, insurance, accounting export; PRD PR-196). Not needed for Release 1 or 2.

## 9. Authentication architecture

| Element | Existing design |
| --- | --- |
| Provider | Better Auth 1.7, email + password, mounted at `/api/auth/[...all]` |
| Scope | **Identity only**: users, credentials, sessions. All authorisation is CarVolf's own (section 10) |
| Storage | Better Auth tables in our Postgres (`user`, `account` with password hash, `session` with IP and user agent, `verification` with hashed tokens) through the Drizzle adapter |
| Sign-up | Disabled in production (`disableSignUp`); people join by invite; garages are created by CarVolf |
| Sessions | HTTP-only cookie; 7-day expiry, refreshed daily; cookie cache 5 minutes (signed) to avoid a database read on every request; `Secure` in production (env check requires `https://` for `BETTER_AUTH_URL`) |
| Password | Minimum 8 characters; set via one-time links (72 h); forced change after a temporary password (`must_change_password`) |
| Rate limits | Stored in the `rate_limit` table so they hold across instances: sign-in 5/min, sign-up 3/min, change-password 5/min, reset 3/15 min, others 100/min per IP |
| Email verification | Off until an email provider exists |
| Sign-out other devices | My Profile |
| Not built | Email delivery, password reset by email, phone OTP (PRD PR-098), 2FA for console admins (document 03, PERM-019) |

### 9.1 Sign-in flow

```mermaid
sequenceDiagram
  autonumber
  actor U as User
  participant B as Browser
  participant PX as proxy.ts
  participant BA as Better Auth (/api/auth)
  participant DB as Postgres
  participant DAL as session.ts
  U->>B: Open /job-sheets
  B->>PX: GET /job-sheets (no cookie)
  PX-->>B: 302 /login?next=/job-sheets
  U->>B: Email + password
  B->>BA: POST /api/auth/sign-in/email
  BA->>DB: rate_limit check, user + account lookup, verify hash
  BA->>DB: insert session
  BA-->>B: Set-Cookie (session, HttpOnly, Secure)
  B->>DAL: GET /job-sheets (cookie)
  DAL->>BA: getSession (cookie cache or DB)
  DAL->>DB: memberships, garage, plan modules, role, branches (2 parallel rounds)
  alt must_change_password
    DAL-->>B: redirect /change-password
  else no usable garage / no role
    DAL-->>B: redirect /no-access
  else
    DAL-->>B: render page (or homeFor: first screen the role allows)
  end
```

### 9.2 Invite and set-password flow

```mermaid
sequenceDiagram
  autonumber
  actor A as Garage Admin
  actor S as New staff member
  participant APP as Server action (staff)
  participant DB as Postgres
  A->>APP: Give Login Access (Staff · Settings)
  APP->>DB: create user (no password), verification token (hashed, 72 h), link staff.user_id
  APP-->>A: One-time link shown once
  A-->>S: Shares the link by hand, e.g. on WhatsApp (no email provider)
  S->>APP: Open /set-password?token=…
  APP->>DB: rate limit (10/15 min per IP, 5 per user), verify token, set password, delete token
  APP-->>S: Signed in, lands on home branch
```

### 9.3 Support mode (CarVolf into a garage)

```mermaid
sequenceDiagram
  autonumber
  actor SA as Super Admin
  participant C as Console action
  participant DAL as session.ts
  participant DB as Postgres
  SA->>C: Open Garage (support)
  C->>DAL: assertPlatform({ superAdmin: true })
  C->>DB: activity_log "support started" (actor labelled CarVolf Super Admin)
  C-->>SA: Set cv_support cookie, redirect to garage home
  SA->>DAL: Any garage request
  DAL->>DB: Re-check live platform_admin (role super_admin, active)
  DAL-->>SA: Context = that garage, its Garage Admin role, staff "CarVolf Support", banner with Exit
```

## 10. Authorization architecture

| Rule | Existing design |
| --- | --- |
| Model | Rights per module: view, create, edit, delete, export, settings (`src/config/modules.ts`). Roles are per garage (8 templates copied at onboarding, editable), with per-person overrides |
| Effective access | Garage modules (plan ∩ overrides ∩ workflow switches) ∩ role rights (with overrides) — computed once per request in `loadContext` (`React.cache`) |
| Pure rules | `src/lib/access.ts`: `can()`, `enabledModules()`, landing page; unit-tested; also used by the UI to hide controls |
| Enforcement points | Pages `requireModule(module, right)`; actions `assertCan(module, right)`; route handlers the same; console `requirePlatform(area)` / `assertPlatform(area, { superAdmin })` |
| Tenant isolation | Every query filters by the active `garage_id` (`inGarage`, `liveInGarage`); branch-scoped lists by branch. `tests/guardrails/tenant-scope.test.ts` scans query code for unscoped tables |
| Rule | Never check a role key inline for feature access |
| Platform | `platform_admin` with role `super_admin` (all areas) or `admin` (listed areas) |
| Database-level | **No row-level security**; the database role used by the app can read every tenant. Isolation is enforced in application code (risk TR-02, proposal IMP-05) |

Full permission catalogue: document 03.

## 11. Middleware

| Layer | Behaviour |
| --- | --- |
| `src/proxy.ts` | Runs before matched routes. If there's no Better Auth session cookie, redirect to `/login` keeping `next`. **Not a security check**: it never validates the session or permissions. Excludes login, password pages, `no-access`, `/v/`, `design-system`, `/api/auth`, `/api/health`, `_next`, brand assets |
| Security headers | From `next.config.ts` `headers()`, applied to every path including those the proxy skips |
| Instrumentation | `onRequestError` for every server error |
| DAL | The real gate, inside each page, action and handler |

## 12. Service layer

| Principle | Existing design |
| --- | --- |
| Transaction boundary | The action opens `db.transaction`; services receive `tx` and never open their own |
| Row locking | Services `SELECT … FOR UPDATE` the rows they change, in a fixed order (job → work order → delivery → gate pass → stock level) to avoid deadlocks |
| Numbering | `allocateNumber` (`src/server/db/sequence.ts`) inside the transaction: gap-free; a rollback releases the number |
| Stock | Only `src/server/inventory/stock.ts` (adjust, receive, reserve, release, issue); every change writes `stock_movement` and updates `stock_level` together |
| Audit | `logActivity` in the same transaction for every change; `logPlatformActivity` (same `activity_log` table) for console actions |
| Notifications | `notify(tx, …)` writes the feed rows in the same transaction (one multi-row insert) |
| Money and quantity | Integers in paise (`src/lib/money.ts`); quantities as exact decimals in milli-units (`src/lib/quantity.ts`); never floating point |
| Errors | Each domain has its error class (`JobError`, `EstimateError`, `InvoiceError`, `PaymentError`, `StockError`, `PurchaseOrderError`, …) with user-facing messages; actions convert them to `ActionResult` |

## 13. Repository layer

**Existing:** there is no separate repository layer, by design. Feature `queries.ts` files hold read models and services use Drizzle directly inside transactions. Drizzle is already a thin, typed SQL layer, and tenant scoping is applied through shared helpers (`scope.ts`) plus a guardrail test.

**Assessment:** adding a generic repository abstraction would duplicate Drizzle and hide the SQL that the performance work depends on. **Not recommended.** If row-level security is adopted (IMP-05), a small `withGarage(tx, garageId)` helper that sets the tenant for the transaction is the only data-access wrapper needed.

## 14. Database integration

| Aspect | Existing design |
| --- | --- |
| Engine | PostgreSQL 18 on Neon, project `db-carvolf` (`quiet-cherry-82250960`) in **Singapore** (`aws-ap-southeast-1`), branch `main`; PGlite (Postgres in WebAssembly) locally |
| Driver and pool | `pg` Pool per server instance: `max = DB_POOL_MAX` (default 10; 5 recommended on Vercel), idle 10 s, connect timeout 10 s; reused across hot reloads in development |
| Connection path | Neon **pooled** endpoint (PgBouncer, transaction mode) for the app; **direct** endpoint for migrations, backups and drills. No session-level state is used, so transaction pooling is safe |
| ORM | Drizzle with `casing: "snake_case"`; schema in 9 files (tenancy, auth, platform, crm, service, finance, inventory, system, enums) |
| IDs | UUIDv7 (RFC 9562, time-ordered) generated in the app (`src/server/db/id.ts`), so primary-key indexes stay append-mostly |
| Migrations | `npm run db:generate` writes SQL to `drizzle/` (12 files plus snapshots, committed); applied with `drizzle-kit migrate` **before** deploy, never at runtime; expand-then-contract rule |
| Indexes | Composite indexes led by `garage_id`; partial indexes for open invoices, current estimates, live vehicles (`0006_performance_indexes`) |
| Soft delete | `deleted_at` on records with history (customers, vehicles, parts, suppliers, staff) |
| Backups | Neon point-in-time restore (≥ 7 days); daily encrypted `pg_dump` script (`scripts/db-backup.sh`) and restore drill (`scripts/db-restore-drill.*`, `db-verify.ts`). Scheduling the daily job: [Confirm] |
| Data model reference | `docs/architecture/data-model.md` |

## 15. File storage

| Aspect | Existing design |
| --- | --- |
| Service | Vercel Blob (`@vercel/blob`), one module `src/server/storage.ts` |
| What is stored | Public images only: brand logos (console), garage icon and cover |
| Access | Public URLs (`*.public.blob.vercel-storage.com`, allowed in CSP `img-src`); the URL is stored on the row |
| Paths | Built from a fixed folder and a random name; nothing from the uploaded file name reaches the path |
| Limits | Server-action body 4 MB. Every uploaded image is stored at most 256 KB, re-encoded in its own format when larger (`@bms-carvolf/utils/image-fit-server`); one that can't be decoded or fitted is refused. The browser shrinks large photos before sending. SVG (brand logos only) is never re-encoded and is refused over 256 KB. PDFs and other files are stored as sent |
| Local | Without `BLOB_READ_WRITE_TOKEN`, files are written under `public/uploads`; production without a token refuses uploads |
| Metadata table | `attachment` exists for future files (metadata only) |
| Not built | Job card photos, inspection photos, vehicle documents (RC, insurance), PO bills, part images |

**Proposed (IMP-07):** private documents and photos need private storage with signed, expiring URLs (Vercel Blob private access or S3-compatible storage in `ap-south-1`), virus scanning on upload, and retention rules under the DPDP Act. Public Blob URLs must not be used for customer documents.

## 16. Notification architecture

```mermaid
flowchart LR
  A[Domain service<br/>check-in, estimate sent, QC, invoice, payment, stock] -->|notify tx| R[Recipient rules<br/>module enabled · role can view · branch · not the actor · Push on]
  R -->|multi-row insert, same transaction| N[(notification)]
  B[Bell client] -->|poll 60 s while visible| API[/api/notifications · /feed/]
  API --> N
  B -->|open item| MR[mark read]
  AL[Alerts tab] -->|computed live per request| Q[(low stock, overdue > 30 d,<br/>awaiting parts, plan limits)]
```

| Aspect | Existing design |
| --- | --- |
| Channel | In-app only; written synchronously inside the business transaction |
| Delivery to the client | Polling every 60 s (no WebSockets or server-sent events) |
| Settings | Per garage, per event: email, WhatsApp, SMS, push switches and quiet hours. **Only Push is acted on**; the others are stored but nothing sends |
| SMS | `src/server/notify/sms.ts` logs in development and sends nothing ("No SMS provider is configured") |
| Email | No provider; invite and reset links are shared by hand |

**Proposed (IMP-03, IMP-04):** an outbox table written in the same transaction, drained by a background worker that sends email (transactional provider), WhatsApp (Business API via a BSP) and SMS (DLT-registered templates, required in India), honouring quiet hours and consent, with retries and a `message_log`. Keep the in-app write synchronous.

## 17. Background jobs

**Existing: none.** No cron jobs, queues or scheduled functions are configured (`vercel.json` has only `ignoreCommand`). Everything happens inside a request:

| Work that would normally be a job | How it is handled today |
| --- | --- |
| Notifications | Synchronous insert in the transaction |
| Business alerts (low stock, overdue) | Computed live when the bell opens |
| Overdue invoices | Derived at query time (`due_date < today`), never stored |
| Estimate expiry | Derived at query time |
| Stock replenishment after a PO receipt | Same transaction (waiting job cards reserved oldest first) |
| Backups | Script exists; scheduling is a CI/ops task [Confirm] |

**Proposed (IMP-04):** Vercel Cron (or GitHub Actions cron for backups) calling authenticated route handlers for: outbox delivery, service and document reminders, daily summary, payment-due reminders, cleanup of expired verification tokens and rate-limit rows, and the daily backup. Use a database-backed job table with `FOR UPDATE SKIP LOCKED` before adding a managed queue; move to a managed queue (for example Upstash QStash or Inngest) only if volume or retries require it.

## 18. Third-party integrations

| Integration | Status | Notes |
| --- | --- | --- |
| Vercel (hosting, functions, Blob) | Existing | Production only |
| Neon (Postgres) | Existing | Singapore since 8 Dec 2026; Neon has no India region (TR-12) |
| Better Auth | Existing (library, self-hosted) | No external auth service |
| Sentry | Existing, optional | On only with a DSN in production; PII scrubbed (`scrub.ts`) |
| Google Fonts | None at runtime | Fonts self-hosted through `next/font` |
| UPI | Existing, no API | A `upi://pay` QR is generated locally (`qrcode`); no payment confirmation |
| Email provider | Not integrated | Proposed |
| WhatsApp Business / SMS (DLT) | Not integrated | Proposed (PRD PR-151) |
| Payment gateway | Not integrated | Proposed for plan payments (PR-180) and customer payments (PR-081) |
| GST e-invoice (IRP), GSTR-1 | Not integrated | Proposed (PR-082, BR-109) |
| Vehicle registration lookup (Vahan) | Not integrated | Future |

## 19. Error handling

```mermaid
flowchart TD
  X[Error thrown] --> K{Where}
  K -->|Zod parse in action| F[ActionResult fieldErrors<br/>'Check the highlighted fields.']
  K -->|Domain rule, e.g. InvoiceError| M[ActionResult message<br/>shown inline]
  K -->|ForbiddenError| FB[ActionResult message / redirect /no-access]
  K -->|Unexpected in action, page or handler| B[error.tsx boundary<br/>'This page couldn't load' + reference digest]
  B --> I[instrumentation onRequestError]
  I -->|SENTRY_DSN + production| S[Sentry, PII scrubbed, tagged with garage id]
  I -->|otherwise| L[Structured JSON log]
  K -->|Invalid environment| E[parseEnv throws, names variables never values]
```

| Rule | Existing design |
| --- | --- |
| Expected errors | Never thrown to the client: returned as `ActionResult` with product wording |
| Unexpected errors | Error boundaries per area (`app/error.tsx`, `(garage)/error.tsx`, `admin/error.tsx`); the sidebar stays usable; the reference shown is the server digest that matches the log and Sentry event |
| Transactions | Any throw rolls back the whole business change, including the number allocation, stock movement, audit and notifications |
| Not found | `notFound()` and a branded 404 page |
| Environment | `src/env.ts` validates on import; production refuses development-only variables and non-HTTPS auth URLs |
| In progress | Branch `Sufiyan/lazy-env-build` (commit `9478a7d`) validates the environment on first use instead of on import, so `next build` doesn't need runtime secrets; `/api/health` returns 503 when variables are missing. **Not merged** |

## 20. Logging

| Log | Where | Content |
| --- | --- | --- |
| Application log | `src/server/observability/logger.ts` → stdout (Vercel logs) | One JSON object per line; never secrets, tokens, passwords, OTPs, emails or phone numbers |
| Error events | Sentry (optional) | Server, edge and browser; `scrub.ts` removes PII from messages and URLs |
| Activity log (business audit) | `activity_log` table | Actor, IP, user agent, action, entity, summary, before/after JSON; written in the same transaction as the change; guardrail test `audit-coverage` checks writes are audited |
| Platform audit | `activity_log` via `logPlatformActivity` (`src/server/platform-audit.ts`), with the garage id when an action concerns a garage and null otherwise | Console actions and support mode |
| Export audit | `activity_log` with action `export` | Every CSV export |

**Gap:** no log drain or retention beyond Vercel's default [Confirm plan]; `activity_log` has no viewer yet (PR-145) and no branch column (document 03, PERM-032).

## 21. Security architecture (cross-cutting)

| Control | Existing design |
| --- | --- |
| Transport | HTTPS; HSTS (1 year) in production |
| CSP | `default-src 'self'`; scripts from self with `'unsafe-inline'` (required by streamed RSC payloads without nonces, chosen to keep partial prerendering); no remote scripts; images from self, data, blob, Vercel Blob and, on the console, the garage app (email previews); `frame-ancestors 'none'`; `form-action 'self'` |
| Other headers | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (camera self only for gate scanning), `Cross-Origin-Opener-Policy: same-origin`, no `X-Powered-By` |
| Forms | `method="post"` so values never reach URLs; server actions are same-origin |
| Secrets | Only in Vercel environment variables; validated by `env.ts`; never logged |
| Rate limits | Database-backed (`rate_limit`): auth endpoints, set-password, public vehicle page, gate OTP, CSV exports, invite issuing |
| Sensitive data | Gate pass stores ID type and last 4 characters only; OTPs hashed; tokens hashed; bank account numbers masked in the UI and never exported |
| CSV injection | Cells starting with `= + - @` are escaped |

## 22. Caching

| Layer | Existing design |
| --- | --- |
| Static shell | Prerendered by partial prerendering; dynamic parts stream |
| Per-request | `getContext` wrapped in `React.cache`: one session/context load per request however many components ask |
| Session | Better Auth signed cookie cache (5 minutes) avoids a session query on most requests |
| Data cache | `"use cache"` only for platform branding and brand assets (`cacheLife("days")`, invalidated with `updateTag`). Tenant data is **not** cached: it changes constantly and must be exact (money, stock) |
| Client | No client data cache; Next's router cache with partial prefetching |
| CDN | Vercel edge for static assets and fonts |
| Not used | Redis, HTTP caching of API responses |

**Proposed:** cache shared master data (vehicle, service, location and parts masters) with `"use cache"` and tags (listed as a follow-up in the UI audit). Do not cache tenant lists.

## 23. Performance

| Measure | Existing |
| --- | --- |
| Region co-location | App and database in the same region (a few milliseconds per query): both in Singapore, functions pinned to `sin1` in `apps/garage/vercel.json` |
| Request context | Session and garage context in two parallel query rounds |
| Lists | Server pagination (25 per page), indexes led by `garage_id`; correlated subqueries instead of garage-wide `GROUP BY`; joins only when a search needs them |
| Measured | Synthetic set of 3.25 million rows (large garage: 60,000 jobs, 70,000 invoices); top reads reduced to tens of milliseconds on PGlite (expect 2–4× faster on Neon) |
| Known slow spots | `%term%` search (20–80 ms, no trigram index), exact `count(*)` totals (20–60 ms), Completed Jobs sort (136 ms), Delivery All tab (94 ms) |
| Front end | Server rendering, streaming, partial prefetch, no route loading skeletons, small client bundles (no client data library) |
| Budget | PRD: p95 server response under 1.5 s (runbook alert threshold) |

**Proposed:** `pg_trgm` GIN indexes for search fields; stored `completed_at` / `ready_at` for the two slow sorts; capped counts ("1,000+") on very large lists.

## 24. Scalability

| Dimension | Existing approach | Headroom and limit |
| --- | --- | --- |
| Web tier | Stateless serverless functions (Fluid compute reuses instances) | Scales horizontally with Vercel |
| Database connections | Small pool per instance into Neon's PgBouncer (up to 10,000 client connections) | Comfortable at hundreds of garages |
| Database compute | Neon autoscaling (0.25–2 CU suggested), scale-to-zero off in production | Vertical; read replicas available if needed |
| Tenancy | Shared schema with `garage_id` on every table and index | Thousands of garages on one database; a very large tenant can later move to its own Neon project with the same code |
| Hot rows | `document_sequence` row lock per garage per series; stock level row per part per branch | Serialises only within one garage; fine at workshop volumes |
| Growth tables | `notification`, `job_event`, `activity_log`, `stock_movement` | Need retention or partitioning by time beyond a few million rows per year (proposed) |

## 25. Monitoring

| Signal | Existing | Alert (runbook) |
| --- | --- | --- |
| Health | `GET /api/health` (liveness + database round trip; no details) | External checker every minute, 2 failures [Confirm checker is set up] |
| Errors | Sentry when DSNs are set | New production issue; error rate > 1% |
| Latency and 5xx | Vercel Observability | p95 > 1.5 s for 10 min; 5xx > 1% |
| Database | Neon monitoring; `pg_stat_statements` recommended | CPU > 80% for 15 min; connections > 80% |
| Backups | CI job status | Job fails or is skipped |
| Business | Dashboard and console usage pages | — |

## 26. Development environment

| Item | Existing |
| --- | --- |
| Database | `npm run db:local` starts PGlite on port 6006 (data in `.data/pglite`); tests use an isolated PGlite on 5434; performance runs on 5435 |
| Setup | `npm run db:migrate`, `npm run db:seed` (master data, plans, demo garage, one login per role), optional `npm run db:demo` |
| Server | `npm run dev` (Turbopack) on port 6002 |
| Configuration | `.env.local` (not committed): local `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, seed variables, `DEV_LOGIN_AUTOFILL` |
| Files | Uploads to `public/uploads` without a Blob token |
| Quality gates | `npm run typecheck`, `lint`, `test` (Vitest: unit, integration with `TEST_DATABASE_URL`, guardrails), `test:e2e` (Playwright with axe), `check:design` |
| Guardrails | Tests that fail the build on unscoped tenant queries, unaudited writes, pill shapes and thick strokes, and wrong tab-bar layout |

## 27. Staging environment

**Existing: there is no staging environment.** Preview deployments are deliberately skipped (`scripts/vercel-ignore-build.sh` builds only production) because the Neon–Vercel integration gives Preview the production `DATABASE_URL`, so a preview would read and write live garage data. Changes are verified locally and in CI, then go straight to production.

**Proposed (IMP-01):**

| Component | Proposal |
| --- | --- |
| Database | A Neon branch `staging` (copy of production schema, synthetic or anonymised data), its own role and password |
| App | Vercel Preview (or a `staging` branch deployment) with its own `DATABASE_URL`, `BETTER_AUTH_URL` (`staging.garage.carvolf.com`), `BETTER_AUTH_SECRET`, no Blob token or a separate store, deployment protection on |
| Flow | Merge → staging deploy → migrations on the staging branch → smoke test → promote to production |
| Data | Never real customer data in staging unless anonymised (DPDP) |

## 28. Production environment

| Item | Existing |
| --- | --- |
| URL | `https://garage.carvolf.com` |
| App | Vercel project `carvolf-crm` (team `carvolf`), built from `main` of GitHub `CarVolf/CVBMS-Garage`; Node runtime, Fluid compute; function region set in project settings (`vercel.json` does not pin it) [Confirm] |
| Database | Neon project `db-carvolf` (`quiet-cherry-82250960`) in **Singapore**, Postgres 18, branch `main` (since 15 Dec 2026; earlier data discarded on purpose); pooled endpoint for the app, unpooled endpoint for migrations (needs `NODE_OPTIONS=--network-family-autoselection-attempt-timeout=3000` from India); Free plan: 6 hours of PITR, scale to zero on, compute capped at 0.25 CU |
| Files | Vercel Blob store linked to the project |
| Errors | Sentry when DSNs are set [Confirm configured] |
| Variables | `DATABASE_URL`, `DB_POOL_MAX`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `BLOB_READ_WRITE_TOKEN`, optional Sentry; development variables refused by `env.ts` |
| Data residency | **Not in India today**: the production database is in Singapore since 8 Dec 2026. Neon has no India region, so data in India needs a provider with Mumbai (`ap-south-1`) (TR-12, IMP-16) |

The runbook's opening line ("Nothing here has been provisioned yet") predates the production launch and should be updated (IMP-12).

## 29. Deployment architecture

```mermaid
flowchart LR
  DEV[Developer branch] -->|PR| GH[GitHub<br/>CarVolf/CarVolf]
  GH -->|ci.yml on PR and main| CI[CI: typegen · typecheck · lint ·<br/>migrate test DB · test · build]
  GH -->|merge to main| MAIN[main]
  MAIN -->|push main to origin remote| CRM[GitHub<br/>CarVolf/CVBMS-Garage]
  CRM -->|Vercel Git integration| VB[Vercel build<br/>ignoreCommand: production only]
  OPS[Operator] -->|drizzle-kit migrate<br/>direct endpoint, before promote| NEON[(Neon main)]
  VB --> PROD[Production deployment<br/>garage.carvolf.com]
  PROD --> NEON
  PROD -->|/api/health, Sentry| MON[Monitoring]
```

| Step | Existing practice |
| --- | --- |
| 1 | Work on a branch; CI (`ci.yml`) runs on pull requests and `main`: `npm ci`, `next typegen`, typecheck, lint, migrate a Postgres 17 service, tests, build |
| 2 | Merge to `main` |
| 3 | If `drizzle/` changed, apply migrations to Neon production (direct endpoint) **first**; migrations must be backward-compatible (expand, then contract) |
| 4 | Push `main` to the `origin` remote (`git push origin HEAD:refs/heads/main`); Vercel builds production only |
| 5 | Check `/api/health` and Sentry for 15 minutes |
| Rollback | Vercel Instant Rollback (app); roll-forward migration or Neon PITR into a branch (data) |

**Note:** CI is configured in this repository; whether it runs on the `CVBMS-Garage` repository that Vercel builds from is [Confirm]. Migrations are a manual step today (IMP-02 automates them).

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant V as Vercel edge
  participant F as Function (Next.js)
  participant DAL as DAL (session.ts)
  participant S as Service
  participant DB as Neon (pooled)
  Note over B,DB: Request lifecycle: server action "Issue Invoice"
  B->>V: POST (server action id, form data, cookie)
  V->>F: route to function (project region)
  F->>DAL: assertCan("invoices", "edit")
  DAL->>DB: session (cookie cache) + context (2 parallel rounds)
  F->>F: Zod parse input
  F->>DB: BEGIN
  F->>S: issueDraftInvoice(tx, ctx, id)
  S->>DB: SELECT invoice FOR UPDATE
  S->>DB: allocateNumber (document_sequence row lock)
  S->>DB: UPDATE invoice, stock movements (counter sale), activity_log, notification
  F->>DB: COMMIT
  F-->>B: ActionResult { ok, data: { number } } + RSC refresh
```

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant PX as proxy.ts
  participant L as (garage) layout
  participant P as Page (RSC)
  participant Q as queries.ts
  participant DB as Postgres
  Note over B,DB: Request lifecycle: page render /invoices
  B->>PX: GET /invoices (cookie)
  PX->>L: cookie present, continue
  L-->>B: static shell streamed (prerendered)
  L->>L: Suspense: getContext() (React.cache)
  P->>P: requireModule("invoices")
  P->>Q: listInvoices(ctx.garage.id, ctx.branch.id, params)
  Q->>DB: scoped, indexed, paginated SELECT + count + stats
  P-->>B: streamed table, stat cards, filters
```

## 30. Architecture decisions

| ID | Decision | Alternatives considered | Reason |
| --- | --- | --- | --- |
| AD-01 | One Next.js full-stack app (modular monolith), feature folders | Separate API service + SPA; microservices | One team, one deploy, transactions across modules (invoice + stock + audit) stay in one database transaction |
| AD-02 | PostgreSQL + Drizzle | Document store; Prisma | Relational, transactional data (GST invoices, stock ledger, gap-free numbers); Drizzle is close to SQL and typed |
| AD-03 | Better Auth for identity only; authorisation in our DAL | Clerk/Auth0; Supabase Auth; NextAuth | Sessions and users stay in our database (data residency, no per-user fee); garage roles, plans and branches are domain rules no auth provider models |
| AD-04 | **Not Supabase** | Supabase (Postgres + Auth + Storage + RLS) | Its auth would duplicate Better Auth; its RLS model needs every query to run as an authenticated database user, which conflicts with transaction pooling from serverless functions and the existing DAL. Supabase could serve only as a Postgres host, which Neon already does with branching and PITR. Revisit only if realtime or managed storage become central |
| AD-05 | Shared schema multi-tenancy with `garage_id` everywhere | Schema per tenant; database per tenant | Simple migrations, cheap tenants, cross-tenant console queries; isolation enforced by DAL + guardrail test (risk TR-02) |
| AD-06 | No Redis, no queue; rate limits in Postgres | Upstash Redis; managed queue | Fewer moving parts at pilot scale; one backup covers everything |
| AD-07 | Vercel + Neon, in Singapore since 8 Dec 2026 (Neon has no India region) | AWS ECS/RDS; Railway | Managed, serverless, Neon branching and PITR |
| AD-08 | Cache Components + PPR; CSP without nonces | Nonce CSP (forces dynamic rendering) | Fast static shells; the CSP still blocks every remote script |
| AD-09 | Migrations outside the build, before deploy, expand/contract | Migrate on boot | Avoids cold starts racing to migrate and DDL rights on the runtime role |
| AD-10 | Money in paise, quantities in milli-units, gap-free numbers in a table | Floats; database sequences | Exact GST maths; GST requires consecutive invoice numbers; sequences leave gaps on rollback |
| AD-11 | Stock only through a ledger service | Direct updates | Ledger and levels never disagree; full traceability |
| AD-12 | Production-only deploys (no previews) | Previews on the live database | Previews would write real garage data; staging proposed instead (IMP-01) |
| AD-13 | Server actions instead of a public API | REST for the UI | Typed calls, same-origin, no API surface to secure; a public API is added only for integrations |
| AD-14 | Ghost-UI components copied into the repo | npm component library | Full control of styling and accessibility; no upstream breaking changes |

## 31. Architecture trade-offs

| Choice | Benefit | Cost |
| --- | --- | --- |
| Monolith | Simple deploys, cross-module transactions | Whole app redeploys for any change; module boundaries rely on discipline and tests |
| App-level tenancy | Simple, fast, pool-friendly | One missed `garage_id` filter could leak data; no database backstop |
| Synchronous notifications | Consistent with the business change | Adds a write to every action; outbound messaging can't be done this way |
| No Redis | One data store | Rate limits and counters cost database writes |
| Polling bell | No socket infrastructure | Up to 60 s delay; requests from idle tabs (mitigated by visibility check) |
| No previews or staging | No risk to live data from previews | Changes meet real data first in production |
| `unsafe-inline` scripts | Partial prerendering works | Weaker XSS defence than nonces (still no remote scripts) |
| Public Blob URLs | Simple image delivery | Unsuitable for private documents |
| Print-to-PDF in the browser | No server PDF stack | Documents can't be attached to messages automatically |

## 32. Technical risks

| ID | Risk | Likelihood | Impact | Mitigation today | Proposal |
| --- | --- | --- | --- | --- | --- |
| TR-01 | No staging: a bad migration or release hits production first | Medium | High | CI, expand/contract, Instant Rollback, PITR | IMP-01, IMP-02 |
| TR-02 | Tenant data leak through an unscoped query | Low | Critical | DAL, `inGarage` helpers, tenant-scope guardrail test, cross-tenant integration tests | IMP-05 (RLS backstop) |
| TR-03 | Manual migration step forgotten or run out of order | Medium | High | Runbook | IMP-02 |
| TR-04 | No email provider: no self-service password reset; admins share links by hand | High | Medium | One-time links, 72 h expiry, rate limits | IMP-03 |
| TR-05 | Branch drift: production fixes on side branches (lazy env, `9478a7d`) not merged; two remotes (`origin`, `crm`) | Medium | Medium | — | IMP-12 |
| TR-06 | Backups not proven scheduled; restore drill run only on synthetic data | Medium | High | Neon PITR | IMP-09 |
| TR-07 | Growth of `notification`, `job_event`, `activity_log` without retention | Medium (over years) | Medium | Indexes | IMP-10 |
| TR-08 | Single region, single database | Low | High | Neon availability, PITR, off-site dump | Accept for pilot; document RTO 1 h / RPO 5 min |
| TR-09 | `%term%` searches slow down on large garages | Medium | Low | Pagination | IMP-08 |
| TR-10 | Messaging settings visible but inactive; customers expect WhatsApp | High | Medium | — | IMP-03, IMP-04 |
| TR-11 | Console admins without 2FA | Medium | High | Rate limits, strong passwords | IMP-06 |
| TR-12 | Production data held outside India (Neon Singapore) while customers may expect Indian residency | High (today) | High | None; no residency claim should be made | IMP-16 |

## 33. Recommended improvements

All **Proposed**. None replaces the stack; each extends it.

| ID | Improvement | Priority | Effort | Addresses |
| --- | --- | --- | --- | --- |
| IMP-01 | Staging: Neon `staging` branch + protected Vercel environment with its own secrets and domain | High | S–M | TR-01 |
| IMP-02 | Automate migrations: CI job runs `drizzle-kit migrate` on the direct endpoint, then promotes the Vercel deployment (Deployment Checks) | High | M | TR-01, TR-03 |
| IMP-03 | Transactional email provider (invites, password reset, email verification); then WhatsApp BSP and DLT SMS | High | M | TR-04, TR-10 |
| IMP-04 | Outbox table + Vercel Cron worker (`FOR UPDATE SKIP LOCKED`) for messages, reminders, daily summary, cleanups | High | M | TR-10 |
| IMP-05 | Row-level security as a backstop: policies on `garage_id` using `current_setting('app.garage_id')`, set per transaction with `set_config(…, true)` (compatible with PgBouncer transaction mode); app keeps its filters | Medium | L | TR-02 |
| IMP-06 | TOTP 2FA for console admins (Better Auth two-factor plugin) | High | S | TR-11 |
| IMP-07 | Private file storage with signed URLs for photos and documents; upload scanning; retention | Medium | M | Storage gaps |
| IMP-08 | `pg_trgm` indexes for search; stored `completed_at` / `ready_at`; capped counts | Medium | S | TR-09 |
| IMP-09 | Schedule the daily encrypted backup (GitHub Actions cron) and run a restore drill on a production branch; record results in the runbook | High | S | TR-06 |
| IMP-10 | Retention and archiving for notifications (e.g. 90 days), job events and activity log (time partitioning when large) | Low | M | TR-07 |
| IMP-11 | Log drain with retention (Vercel → provider), uptime checker on `/api/health`, `pg_stat_statements` review | Medium | S | Monitoring gaps |
| IMP-12 | Merge `Sufiyan/lazy-env-build`; settle one remote for CI and deploys; update the runbook's provisioning status | Medium | S | TR-05 |
| IMP-13 | Cache shared master data with `"use cache"` and tags | Low | S | Performance |
| IMP-14 | Server-side PDF generation for invoices and estimates (to attach to messages) | Medium | M | Messaging |
| IMP-15 | Activity log branch column and viewer | Medium | M | Audit (PR-145) |
| IMP-16 | Move production to India. US East to Singapore done 8 Dec 2026 (`docs/deployment/move-production-to-singapore.md`). Neon has no India region, so the last step needs a provider with Mumbai (`ap-south-1`), a copy during a write freeze, a `DATABASE_URL` switch and functions in `bom1` | High | M | TR-12 (PRD PR-217) |

### Open confirmations

| # | Item |
| --- | --- |
| T-1 | Whether and when to move app and database from Singapore to India |
| T-2 | Sentry DSNs set in production |
| T-3 | Uptime checker on `/api/health` configured |
| T-4 | Daily backup job scheduled and where dumps are stored |
| T-5 | Which GitHub repository runs CI for the code Vercel deploys (`CarVolf/CarVolf` or `CarVolf/CVBMS-Garage`) |
| T-6 | Node.js version on Vercel |
