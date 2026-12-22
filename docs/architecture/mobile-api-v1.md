# Mobile API v1 (design)

Status: proposal, 3 Dec 2026. The spike (section 13, step 1) is built; see section 15.

The Kotlin Multiplatform app (repository `CarVolf/CarVolf-Garage`: Android first, iOS later) needs an HTTP API. The garage app has none today: screens run on server actions, which only a browser with a session cookie can call. This document defines `/api/v1` in `apps/garage`, scoped to the three areas in app v1: the job workflow, attendance, and customers, vehicles and estimates.

Out of scope for v1: invoices, payments, inventory, reports, staff and roles, branches, settings, subscription, and the console. Those stay on the web.

## 1. Approach

**The API is a thin HTTP layer over the existing server actions and queries.** It is not a second implementation.

Each action already does the full job: `assertCan(module, right)`, zod validation, the business transaction, `allocateNumber`, `logActivity` and stock calls. It returns `ActionResult`, which is a plain object. None of the actions in scope call `redirect()` or `revalidatePath()`. A route handler can therefore:

1. parse the JSON body,
2. call the action (for example `startWork(id)`) or the query (for example `getJobSheet(...)`),
3. map the `ActionResult` to an HTTP response.

Permission rules, garage scoping, numbering and the audit trail stay in one place. A mechanic can do nothing in the app that they couldn't do on the web.

Rejected alternatives:

| Option | Why not |
|---|---|
| Rewrite the logic in the API handlers | Two copies of every rule. They would drift, and the RBAC matrix would stop being true. |
| A separate API service (Express, Hono) | A second deployment, a second auth stack, and a second copy of the session and RBAC code. There's no gain at this size. |
| Have the app call Better Auth plus server actions directly | Server action IDs change on every build and aren't a public contract. |

## 2. Authentication

**Bearer tokens from Better Auth's `bearer` plugin.** The plugin ships with the installed `better-auth` 1.7.x.

- Add `bearer()` to the plugins in `src/server/auth/auth.ts`, before `nextCookies()`. Port it to `apps/volfconsole` in the same commit, because `src/server/auth` is a copied folder (ADR 0001). The console never serves `/api/v1`, so the plugin does nothing there.
- The token is the Better Auth session token. Sessions keep using the same `session` table and the `app` field, so the existing revocation (`revoke.ts`, G5), session-expiry policy and `security_event` audit (G6) apply to phones without changes.
- `admitOrRefuse` already runs after every password sign-in, so only active garage staff can get a token (G3).
- The app stores the token encrypted with Android Keystore and sends it in `Authorization: Bearer <token>`.

**`/api/v1` accepts the bearer header only, never the session cookie.** A browser therefore can't be tricked into calling the API with its cookie, so no CSRF protection is needed. Every handler goes through one wrapper (section 5) that rejects a request without an `Authorization` header before calling anything.

| Endpoint | Purpose |
|---|---|
| `POST /api/v1/auth/sign-in` | `{ email, password }` → `{ token, expiresAt, user }`. Calls `auth.api.signInEmail`, so the IP limit, per-account limit, audit and access rule all run. |
| `POST /api/v1/auth/sign-out` | Deletes the session. Audited as `sign_out`. |
| `GET /api/v1/me` | The user, garage memberships, active garage and branch, visible branches, staff record, role and `access` (modules and rights). The app shows or hides screens from `access`, as the web does with `can()`. `garage` is `{ id, name, code, status, brandColor }`: `brandColor` is the garage's own primary colour, `"#RRGGBB"` in uppercase, only while the garage has one saved and its subscription status is `active`; otherwise `null` and the app uses the CarVolf default. It replaces only the primary colour (buttons, selected tab, links, focus). Only a CarVolf Super Admin sets it, from the console; the garage cannot. |

Accounts that can't use the app yet:

- **Temporary password** (`mustChangePassword`): every other endpoint answers `403 password_change_required`, and the app says "Change your password on the web, then sign in again". A change-password endpoint can come in v1.1.
- **Two-step sign-in:** off for the garage app today, so there's nothing to handle in v1.

## 3. Choosing the garage and branch

The web keeps the active garage and branch in the `cv_garage` and `cv_branch` cookies. The app sends them as headers instead:

```
X-CarVolf-Garage: <garage uuid>
X-CarVolf-Branch: <branch uuid>
```

In `loadContext` (`src/server/auth/session.ts`), the preference is read from these headers when the request is bearer-authenticated, and from the cookies otherwise. The headers are only a preference, validated exactly as the cookies are: a garage the person has no active staff record in is ignored, and so is a branch they can't see. A missing or invalid header falls back to the first membership or home branch, as on the web.

This one change keeps every existing `assertCan` call working for both clients.

Support mode (`cv_support`) is never read on a bearer request. Open Garage stays a console-only, browser-only flow.

## 4. Conventions

| Topic | Rule |
|---|---|
| Base path | `/api/v1`. Changes inside v1 are additive only (new fields, new endpoints). A breaking change means `/api/v2`, and v1 stays up until app usage on it drops to zero. |
| Format | JSON, UTF-8. Field names in camelCase, matching the TypeScript types. |
| IDs | UUID strings. Display numbers (Job ID, job card number) are separate fields. |
| Money | Integer paise (`src/lib/money.ts`), never floats. The app formats ₹. |
| Quantities | Numeric strings, as in the database (`src/lib/quantity.ts`). |
| Dates | Days are `YYYY-MM-DD`, garage-local (IST). Instants are ISO 8601 UTC. |
| Success | `200` or `201` with `{ "data": ..., "message": "Work started on JC-0142." }`. `message` is the same text the web shows in its toast. |
| Error | `{ "error": { "code": "...", "message": "...", "fieldErrors": { "field": ["..."] } } }` |
| Lists | Cursor pagination: `?limit=` (default 25, max 50) and `?cursor=`. The response adds `nextCursor` (null on the last page). |
| Personal data in URLs | Never. Searches by phone, name or registration number are `POST .../search` with the query in the body, so they don't end up in access logs or Vercel request logs. |
| Caching | `Cache-Control: private, no-store` on every response, as on `/api/notifications`. |
| App version | The app sends `X-App-Version`. The server can answer `426 upgrade_required` below a minimum version set in an environment variable, so old builds can be forced to update after a breaking fix. |

HTTP status mapping:

| Status | `code` | When |
|---|---|---|
| 400 | `invalid_request` | Malformed JSON or a bad UUID in the path. |
| 401 | `unauthenticated` | Missing, expired or revoked token. The app returns to sign-in. |
| 403 | `forbidden`, `password_change_required` | `ForbiddenError` from the guards, or no access to the module or right. |
| 404 | `not_found` | Not found in this garage. A record from another garage is also reported as not found, never as forbidden. |
| 422 | `validation_failed` | `ActionResult` with `fieldErrors`. |
| 409 | `rejected` | `ActionResult` with `ok: false` and no field errors, such as a business rule or a stale state ("This job card is already paused"). |
| 426 | `upgrade_required` | The app is older than the minimum version. |
| 429 | `rate_limited` | Includes `Retry-After`. |
| 500 | `internal` | Logged to Sentry. The message stays generic. |

`ActionResult` carries no machine-readable code today, so `rejected` covers every business-rule refusal and the app shows `message`. Specific codes can be added per action later without breaking v1.

## 5. Handler shape

All routes use one wrapper, `src/server/api/handler.ts`:

```ts
export const POST = apiRoute(async (req, { params }) => {
  const body = await readJson(req, schema);    // 400 on bad JSON; zod checks happen inside the action
  return fromAction(await startWork(params.id)); // ActionResult → HTTP (section 4)
});
```

The wrapper:

- refuses any request without `Authorization: Bearer`,
- checks `X-App-Version`,
- applies a per-user rate limit (`limitByUser`, new `RATE_LIMITS.mobileApiUser`),
- maps `ForbiddenError` and thrown errors to the codes in section 4,
- sets `no-store`,
- logs route, status, duration and user ID through `server/observability/logger.ts`, with no request bodies (`scrub.ts`).

Read endpoints call the existing `queries.ts` functions after `assertCan(module, "view")`. Each list query gets a mobile DTO mapper, so the app receives only the fields its screen uses, not whole table rows.

## 6. Endpoints

`module/right` is the permission the action already checks. It's listed so the RBAC matrix can be checked against it.

### Home

| Method and path | Source | Permission |
|---|---|---|
| `GET /home` | `overview/queries.pendingQueue`, the person's attendance for today, job cards assigned to them | `dashboard/view` |

### Dashboards (read-only)

For the app's Dashboard, Payments and Inventory tabs, at the chosen branch. Money is integer paise.

| Method and path | Source | Permission |
|---|---|---|
| `GET /overview?period=` | `overview/queries`: `headline`, `ratingSummary`, `revenueSeries`, `engineerPerformance`; `pendingQueue` only with `payments/view`, `recentActivity` only when the person sees every branch (as the web page) | `dashboard/view` |
| `GET /payments?period=month\|last_month\|fy` | `payments/queries.collectionsOverview` | `payments/view` |
| `GET /payments/outstanding?age=&page=&size=` | `payments/queries.listOutstanding`, without search, phone numbers or the per-customer payables | `payments/view` |
| `GET /parts?q=&stock=&category=&page=&size=` | `inventory/parts/queries.listParts` and the categories from `partFilterOptions`, without purchase price, HSN or tax rate | `inventory/view` |
| `POST /parts` | `inventory/parts/actions.createPart` (the Add Part form's fields; `201 { id }`) | `inventory/create` |
| `DELETE /parts/{id}` | `inventory/parts/actions.deletePart` | `inventory/delete` |
| `POST /parts/bulk-delete` | `inventory/parts/actions.deleteParts` | `inventory/delete` |

### Check-in and jobs

| Method and path | Source | Permission |
|---|---|---|
| `POST /check-ins/vehicle-search` | `searchCheckInVehicles(q)` | `check_in/view` |
| `GET /check-ins` | `listCheckIns` | `check_in/view` |
| `POST /check-ins` | `checkIn(input)` | `check_in/create` |
| `GET /jobs/{jobId}` | `getJobSummary` and `getJobTimeline` | the module of the job's current stage |
| `POST /jobs/{jobId}/send-to-inspection` | `sendToInspection` | `check_in/edit` |
| `POST /jobs/{jobId}/send-to-estimate` | `sendToEstimate` | `check_in/edit` |
| `POST /jobs/{jobId}/return-without-repair` | `returnJobWithoutRepair` | `check_in/edit` |

### Inspections

| Method and path | Source | Permission |
|---|---|---|
| `GET /inspections` | `listInspections` | `inspections/view` |
| `GET /inspections/{id}` | `getInspection` | `inspections/view` |
| `PUT /inspections/{id}` | `saveInspection` (draft) | `inspections/edit` |
| `POST /inspections/{id}/finish` | `finishInspection` | `inspections/edit` |
| `POST /inspections/{id}/return-without-repair` | `markInspectionRwr` | `rwr/create` |

### Job cards

| Method and path | Source | Permission |
|---|---|---|
| `GET /job-cards?status=&assigned=me` | `listJobSheets` | `job_sheets/view` |
| `GET /job-cards/{id}` | `getJobSheet` | `job_sheets/view` |
| `POST /job-cards` | `createServiceOrder` | `job_sheets/create` |
| `POST /job-cards/{id}/start` | `startWork` | `job_sheets/edit` |
| `POST /job-cards/{id}/pause` and `/resume` | `pauseWork` and `resumeWork` | `job_sheets/edit` |
| `POST /job-cards/{id}/complete` | `markWorkComplete` | `job_sheets/edit` |
| `PATCH /job-cards/{id}/tasks/{taskId}` | `updateTask` | `job_sheets/edit` |
| `POST /job-cards/{id}/assign` | `assignSheet` | `job_sheets/edit` |
| `POST /job-cards/{id}/requests` | `addRequestToSheet` | `job_sheets/edit` |
| `POST /job-cards/{id}/lines` | `addLine` (service, part, labour or other charge) | `job_sheets/edit` |
| `DELETE /job-cards/{id}/lines/{lineId}` | `removeLine` | `job_sheets/edit` |
| `POST /job-cards/{id}/inspection-points` | `addInspectionPointToSheet` (multipart, with photo) | `job_sheets/edit` |
| `DELETE /job-cards/{id}/inspection-points/{pointId}` | `removeInspectionPoint` | `job_sheets/edit` |

### Quality control

| Method and path | Source | Permission |
|---|---|---|
| `GET /qc/queue` | `qcQueue` | `qc/view` |
| `GET /qc/{workOrderId}` | `getQcSheet` | `qc/view` |
| `POST /qc/{workOrderId}` | `submitQc` | `qc/create` |

### Delivery and gate pass

| Method and path | Source | Permission |
|---|---|---|
| `GET /deliveries` | `listDeliveries` | `delivery/view` |
| `GET /deliveries/{jobId}` | `getDeliveryDetail` | `delivery/view` |
| `PUT /deliveries/{jobId}/handover-checks` | `toggleHandoverCheck` and `setAllHandoverChecks` | `delivery/edit` |
| `POST /deliveries/{jobId}/gate-pass` | `issueGatePassAction` | `delivery/create` |
| `POST /gate-passes/lookup` | `findGatePassByToken` or `findGatePassByNumber` (token or number in the body) | `delivery/edit` |
| `POST /gate-passes/verify-scan` | `verifyScanAction(token)` (QR scanned by the app's camera) | `delivery/edit` |
| `POST /gate-passes/{id}/verify-otp` | `verifyOtpAction` | `delivery/edit` |

### Attendance

| Method and path | Source | Permission |
|---|---|---|
| `GET /attendance/me?month=YYYY-MM` | `calendarFor` and `selfStaff` | own record |
| `POST /attendance/check-in` | `selfCheckIn({ code, latitude, longitude })` | own record (`assertSelf`) |
| `POST /attendance/check-out` | `selfCheckOut(...)` | own record |
| `GET /leave/me` | `listLeaveRequests` (own) and `leaveBalances` | own record |
| `POST /leave` | `applyLeave` (empty `staffId` = self) | own record |
| `POST /leave/{id}/cancel` | `cancelLeave` | own record |
| `GET /leave/pending` | `listLeaveRequests` (pending) | `attendance/edit` |
| `POST /leave/{id}/decision` | `decideLeave` | `attendance/edit` |

The app reads the garage's attendance QR with CameraX and ML Kit and sends the code. Location is sent only when the garage's attendance settings ask for it. The existing `attendanceSelfUser` rate limit and `verifySelf` check apply unchanged.

### Customers, vehicles and estimates

| Method and path | Source | Permission |
|---|---|---|
| `POST /customers/search` | `listCustomers` and `findCustomersByPhone` | `customers/view` |
| `GET /customers/{id}` | `getCustomer` | `customers/view` |
| `POST /customers` | `createCustomer` | `customers/create` |
| `POST /customers/with-vehicle` | `createCustomerWithVehicle` | `customers/create` |
| `PATCH /customers/{id}` | `updateCustomer` | `customers/edit` |
| `GET /vehicles?status=&fuel=&sort=&page=&size=` | `listVehicles` without search, through `vehicles/api-views.vehiclesPage` (built 18 Dec 2026) | `vehicles/view` |
| `POST /vehicles/search` | `listVehicles` with the search text from the body, same answer as `GET /vehicles` (built 18 Dec 2026) | `vehicles/view` |
| `POST /vehicles/check-registration` | `checkRegistration` | `vehicles/view` |
| `GET /vehicles/{id}` | `getVehicle`, through `vehicles/api-views.vehicleView`: no QR token or audit columns (built 18 Dec 2026) | `vehicles/view` |
| `POST /vehicles` | `createVehicle` | `vehicles/create` |
| `PATCH /vehicles/{id}` | `updateVehicle` | `vehicles/edit` |
| `GET /estimates?status=` | `listEstimates` | `estimates/view` |
| `GET /estimates/{id}` | `getEstimate` | `estimates/view` |
| `POST /estimates` and `PUT /estimates/{id}` | `saveEstimate` | `estimates/create` and `estimates/edit` |
| `POST /estimates/{id}/send` | `markEstimateSent` | `estimates/edit` |
| `POST /estimates/{id}/approve` and `/reject` | `approveCustomerEstimate` and `rejectCustomerEstimate` | `estimates/edit` |

### Form options

| Method and path | Source |
|---|---|
| `GET /options/customer-vehicle` | `customerVehicleFormOptions` (makes, models, variants, fuel types) |
| `GET /options/job-card` | `staffOptions`, sources and fuel levels |
| `GET /options/job-card-lines?jobCardId=` or `?vehicleId=` | `lineCatalogue`, cut to the parts that fit the car (`fittingCatalogue`) |
| `GET /options/estimate` | `estimateFormOptions` and `lineCatalogue` |

Archive actions (`archiveCustomer`, `archiveVehicle`) are left out of v1 on purpose. They stay on the web, where the confirmation dialogs already exist. Removing a job card line or inspection point is in the API since 11 Dec 2026; the app must ask the person to confirm first.

That's about 65 routes, including the three auth routes. Most are three-line wrappers.

## 7. Photos

Inspection-point photos go up as `multipart/form-data` to the endpoint that owns them. That endpoint builds the `FormData` the action already accepts, so `putPublicImage` and its content checks (`ImageContentError`) apply unchanged.

The app compresses photos on the phone (JPEG, longest side at most 1600 px, under 256 KB at the best quality that fits; the server re-encodes anything larger, see `@bms-carvolf/utils/image-fit`) and queues uploads in WorkManager. A photo taken in a bay with poor Wi-Fi is then retried rather than lost.

The 4.5 MB request body limit on Vercel is the hard ceiling. Direct-to-Blob client uploads are a v1.1 option if photos need to be larger.

## 8. Retries and duplicates

Phones retry requests when the network drops. For read requests and state changes such as `start` or `pause`, a retry is harmless: the second call returns `409 rejected` because the state has already moved.

**Creating requests are not harmless.** A retried `POST /check-ins`, `POST /job-cards`, `POST /customers` or a photo upload can create a duplicate. These endpoints take an `Idempotency-Key` header (a UUID the app generates per attempt). The server stores the key and the response for 24 hours and replays the response on a repeat.

This needs a new `api_idempotency` table (`garage_id`, `user_id`, `key`, `response`, `created_at`), added through `packages/database` and `db:generate` like any schema change. It's the only schema change in v1.

## 9. Security checklist

- Every handler goes through `apiRoute`. A guardrail test fails if a `route.ts` under `api/v1` doesn't use it, in the same way as `tests/guardrails/tabs-row.test.ts`.
- There are no new permission paths: every write is an existing action with its existing `assertCan`.
- Cookies are refused on `/api/v1` (section 2), and support mode is never honoured there (section 3).
- No personal data in URLs (section 4).
- Rate limits: the Better Auth limits on sign-in, plus a per-user limit across the API. Existing per-action limits stay.
- Tokens are revocable: disabling a staff member or using "sign out everywhere" deletes their sessions, and the phone gets `401` on its next request.
- `docs/security/rbac-permission-matrix.md` gets a "Mobile API" section in the same change that adds the routes, as the root `CLAUDE.md` requires.

## 10. Contract for the Kotlin app

The zod schemas the actions already use are the source of truth. The plan:

1. Register each endpoint's request and response schemas with `@asteasolutions/zod-to-openapi` and serve the document at `GET /api/v1/openapi.json` (on staging only, or behind a flag).
2. Generate the Kotlin data classes and a Ktor client for the app's `shared` module (`CarVolf/CarVolf-Garage`) from it with `openapi-generator` (`kotlin` with the `multiplatform` library and kotlinx.serialization). Retrofit is JVM-only, so it would not run on iOS. Until then the client in `shared/src/commonMain/.../api` is written by hand.
3. CI checks that the committed `openapi.json` matches the schemas, so a field change can't silently break the app.

## 11. Testing

- **Integration tests per route** on throwaway PGlite, like the existing action tests: happy path, validation error, and wrong garage returns 404.
- **Permission matrix test:** for each role template in `packages/config/src/role-templates.ts` and each endpoint, check the expected allow or deny. This is generated, so new endpoints are covered automatically.
- **Auth tests:**
  - no header → 401
  - a cookie alone → 401
  - a revoked session → 401
  - a temporary password → 403 `password_change_required`
  - a garage header for someone else's garage → ignored
- **Idempotency test:** the same key twice creates one record.

## 12. Rollout and rollback

1. Ship behind an environment variable, `MOBILE_API_ENABLED`. While it's off, every `/api/v1` route answers 404. Turn it on for the `staging` Preview first.
2. Point the app's debug build at `https://garage-carvolf-git-staging-xcarvolf.vercel.app`. Staging Previews sit behind Vercel Deployment Protection, so debug builds and smoke tests send the project's Protection Bypass for Automation secret as `x-vercel-protection-bypass`. The secret lives in the developer's `local.properties` (never committed), only debug builds include it, and production has no such protection to bypass.
3. Turn it on in production only when the first app build goes to the Play Store internal testing track.
4. **Rollback:** set the variable off and redeploy. The web app is untouched, because the only shared changes are the `bearer()` plugin (inactive without the header) and the header read in `loadContext` (bearer requests only).
5. **Monitoring:** Sentry for 5xx errors, plus a per-route log of 4xx and 5xx rates. Alert on more than 2% 5xx over 15 minutes.

## 13. Build order

1. **Spike (1–2 days):** add `bearer()` and the header read in `loadContext`. Confirm that `loadContext`'s `"use cache: private"` resolves per request in a route handler and never shares a result between two tokens. If it can't be confirmed, split `loadContext` into an uncached core and a cached wrapper, and have route handlers call the core.
2. `apiRoute` wrapper, auth endpoints, `/me`, guardrail test, auth tests.
3. Job workflow endpoints, then attendance, then customers, vehicles and estimates.
4. `api_idempotency` table and idempotency on the creating endpoints.
5. OpenAPI document and Kotlin client generation.
6. RBAC matrix section and the permission matrix test.

## 14. Open questions

1. **Delivery without invoices.** `issueInvoiceFromDelivery` is out of v1. If a gate pass requires an issued invoice, advisors will have to switch to the web at the last step. Either the invoice endpoint is added to v1, or delivery in the app stops at the handover checklist.
2. **Session lifetime on phones.** The garage session policy (`packages/authorization/src/session-policy.ts`) was set for browsers. Staff will expect to stay signed in on a shared workshop phone for weeks. Should mobile sessions get their own lifetime, and should a shared phone have a shorter one?
3. **Push notifications.** These are planned for v1.1 (FCM). They need a `device_token` table and a decision on which events notify whom: job assigned, ready for QC, leave decided.
4. **Offline use.** v1 caches lists for reading only and queues photo uploads. It doesn't queue other writes offline. Is that acceptable in garages with poor connectivity?

## 15. Spike results (3 Dec 2026)

Built: `bearer({ requireSignature: true })` in `auth.ts` (garage app only), header-based garage and branch in `loadContext`, the `apiRoute` wrapper (`src/server/api/handler.ts`), `POST /api/v1/auth/sign-in`, `POST /api/v1/auth/sign-out` and `GET /api/v1/me`, all behind `MOBILE_API_ENABLED`. The authorization rules are recorded in `docs/security/rbac-permission-matrix.md` → "Mobile API sign-in".

Findings:

- **The cache is per request.** Next's docs for `"use cache: private"` say production never stores the result across requests, and development keys it by the request's cookies and headers. Checked locally: two tokens signed in at once always got their own person, across repeated calls. No change to `loadContext`'s caching was needed.
- **Token leak, fixed.** The bearer plugin adds the session token as a readable `set-auth-token` header to every response that sets the session cookie, including the browser's sign-in. That would let page scripts read a token that is otherwise HttpOnly. The browser auth route now strips it; tokens come only from the mobile sign-in endpoint.
- **Better Auth's per-IP limit doesn't cover server-side calls.** The mobile sign-in calls `auth.api.signInEmail` directly, so it has its own per-IP limit (`mobileSignInIp`, 5 a minute). The per-account limit and the audit run in the hooks, so they apply.
- **Unsigned tokens are refused.** The token in Better Auth's JSON body is unsigned; only the signed `set-auth-token` value works.
- **Sign-out revokes the token.** In development, the very next request can still succeed once, because the dev cache serves a stale result while it refreshes; the web has the same one-request lag in development. Production doesn't keep that cache.
- **The console deployment builds `apps/garage`** (with `APP_SURFACE=console`) until the phase 6 cut-over, so `/api/v1` routes exist there. The wrapper answers 404 there, and the bearer plugin is off.

Not checked yet: a production build (`next build && next start`) of the same flow. Run it on the `staging` Preview with `MOBILE_API_ENABLED=true` before the app uses the API.

## 16. Built so far

The app's code moved out of this repository on 4 Dec 2026, into the private repository `CarVolf/CarVolf-Garage`. The API stays here; change it here first, then the client there.

| Date | Endpoints | App |
|---|---|---|
| 3 Dec 2026 | `auth/sign-in`, `auth/sign-out`, `me` | Sign-in, Account tab (garage and branch switch, sign-out) |
| 4 Dec 2026 | `GET /job-cards`, `GET /job-cards/{id}`, `POST /job-cards/{id}/start`, `/pause`, `/resume`, `/complete`, `PATCH /job-cards/{id}/tasks/{taskId}` | Jobs tab (My Jobs, All Open), job card screen with requested service, parts, inspection points and the workflow buttons |
| 8 Dec 2026 | `GET /deliveries`, `POST /gate-passes/lookup`, `POST /gate-passes/verify-scan`, `POST /gate-passes/{id}/verify-otp` | Gate Pass list and the GP Scanner (camera QR scan, or pass number and OTP) |
| 9 Dec 2026 | `POST /check-ins/vehicle-search`, `GET /options/job-card`, `POST /job-cards`, `GET /estimates/open-jobs`, `GET /options/estimate`, `POST /estimates`, `POST /invoices/customer-search`, `GET /invoices/customers/{id}`, `GET /options/invoice`, `POST /invoices` | Create Job Card (no lines), Create Estimate for an open job, Create Counter Sale; each shown only with the module's `create` right |
| 11 Dec 2026 | `POST /job-cards` with lines, `POST /job-cards/{id}/requests`, `POST /job-cards/{id}/lines`, `DELETE /job-cards/{id}/lines/{lineId}`, `POST /job-cards/{id}/inspection-points`, `DELETE /job-cards/{id}/inspection-points/{pointId}`, `GET /options/job-card-lines` | Lines on Create Job Card; add requested services, lines and inspection points (with a photo) on the job card screen. Server only: the app doesn't use them yet |
| 18 Dec 2026 | `GET /vehicles`, `POST /vehicles/search`, `GET /vehicles/{id}` | Vehicles tab: the list (status filter, search) and the vehicle page |
| 18 Dec 2026 | `GET /options/job-card-lines` now sends `trackQuantity`, and `inStock` on each part and service part | The job card's Add Part and Add Service show In stock / Out of stock, not a count, when the garage doesn't track stock |

The create endpoints run the web's own actions and answer `201` with the action's message. Until 11 Dec 2026 Create Job Card from the app had no lines and the route dropped any it was sent; since then the route passes them to `createServiceOrder` (below). `POST /job-cards` on a vehicle with an open job answers `200 { openJob }` and creates nothing until the app sends `allowSecondOpenJob: true`. `Idempotency-Key` (section 8) isn't built yet: the app disables Save while a create is in flight and doesn't retry it.

The job card response is the workshop view: no prices or totals, and only the customer's name and phone. It carries `actions` (the buttons that apply, mirroring the web) and `qc` (whether completing sends the job card to QC).

### Job card lines, requests and inspection points (11 Dec 2026)

| Endpoint | Body | Answer |
|---|---|---|
| `POST /job-cards` | As on 9 Dec, plus the web's line fields: `services`, `parts`, `charges`, `discountMode`, `discountValue`, `withGst`, `notes` (all optional) | `201 { id, number, jobNumber }` |
| `POST /job-cards/{id}/requests` | `{ "text": "AC not cooling" }`, 2 to 160 characters | `200` with the action's message |
| `POST /job-cards/{id}/lines` | One line, see below | `200` with the action's message |
| `DELETE /job-cards/{id}/lines/{lineId}` | none | `200`; a reserved part goes back to stock |
| `POST /job-cards/{id}/inspection-points` | `multipart/form-data`: `title`, `result` (`ok`, `attention` or `issue`), `note` (optional), `photo` (optional JPEG, PNG or WebP, up to 3 MB; stored at most 256 KB) | `201 { id }`; any other content type is `400` |
| `DELETE /job-cards/{id}/inspection-points/{pointId}` | none | `200`; the photo is deleted too |
| `GET /options/job-card-lines?jobCardId=` | none | The catalogue at the job card's branch, for its car |
| `GET /options/job-card-lines?vehicleId=` | none | The catalogue at the chosen branch, for that car (Create Job Card) |

Line bodies for `POST /job-cards/{id}/lines` are the web's Add Service / Add Part / Add Labour forms (`addLineSchema`). Amounts are rupee strings (`"1450"`, `"450.50"`), quantities decimal strings, `taxRate` a basis-point string (`"1800"`), `discount` an optional rupee string for the whole line:

| `kind` | Fields | Effect |
|---|---|---|
| `service` | `garageServiceId`, `quantity`, `unitPrice`, `discount`, `parts` (optional `[{ partId, quantity }]`) | Adds the service and a Requested Service task; each part in `parts` goes on at its selling price and reserves stock. Refused (409) when the garage has services switched off (`servicesEnabled: false`). |
| `part` | `partId`, `quantity`, `unitPrice`, `discount` | An inventory part: reserves stock at the job card's branch, or goes on as pending when there isn't enough. |
| `part` | `partId: ""`, `description`, `quantity`, `unitPrice`, `taxRate`, `discount` | An outside part: billed, never taken from stock. |
| `labour` or `other` | `description`, `unitPrice`, `taxRate`, `discount` | One price for the job, no task, no stock. `other` is any other charge (towing, diagnosis). |

The `options/job-card-lines` answer is in the response format: prices in paise before GST, `taxRate` in basis points. It holds `servicesEnabled`, `services` (each with the `parts` it brings onto the job card), `parts` (with `available` stock at that branch and `inStock`), `trackQuantity`, `chargeKinds` and `gstRates`. When `trackQuantity` is false the garage doesn't count stock: `available` is "0" on every part, so show `inStock` only, never a number. With `jobCardId` it needs `job_sheets/edit` and also returns `jobCard { id, number }`; without it, `job_sheets/create`.

`actions` on `GET /job-cards/{id}` gains `editLines` (requests and lines: an open job card, paused included) and `inspect` (inspection points: any job card not closed or locked). The workflow re-checks both, so a stale screen gets `409` with the reason.

Stock: an inventory part on `POST /job-cards` or `POST /job-cards/{id}/lines` reserves stock, as on the web. These are creating requests (section 8) and `Idempotency-Key` isn't built yet, so a retried request can add the line twice and reserve twice. Until it is, the app must disable Save while the request is in flight, never retry it on its own, and reload the job card after a network error before the person tries again.

The gate endpoints mirror the web's `/delivery/gate`: look the pass up first (who may take which vehicle), then release. A refusal at the gate (used, cancelled, wrong OTP, expired, locked, unpaid) is `200` with `{ released: false, reason, message }`, as the web action returns it, so the wrong-OTP count commits. The scan token and the OTP only travel in request bodies; a lookup never returns the token. `GET /deliveries` takes no search, so names and plates stay out of URLs.
