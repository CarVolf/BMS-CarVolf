# Security baseline report

Date: 3 Dec 2026. Branch `staging` at `ed87e6a`, before any change from this audit.
Scope: the `BMS-CarVolf` monorepo, the Vercel projects `cvbms-garage` and `cvbms-volfconsole`
(team `carvolf`; since 4 Dec 2026 `garage-carvolf` and `volfconsole-carvolf` in team `jincarvolf`), and the Neon project `bms-carvolf` (`dry-lake-07532364`). Read-only access to
Vercel and Neon; nothing in production was changed.

## 1. Architecture as found

| Part | What is there |
|---|---|
| Repository | pnpm workspace + Turborepo. `apps/garage`, `apps/volfconsole`, `packages/{authorization,config,database,design-tokens,ui,utils}` |
| Framework | Next.js 16.4 (App Router, Cache Components, PPR), React 19.3, TypeScript, Server Actions for every mutation, 26 route handlers (CSV exports, file download/upload, auth, cron, health, notifications) |
| What production runs | **Both Vercel projects build `apps/garage`.** The console is the same code with `APP_SURFACE=console`. `apps/volfconsole` is not deployed yet |
| Authentication | Better Auth 1.7 (email + password, `twoFactor` plugin on the console only), Drizzle adapter. Password hashing: Better Auth's default **scrypt** |
| Authorization | Server-side DAL in `src/server/auth/session.ts` (`getContext`, `requireModule`, `assertCan`, `requirePlatform`, `assertPlatform`); pure rules in `packages/authorization` |
| Database | Neon Postgres 18, Singapore. Branch `main` = production, branch `staging`. Drizzle ORM, migrations in `packages/database/drizzle` (0000–0028), applied at production build by `scripts/vercel-migrate.sh` through `DATABASE_URL_UNPOOLED` |
| Files | Vercel Blob (public store) for logos, covers, inspection photos, approval documents, email attachments |
| Rate limiting | Postgres table `rate_limit`, shared by Better Auth and `src/server/rate-limit.ts` (works across serverless instances) |
| Monitoring | Sentry (optional, off unless a DSN is set), structured logger, `security_event` table |

## 2. Security controls already in place (from phases 1–5, `rbac-permission-matrix.md` §6)

- Separate session cookies, signing keys and lifetimes per app (G1); sessions tagged with the app that made them.
- Each app signs in only the people provisioned for it (G3); same refusal text either way (no enumeration).
- Sessions revoked in the same transaction when access is removed (G5); role changes take effect on the next request.
- `security_event` audit trail for sign-in, failure, refusal, throttling, sign-out, revocation, password and MFA events (G6).
- Mandatory TOTP two-step sign-in for every console account, with backup codes, lockout and "trust this device" (G11).
- Support mode as audited, 60-minute, single-garage grants (G2).
- Public token actions reviewed (G8): hashed single-use invite tokens, constant-time HMAC unsubscribe links.
- Sign-up disabled in production; unused Better Auth endpoints disabled (`disabledPaths`).
- Per-IP and per-account sign-in limits; limits on invites, exports, gate OTP, public pages.
- CSP (no remote scripts, `frame-ancestors 'none'`, `form-action 'self'`), X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy, COOP, HSTS on production HTTPS.
- Upload checks: type allowlist, magic-byte check, size limit, random server-made names, no SVG except Super-Admin brand logos (script-free check).
- CSV formula escaping on every export.
- Environment validation refuses http auth URLs, example secrets, dev flags and a missing `APP_SURFACE` in production.
- Static guardrails in tests: tenant-scope scan of every query and audit-coverage scan of every mutation.

## 3. Baseline test run

Throwaway PGlite database, all migrations applied, `APP_SURFACE` unset (both apps' paths):
**garage 629 passed, 1 skipped (96 of 97 files)**. Dependency audit (`pnpm audit --prod`): 1 moderate advisory.

## 4. Weaknesses identified for this audit

Full detail, exploit paths and status are in `security-audit-report.md`. In short:

| Area | Weakness | Severity |
|---|---|---|
| RBAC | A non-admin with the staff settings right could give roles, and get set-password links for colleagues, beyond their own rights; a role change wasn't bounded at all | Medium |
| Redirects | `?next=` after sign-in accepted `/%09/evil.com` (open redirect) | Medium |
| Console RBAC | Admins (not Super Admins) could edit locked garage details (GSTIN, PAN, legal name), against the approved matrix | Medium |
| Console RBAC | Admins receive a working set-password link for a garage owner who hasn't set a password | Medium |
| Branch scope | Branch assignments limit reads, not writes | Medium |
| Database | The running app connects as the database owner (`neondb_owner`): full DDL, can rewrite the audit trail | Medium |
| Infrastructure | Neon `main` not marked protected; Vercel marketplace DB credentials and Blob token stored readable, not "sensitive" | Low–Medium |
| Small | Deactivation via the edit form skipped sign-out; CSV escape missed leading spaces; HSTS without `includeSubDomains`; malformed ids give 500s | Low |

## 5. Files expected to change

`apps/garage/src/features/staff/{rules,actions}.ts`, staff pages, both `auth-form.tsx`,
`packages/authorization` (new `safe-redirect`), `features/platform/garages/actions.ts` and the garage
overview page, `features/inventory/purchase-orders/actions.ts`, `lib/csv.ts`, `next.config.ts`,
`env.ts`, `server/db/index.ts`, new `infrastructure/sql/runtime-role.sql`, tests and these docs.
Console copies (`apps/volfconsole`) follow in the same change.

## 6. Plan

1. Fix the verified code issues that don't need a product decision, each with a regression test that
   fails without the fix (mutation-checked).
2. Prepare, don't run, every production change (database role, Neon protection, Vercel variable
   sensitivity) with exact steps.
3. Record decisions that are the owner's to make (branch scope on writes with G7, owner invite links
   with G9, rating link expiry).
4. Re-run typecheck, lint, design rules, both apps' suites and a production build.
