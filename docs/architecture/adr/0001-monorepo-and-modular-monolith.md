# ADR 0001: One monorepo (BMS-CarVolf), two Next.js apps, shared packages, modular monolith

- Status: accepted. Phases 1–3 done; phases 4–6 proposed
- Date: 2026-12-01
- Supersedes: the two-repository layout (`CarVolf/CVBMS-Garage`, `CarVolf/CVBMS-VolfConsole`)
- Superseded in part: CarVolf-API (`apps/api-carvolf`) left the monorepo for its own repository (ADR 0002, completed 21 Dec 2026)

## Context (audit, 2026-12-01)

- **Two repos, copied code.** VolfConsole was split from the garage repo at `685385f`
  (2026-11-24). Since then both have been edited in parallel. Measured drift:
  - migrations: garage `drizzle/` 0000–0024, console 0000–0012;
  - schema files differing: `auth`, `enums`, `inventory`, `platform`, `service`, `tenancy`;
  - `session.ts` / `access.ts`: console still applies per-person permission overrides that the
    garage app dropped;
  - `src/config` (modules, roles, navigation, status) and 7 UI kit components differ;
  - console code itself: the garage repo still contains the full console (`src/app/admin`,
    `src/features/platform`), with 17 console commits since the split that the console repo
    does not all have (49 files differ under `features/platform`).
- **Production console builds from the garage repo**, not from `CVBMS-VolfConsole`
  (`APP_SURFACE=console`), until the support hand-over ships (`SUPPORT_HANDOVER_READY`).
- **Backend = Next.js server actions + route handlers + a data-access layer** (`src/server`).
  No separate API service exists; the only external API surface is `src/app/api` (auth, health,
  cron, mobile v1 if merged).
- **Auth:** one Better Auth instance shape in both apps, email + password, no MFA; apps told
  apart by `APP_SURFACE` and a post-sign-in refusal hook. Details and gaps:
  `docs/security/rbac-permission-matrix.md`.
- **Database:** one Neon Postgres for both apps, Drizzle, tenant scoping by `garageId` in the
  application (no RLS). `CarVolf.md` says Mumbai (`aws-ap-south-1`); a project note from
  2026-12-01 says the production Neon project is in `aws-us-east-1` while Vercel runs in `bom1`.
  **Unverified in this session; confirm in the Neon console** (it matters for latency and
  data-residency statements).
- **Latent bug found by the move:** the garage app imported `sharp` without declaring it (npm
  hoisting hid it). Fixed in phase 1.

## Decision

1. **One repository, `BMS-CarVolf`**, pnpm workspaces + Turborepo:
   `apps/garage` (`cvbms-garage`), `apps/volfconsole` (`cvbms-volfconsole`),
   `packages/*` scoped `@bms-carvolf/*`. Both repos' full history imported under their app
   folders. Old repos are archived (not deleted) only after production runs from the monorepo.
2. **Modular monolith, not microservices, and no separate API app yet.** The existing server
   layer becomes the backend: business modules move out of the apps into packages with
   `service` / `repository` / `policy` / `schema` layers, and both apps call the same
   functions. `apps/api` is created only when a non-Next client (mobile, partners) needs a
   versioned HTTP API; it will reuse the same packages. Extracting a standalone API now would
   rewrite every server action for no user-visible gain and add a network hop.
3. **Garage is canonical for shared code** (it owns schema and migrations and has the newer
   access rules). Console-only changes are reconciled into the shared packages, not lost.
4. **Two security domains**: separate auth instances, cookies, secrets and session policies;
   separate guard packages; MFA for console. Implemented only after the RBAC matrix is approved.

## Phases

| Phase | Scope | State |
|---|---|---|
| 1 | Monorepo with history, pnpm + Turborepo, root CI (per-app jobs + audit), change-aware Vercel ignore scripts, dependency parity with the npm lockfiles | **Done** (local only, not pushed) |
| 2 | `@bms-carvolf/database`: one schema + one `drizzle/` (garage's 0000–0024, moved with history); console drops its copies (schema, `drizzle/` 0000–0012, `scope.ts`, `id.ts`) and builds and tests on the full schema; each app's `drizzle.config.ts` re-exports the shared one so deploy scripts are unchanged; CI fails if schema and migrations disagree | **Done** (local only) |
| 3 | `@bms-carvolf/config`, `@bms-carvolf/authorization`, `@bms-carvolf/ui` (+ module icons, hooks, `cn`), `@bms-carvolf/design-tokens`, `@bms-carvolf/utils`; console copies removed; pure tests moved into the packages; CI runs package typecheck and tests | **Done** (local only) |
| 3b | Still per-app: DB connection, `types.ts`, `sequence.ts` (need shared `env` and `@/lib/numbering`); `src/server/auth` (rewritten in phase 5); `globals.css`; `config/status.ts` (imports an app component); layout, forms and data-table components (import feature code); validators (Zod schemas live with each feature) | Later, as each is touched |
| 4 | Console reconciliation: bring the garage repo's newer console code into `apps/volfconsole`, then remove `/admin` and `features/platform` from `apps/garage` (after the console Vercel project builds from `apps/volfconsole`) | Planned; changes what production serves |
| 5 | Security domain split per the approved RBAC matrix (G1–G11): separate auth, MFA, support grants, session revocation, audit of auth events, tenant-isolation and authorization tests | Waiting on matrix approval |
| 6 | Deployment cut-over to `BMS-CarVolf`: Vercel `cvbms-garage` / `cvbms-volfconsole` (console still built from `apps/garage` with `APP_SURFACE=console` until phase 4), backup, domain move, old projects kept as rollback. | Planned; needs you (dashboards) |
| later | Postgres RLS on `garageId` tables as defence in depth; `apps/api` when a client needs it | Evaluate after phase 5 |

## Phase 2 notes

- The console compiled and passed its tests against the newer schema with no code changes: its
  drift was in migrations and copied files, not in columns it uses.
- Production impact when deployed: none for the database (same migration files, same journal, so
  `drizzle.__drizzle_migrations` sees nothing new). VolfConsole still never migrates.
- Per-person permission overrides (`staff.permission_overrides`) still exist as a column; the
  console's copy of `access.ts` / `session.ts` still reads them. Phase 3 removes that drift.

## Phase 3 notes

- For every drifted shared file, the garage copy was the newer one (checked per file against both
  histories), so the packages hold the garage versions.
- Garage: compiled CSS is byte-identical before and after the move (Tailwind scans the UI package
  through `@bms-carvolf/ui/styles.css`).
- VolfConsole app (not yet what production serves) picks up the garage versions of 7 components
  and the module icons: popovers/comboboxes render inside dialogs, toast clicks and Escape no
  longer close sheets, text fields capitalise words (never emails, passwords, codes or IDs).
  Production volfconsole.carvolf.com already behaves this way: it still builds from the garage code.
- The console stops applying per-person permission overrides, as garage did in `cc34d3d`; its tests
  for them are removed. Overrides stay stored in `staff.permission_overrides`, unread.

## Consequences

- One PR can change schema, both apps and their tests together; drift stops at the source.
- pnpm is stricter than npm: undeclared imports fail (as with `sharp`). Good, but each app
  must declare what it uses.
- Until phase 6, production still deploys from the old repos. Changes made there must be
  re-imported or ported; **freeze feature work in the old repos** from the cut-over decision on.
- Rollback for phases 1–3: the old repositories and Vercel projects are untouched.
