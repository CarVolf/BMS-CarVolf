# Tenant isolation report

Tenant key: `garageId`. Two authorization contexts, kept apart: garage (staff of one garage) and
platform (CarVolf console staff). Reviewed 3 Dec 2026.

## How isolation works

1. **Identity → membership, server-side.** `getContext` (`src/server/auth/session.ts`) resolves the
   signed-in user's active `staff` memberships. The `cv_garage` cookie only picks *which* membership is
   active and is re-checked against them. Role, permissions, branches and plan modules are re-read on
   every request. Nothing about garage, role or user is taken from the request body.
2. **Every query filters by the context's garage** (`inGarage` / `liveInGarage`,
   `packages/database/src/scope.ts`). A static guardrail (`tests/guardrails/tenant-scope.test.ts`)
   scans every query on an operational table and fails CI if one lacks the filter.
3. **Referenced ids are checked** against the garage before insert (customer, vehicle, part, service,
   supplier, branch, role, staff, bay…). Child rows are reached only through a parent checked against
   the garage.
4. **App separation.** Each app accepts only sessions it made (`session.app`), signs in only people
   provisioned for it, and never loads the other context: the garage app never reads console roles,
   the console never loads garage memberships (except a support grant).
5. **Support mode** is the bridge for working inside a garage: a Super Admin, a reason, one garage,
   60 minutes, revocable, audited (G2).
6. **The customer directory** (since 21 Dec 2026, off unless `CONSOLE_DIRECTORY_ENABLED=true`) is the
   one read-only view across garages: Super Admins only, opened directly since 22 Dec 2026, every
   list and profile view logged, and each profile view also written to that garage's activity log.
   Its queries are cross-tenant by design (`tenant-scope-file` in
   `packages/core/src/features/platform/directory/queries.ts`) and each one re-checks for a Super Admin.

## Verified

| Check | Evidence |
|---|---|
| Garage B's context handed garage A's ids: not found, nothing changes (services and actions) | `security-cross-tenant.test.ts` |
| Garage session refused by the console and vice versa; old untagged sessions refused | `security-app-boundary.test.ts` |
| Console Admin (not Super Admin) gets no garage, even with a valid grant cookie; expired, ended or someone else's grant opens nothing | `platform-garages.test.ts` |
| Role escalation inside a garage | `security-role-escalation.test.ts` |
| Code review of 52 action files and 26 route handlers | `security-audit-report.md`: no cross-tenant IDOR found |

## Branch-level isolation (inside one garage)

- Reads: staff assigned to specific branches see only those branches' job cards, deliveries, QC and
  purchase orders. Garage Admins and staff with no assignments see every branch (G7, undecided).
- Writes: enforced (F-05, 3 Dec). Purchase orders check the branch, and `lockJob`, `lockWorkOrder`
  and `lockInvoice` filter by the person's branches, so every change that loads a job, job card or
  invoice through them (37 call sites) is limited the same way as reads. Payments belong to a customer,
  not a branch, and are garage-scoped. Test: `security-branch-scope.test.ts`.

## Database layer

No Row Level Security: isolation is enforced in the application and verified by the guardrail and
tests above. Why RLS isn't switched on yet, and what it would take: `database-security.md`.
