# Console mobile API (design)

Status: released 8 Dec 2026 (sign-in, `/me`, `/overview`, garages); read routes for every other area added 9 Dec 2026; feature switches 9 Dec 2026. Decisions are in section 13.

**Built in `apps/garage`, not `apps/volfconsole` (option B in section 2).** Production must serve the app before ADR 0001 phase 4, and production's console runs `apps/garage`. That also settles the security precondition in section 2: the API wraps the console rules production runs today, not `apps/volfconsole`'s older copies. The routes live in `apps/garage/src/app/api/console/v1` behind `consoleRoute` (`src/server/api/console-handler.ts`) and move to `apps/volfconsole` with the rest of the console in phase 4. Built so far: the sign-in steps, `/me`, `/overview`, and reads for every area: garages, approvals, plans and subscriptions, features, console users, branding, and the master lists (`POST /master/{locations,vehicles,parts}/search`, `GET /master/services`). Writes so far: approving a pending garage and setting its status (`POST /garages/{id}/approve`, `/status`), approving or rejecting change requests (`POST /approvals/{id}/approve`, `/reject`), switching features for one garage or every garage (`POST /features/garages/{id}`, `POST /features`), adding, editing and deleting states and cities (`POST`/`PUT`/`DELETE /master/locations/{states,cities}[/{id}]`), and adding, editing and deleting part categories and part brands (`POST`/`PUT`/`DELETE /master/parts/{categories,brands}[/{id}]`; a category's `defaultTaxRate` is a string of basis points, `"1800"` for 18%), each through the web's own action. Deletes are Super Admin only and never forced. Other writes come next, one area at a time. `X-App-Version` / `426 upgrade_required` and the OpenAPI document (section 10) are not built yet.

CarVolf Console (`com.carvolf.volfconsole`, the Kotlin Multiplatform app in `CarVolf Code/Console-CarVolf App`) is an Android app for CarVolf Super Admins and Admins. Its client calls provisional paths (`api/v1/auth/sign-in`, `api/v1/auth/sign-out`, `api/v1/me`) on `https://volfconsole.carvolf.com`, and `http://10.0.2.2:6001` in debug builds. Port 6001 is the `apps/volfconsole` dev server. No server answers those paths today, so every area in the app shows "Not Connected Yet".

The garage app's mobile API (`apps/garage/src/app/api/v1`, [mobile-api-v1.md](mobile-api-v1.md)) leaves the console out on purpose. This document defines a separate API for the console. The app's client paths change to match it.

## 1. Approach

This API works the same way as the garage API: **it is a thin HTTP layer over the console's existing server actions and queries.** Each action in `src/features/platform/*/actions.ts` already calls `assertPlatform(area, { superAdmin })`, validates with zod, writes in a transaction and calls `logPlatformActivity`. A route handler parses the JSON, calls the action, and maps its `ActionResult` to HTTP. The rules stay in one place, so an admin can't do anything in the app that they can't do on the web.

The read queries are different: `listGarages`, `getGarageOverview`, `listApprovals` and the rest **do not check access themselves**, because the pages call `requirePlatform(area)` before them. On the API, the route wrapper has to do that check (section 4).

## 2. Where it lives

### Path prefix: `/api/console/v1`

Not `/api/v1`, for three reasons:

- Until the console Vercel project switches apps, `volfconsole.carvolf.com` runs `apps/garage` with `APP_SURFACE=console`. In that app `/api/v1` is the garage API, and its `apiRoute` answers 404 on the console surface. Two APIs sharing one route tree would collide there.
- Local development with `APP_SURFACE=all` serves both apps from one server, where the same collision happens.
- A separate prefix gives a separate contract: its own versioning, its own OpenAPI document and its own Kotlin client. Logs and rate-limit keys never mix garage and console traffic.

The envelope and conventions match `/api/v1` exactly (section 6), so the app can share its HTTP plumbing with the garage app's design.

### Serving app: `apps/volfconsole` (recommended)

| | A. `apps/volfconsole` only (recommended) | B. `apps/garage`, console surface only |
|---|---|---|
| Works locally | Yes. `pnpm dev` in `apps/volfconsole` on :6001 is where the debug build already points. | Yes, on :6002 with `APP_SURFACE=console` |
| Production | Only after ADR 0001 phase 4 switches the `volfconsole-carvolf` project's root to `apps/volfconsole` | Live as soon as it merges to `main` |
| Cost | No throwaway code | Adds console code to `apps/garage`, which phase 4 then deletes. Every route would be written twice or ported. |
| Rules it wraps | `apps/volfconsole`'s platform actions, which lag behind `apps/garage`'s (see below) | The actions production runs today |

**Recommendation: A.** The API belongs in the app that will own the console, and the app's debug build already targets it. B means building the API in an app that is about to lose the console, then moving it.

A has one precondition that is about security, not timing. **`apps/volfconsole`'s platform code is behind `apps/garage`'s.** `diff -rq` of the two `src/features/platform` folders shows that `apps/volfconsole` has no console settings, no owner emails, and no facility or inventory masters, and that most action files differ. One difference changes who may do what: in `apps/garage`, a force delete of a state or city needs a Super Admin (`assertPlatform("locations", force ? { superAdmin: true } : undefined)`). In `apps/volfconsole`, `deleteState` and `deleteCity` check only the area. An API on `apps/volfconsole` today would inherit the weaker rule. So **phase 4 reconciliation (at least for each area's actions) must finish before that area's endpoints ship**, and every endpoint is tested against the RBAC matrix (section 11), not against whatever the code says.

Production timing under A:

- Production already deploys from BMS-CarVolf `main`. What still blocks the API in production is **ADR 0001 phase 4**: reconcile the console code into `apps/volfconsole`, finish the support hand-over (`SUPPORT_HANDOVER_READY`), then point `volfconsole-carvolf` at `apps/volfconsole`.
- Until then, the production console runs `apps/garage`. There, `/api/console/v1/*` is neither a console path nor a shared path, so the proxy redirects it to `/admin` (an HTML page). The app treats any non-JSON response, or a redirect, as "Not Connected Yet". It must not follow redirects on API calls.
- Development and CI cover everything before that. Staging is not used (CLAUDE.md, 8 Dec 2026).

### Changes outside the routes

1. **Proxy.** In `apps/volfconsole/src/proxy.ts`, add `api/console/v1/` to the matcher's exclusions, as `apps/garage` does for `api/v1/`. Otherwise `routeFor("console", …)` redirects API calls to `/admin`.
2. **Bearer plugin.** `auth.ts` turns `bearer()` off on the console surface (`appSurface() === "console" ? [] : [bearer(...)]`). Turn it on when `CONSOLE_API_ENABLED` is true. `src/server/auth` is a copied folder (ADR 0001), so the change starts in `apps/garage` and is ported to `apps/volfconsole` in the same commit. Under option B the flag is switched on for `volfconsole-carvolf`, which builds `apps/garage` (section 12).
3. **Token leak.** `apps/volfconsole/src/app/api/auth/[...all]/route.ts` is the bare `toNextJsHandler(auth)`. Once `bearer()` is on, every browser sign-in response would carry a readable `set-auth-token` header. Port `apps/garage`'s version, which wraps both handlers in `withoutSessionToken`, **in the same commit that turns the plugin on**.
4. **Garage tokens don't open the console, and console tokens don't open the garage app.** Each app signs with its own derived secret (`authSecret(…, policy.app)`), and `loadContext` refuses a session row whose `app` tag isn't its own (`sessionUsable`). No new code is needed. A test proves it (section 11).

## 3. Sign-in with the required code

Console accounts have `mfa: "required"` (`packages/authorization/src/session-policy.ts`). Two-step sign-in is part of signing in to the app, not an extra.

### How the pending sign-in is carried

On the web, Better Auth's `twoFactor` plugin answers a correct password with `twoFactorRedirect: true` and a **signed `two_factor` cookie**. The cookie names a `verification` row (the user id) that expires after 10 minutes (`twoFactorCookieMaxAge`, default 600 s). It also keeps a per-challenge attempt counter (`2fa-attempts-<value>`). No session exists yet.

The phone has no cookie jar, so the API passes that signed value to the app as an opaque `challenge` string and turns it back into a cookie on the next call. Everything the plugin and the auth hooks do still applies: the expiry, single use, the per-challenge budget, account lockout, the `mfa_*` audit and `admitOrRefuse`. No second implementation of TOTP is needed.

### Endpoints

| Endpoint | Body | Answer |
|---|---|---|
| `POST /api/console/v1/auth/sign-in` | `{ email, password, deviceToken? }` | `200 { data: { twoFactorRequired: true, challenge, challengeExpiresAt, methods: ["totp", "backup_code"] } }`, or on a trusted phone `200 { data: { twoFactorRequired: false, token, expiresAt, absoluteExpiresAt, user, deviceToken, deviceTrustedUntil } }` |
| `POST /api/console/v1/auth/two-factor/totp` | `{ challenge, code, trustDevice? }` (6 digits) | `200 { data: { token, expiresAt, absoluteExpiresAt, user } }`, plus `deviceToken` and `deviceTrustedUntil` when `trustDevice` is true |
| `POST /api/console/v1/auth/two-factor/backup-code` | `{ challenge, code }` | Same as TOTP, never with a device token. The code is used up. |
| `POST /api/console/v1/auth/sign-out` | none (bearer) | `200`. The session row is deleted. |

Sign-in handler:

1. Per-IP limit `consoleSignInIp` (section 8), then zod.
2. `auth.api.signInEmail({ body, headers: withoutCookies(headers), returnHeaders: true })`. The per-account limit (`signInAccount`), `sign_in_failed` and `sign_in_throttled` run in the hooks, as on the web. Cookies are removed from the request, so a browser's trusted-device cookie can never skip the code. Only the body's `deviceToken` becomes a `trust_device` cookie (see "Trust this device" below).
3. `twoFactorRedirect`: read the signed `two_factor` value from the response's `set-cookie`, delete the cookie from the response, and return it as `challenge`. The hook has already written `mfa_challenge`.
4. No `twoFactorRedirect` means the account hasn't set up two-step sign-in yet: Better Auth made a full session and `admitOrRefuse` passed. **Delete that session at once** and answer `403 mfa_setup_required`: "Set up two-step sign-in in the CarVolf Console on the web, then sign in here." Setting it up needs a QR code and shows the backup codes once. That stays on the web in v1.
5. `FORBIDDEN` from `admitOrRefuse` (not an active console admin) is `403 forbidden`, with its own message (`GARAGE_ONLY`). It's checked after the password, so it never tells a stranger which emails have accounts.

Code step handler:

1. Per-IP limit `consoleMfaIp`, then zod. `challenge` is a non-empty string of at most 512 characters, and `code` is digits only for TOTP.
2. Rebuild the request headers without the app's cookies, and add `cookie: <cookiePrefix>.two_factor=<challenge>` (with the `__Secure-` prefix on https, from `authContext.createAuthCookie("two_factor").name`).
3. Call `auth.api.verifyTOTP({ body: { code, trustDevice } })` or `auth.api.verifyBackupCode({ body: { code, trustDevice: false, disableSession: false } })` with `returnHeaders: true`. `trustDevice` is the app's, for an authenticator code only; a backup code never trusts the phone.
4. The after-hook runs as on the web: `mfa_failed` attributed to the pending user (`pendingMfaUser` reads the same cookie), or `mfa_backup_code_used`, then `admitOrRefuse` with `{ mfa: "totp" | "backup_code" }`, which writes `sign_in` or refuses.
5. On success, return the **signed** token from `set-auth-token` (the unsigned body token is refused under `requireSignature`), strip every `set-cookie`, and read `expiresAt` from the session row.

Outcomes the app must handle:

| Case | HTTP | `code` | App does |
|---|---|---|---|
| Wrong code | 401 | `invalid_code` | Stays on the code screen and says "That code didn't work. Check the time on your phone and try again." |
| Too many wrong codes on this challenge (plugin, 5) | 401 | `challenge_expired` | Back to email and password |
| Challenge expired (10 min) or already used | 401 | `challenge_expired` | Back to email and password |
| **Account locked**: 5 wrong codes in a row across challenges lock the code check for 15 minutes (`accountLockout`) | 429 | `mfa_locked` | Shows the plugin's message. No retry button until `Retry-After`. |
| Backup code already used or wrong | 401 | `invalid_code` | Same as a wrong code |
| Admin disabled between password and code | 403 | `forbidden` | Back to sign-in with the message |

**Lost phone:** a Super Admin uses Admin Users → Reset Two-Step Sign-In, as today. That signs the person out of the console everywhere, the phone included. Their next sign-in gets `403 mfa_setup_required`.

**To confirm in the spike:** the garage spike proved that the hooks run on server-side `auth.api.signInEmail`. It has not proved that the `MFA_VERIFY_PATHS` branch of the after-hook (audit and `admitOrRefuse`) runs on server-side `verifyTOTP` and `verifyBackupCode` calls, or that the plugin accepts the injected cookie header. If either fails, the fallback is to forward an internal `Request` to `auth.handler` for those two paths, which is how the browser reaches them.

### Trust this device (added 10 Dec 2026, user decision)

The code step can trust the phone, as "Trust this device" does on the web (`docs/security/rbac-permission-matrix.md`). Same mechanism, no second one:

1. The app sends `trustDevice: true` with an **authenticator code**. The plugin writes a `trust-device-<id>` verification row (the user id, 30 days, `TRUSTED_DEVICE_DAYS`) and a signed `trust_device` cookie. The API returns that signed value as `deviceToken`, with `deviceTrustedUntil`, and strips the cookie. The hook writes `mfa_device_trusted`. A backup code is the way back in after losing the authenticator, so it never creates one, whatever the app sends.
2. The next sign-in sends `{ email, password, deviceToken }`. The password step puts the token in the request as the `trust_device` cookie (the request's own cookies are still removed, so only the body field counts). If the plugin accepts it (right user, row present, not expired), it keeps the session and **renews** the trust: the old row is deleted and a new token is set. The hook runs `admitOrRefuse` with `{ mfa: "trusted_device" }`, so a disabled admin is refused as after a code. The API answers `twoFactorRequired: false` with the session and the new `deviceToken`.
3. Anything else (unknown, renewed away, another person's, malformed or null) is simply a code: the normal challenge answer. The app forgets a token it sent that came back with a challenge.
4. Disabling the admin, resetting their two-step sign-in or any password change forgets every trusted device (`forgetTrustedDevices` in `revoke.ts`), the phone's included.

The app keeps the token sealed with a Keystore key that opens only after the person's fingerprint or screen lock, and sends it only for the email it was issued to. That is the app's own protection: the server can't see it, so it relies on the password and the token alone, as on the web.

### Token lifetime and revocation

The token is a Better Auth session tagged `app: "console"`, so it follows the console's policy unchanged:

- **30 minutes idle**, refreshed every 5 minutes of use (`expiresIn`, `updateAge`);
- **12 hours absolute** from sign-in (`absoluteMaxAge`), however active;
- the row is read on every request (`cookieCacheMaxAge: null`), so a revocation stops the next call.

On a phone, that means a password and a code at least once a working day, and again after half an hour in a pocket. This design keeps that rule; it doesn't loosen it for the phone (open question 2). The app may lock its own screen behind the device's biometrics. That is a local convenience only: it never extends the server session and never stores the password.

`/me` and the code step return `expiresAt` and `absoluteExpiresAt`, so the app can warn before the 12-hour cut instead of failing mid-edit.

Revocation needs no new code. `revokeAppSessions(tx, ids, "console", …)` deletes the rows, and the phone gets `401 unauthenticated` on its next request. It already runs when:

- a Super Admin disables the admin (`setAdminStatus`),
- a Super Admin resets their two-step sign-in (`resetAdminMfa`),
- the person changes their password on the web. `change-password-action.ts` deletes every other session of theirs directly, not through `revokeAppSessions`.

The first two write `session_revoked`; the password change writes `password_changed`. Sign-out deletes only the phone's own session.

The app keeps the token encrypted with Android Keystore and never logs it.

## 4. The admin check on every route

`ctx.platform` is `{ role: "super_admin" | "admin", areas }`. Super Admins get every area. Admins get only the areas assigned to them, and none by default.

All routes go through one wrapper, `apps/volfconsole/src/server/api/handler.ts`, modelled on the garage `apiRoute`:

```ts
export const GET = consoleRoute({ area: "garages" }, async (request, ctx, route) => {
  const { id } = await route.params;
  return ok(await getGarageOverview(id));
});

export const POST = consoleRoute({ area: "garages", superAdmin: true }, async (request, ctx, route) =>
  fromAction(await saveGarageDetails((await route.params).id, await readJson(request))),
);
```

The wrapper, in order:

1. Answers `404 not_found` unless `CONSOLE_API_ENABLED` is true **and** `appSurface()` is `console` or `all`. This is the reverse of the garage wrapper, which hides `/api/v1` on the console.
2. Refuses a request without `Authorization: Bearer` (`401`). Cookies are never read, so a browser can't be made to call the API (no CSRF).
3. `getContext()`. `null` is `401`. `mustChangePassword` is `403 password_change_required`. `mustSetUpMfa` is `403 mfa_setup_required`. No `ctx.platform` is `403 forbidden`.
4. **Calls `assertPlatform(area, { superAdmin })` with the area the route declares**, before the handler runs. This is the only check the read queries get.
5. Per-user limit `consoleApiUser`.
6. Maps `ForbiddenError` to `403 forbidden`, `ApiError` to its own status, and anything else to `500 internal` (sent to Sentry, generic message). Sets `no-store`. Logs method, path, status, duration and user id, never bodies.

`area` is required in the wrapper's type. Only `/me` and the auth routes pass `area: null`, and they say so explicitly. The actions still run their own `assertPlatform`, so a write is checked twice. That's intentional: a wrong area on a route can't open a write.

Per-area rights, taken from the code (`assertPlatform` calls in `apps/volfconsole/src/features/platform`) and checked against `docs/security/rbac-permission-matrix.md` section 3:

| Area | Admin with the area | Super Admin only |
|---|---|---|
| `garages` | View; approve; change status (including suspend); change plan; extend trial; cancel subscription; edit branch | Edit garage details; edit members; set owner temporary password\*; archive, restore and erase\* |
| `approvals` | View; approve and reject change requests | none |
| `plans` | View plans, subscriptions, add-ons and plan access | Every change |
| `features` | View; apply module state | none |
| `vehicle_master` | View; add and edit makes, models and variants | Options tabs (fuel type, transmission, segment); force delete† |
| `service_master` | View facilities | Add, edit and delete facilities† |
| `locations` | View; add and edit states and cities | Delete† |
| `parts_master` | View; add and edit categories and brands | Delete† |
| `admins` | View | Update admin; enable and disable; reset two-step sign-in; invite and resend invite\* |
| `branding` | View; save text settings | Upload and remove brand assets\* |

\* Not offered on the API in v1 (section 5).
† **Code and matrix disagree.** The matrix says these deletes are Super Admin only. In `apps/volfconsole`, the delete actions for states, cities, makes, models, variants, services, part categories and part brands check only the area. `apps/garage` already gates force deletes of locations. This must be resolved in phase 4 reconciliation before those endpoints ship. The API follows the matrix, and section 11's matrix test fails until the code does too.

## 5. Kept off the phone

| Not on the API | Why |
|---|---|
| **Open Garage (support mode)** and Exit | Stays browser-only. `loadContext` already ignores `cv_support` on bearer requests ("a bearer request never enters support mode"), and the API never sets it. Support mode needs the garage app's own screens, a reason and a time limit (G2), which a console app doesn't have. The app links to the web console instead. |
| `inviteAdmin`, `resendAdminInvite`, `resendOwnerInvite`, `setOwnerTemporaryPasswordAction`, and the invite links from `createGarageAction` | They return a set-password link or a temporary password that signs in as that person. The project rule is to keep those links out of tickets and chat history. A phone screen gets shared, screenshotted and synced, so they stay on the web. |
| Archive, restore and erase a garage | Irreversible or close to it, and confirmed by typing the garage code. The web dialogs exist; a phone keyboard invites mistakes. |
| Create Garage (wizard) | Long multi-step form with plan and service choices and invite links. It may come later without the links. |
| CSV export (`/admin/garages/export`) | A file download of every garage's contact data onto a phone |
| Brand asset upload and removal | Multipart images, Super Admin only, rarely changed |
| Two-step sign-in set-up and new backup codes | Needs a QR code and shows secrets once. Web only (section 3). |
| Console settings, owner emails, facility and inventory masters | Not in `apps/volfconsole` yet (phase 4) |

## 6. Conventions

Same as [mobile-api-v1.md](mobile-api-v1.md) section 4. In short:

- JSON, camelCase, UUID ids, money in integer paise, days as `YYYY-MM-DD` (IST) and instants in ISO 8601 UTC.
- Success is `200` or `201` with `{ "data": ..., "message": "..." }`. `message` is the web's toast text.
- Error is `{ "error": { "code": "...", "message": "...", "fieldErrors": { "field": ["..."] } } }`.
- Lists take `?limit=` (default 25, max 50) and `?page=`. The console queries are page-based (`ListParams`), not cursor-based, so the API keeps pages. The response adds `total`.
- No personal data in URLs: searches by name, email, phone or GSTIN are `POST …/search` with the query in the body.
- `Cache-Control: private, no-store` on every response.
- `X-App-Version` on every request. Below `CONSOLE_APP_MIN_VERSION`, the answer is `426 upgrade_required`.

Error codes are the garage set (`invalid_request`, `unauthenticated`, `forbidden`, `password_change_required`, `mfa_setup_required`, `not_found`, `validation_failed`, `rejected`, `rate_limited`, `upgrade_required`, `internal`) plus the sign-in codes in section 3: `invalid_credentials`, `invalid_code`, `challenge_expired` and `mfa_locked`. A garage, plan or admin that doesn't exist is `404`.

## 7. Endpoints, by phase

`area / SA` is what the wrapper asserts (SA means Super Admin only). "Source" is the existing function each endpoint wraps. Paths are relative to `/api/console/v1`.

### Phase 1: sign-in and `/me`

| Method and path | Source | area / SA |
|---|---|---|
| `POST /auth/sign-in` | `auth.api.signInEmail` | none |
| `POST /auth/two-factor/totp` | `auth.api.verifyTOTP` | none |
| `POST /auth/two-factor/backup-code` | `auth.api.verifyBackupCode` | none |
| `POST /auth/sign-out` | `auth.api.signOut` | signed in |
| `GET /me` | `getContext()` | signed in, platform admin |
| `GET /overview` | `garageOverview`, `jobOverview`, `planOverview` (the `/admin` page) | signed in, platform admin |

`GET /me` returns `{ user: { id, name, email }, platform: { role, areas }, session: { expiresAt, absoluteExpiresAt } }`. The app shows only the areas in `platform.areas` and hides Super Admin buttons unless `role` is `super_admin`. The server still checks every call. **The app's client change:** it expects `{ user, role }` today and has to read `platform.role` and `platform.areas`.

### Phase 2: garages

| Method and path | Source | area / SA |
|---|---|---|
| `POST /garages/search` | `listGarages` (filters and query in the body), `garageStats`, `garageFilterOptions` | garages |
| `GET /garages/{id}` | `getGarageHeader`, `getGarageOverview` | garages |
| `GET /garages/{id}/subscription` | `getGarageSubscription`, `plansForConsole` | garages |
| `GET /garages/{id}/usage` | `getGarageUsage` | garages |
| `GET /garages/{id}/services` | `getGarageServices` | garages |
| `GET /garages/{id}/team` | `getGarageTeam`, `getGarageRoles` | garages |
| `POST /garages/{id}/approve` | `approveGarage` | garages |
| `POST /garages/{id}/status` | `setGarageStatus` (`{ status, reason }`) | garages |
| `POST /garages/{id}/plan` | `changeGaragePlan` | garages |
| `POST /garages/{id}/trial/extend` | `extendGarageTrial` | garages |
| `POST /garages/{id}/subscription/cancel` | `cancelGarageSubscription` | garages |
| `PATCH /garages/{id}` | `saveGarageDetails` | garages, SA |
| `PATCH /garages/{id}/members/{staffId}` | `saveGarageMember` | garages, SA |
| `PATCH /garages/{id}/branches/{branchId}` | `saveGarageBranch` | garages |

`getGarageTeam` returns staff emails and phones. The mobile DTO keeps name, role, status and email, and drops anything the team screen doesn't show.

### Phase 3: approvals

| Method and path | Source | area / SA |
|---|---|---|
| `GET /approvals?status=` | `listApprovals`, `approvalCounts` | approvals |
| `POST /approvals/{id}/approve` | `approveChangeRequestAction` | approvals |
| `POST /approvals/{id}/reject` | `rejectChangeRequestAction` (`{ reason }`) | approvals |

An approval whose current value changed after the request was filed is refused as `422` with `fieldErrors.stale` until the app sends `acknowledgeStale: true`, as the web's dialog asks the admin to tick a box first.

### Phase 4: plans

| Method and path | Source | area / SA |
|---|---|---|
| `GET /plans` | `listPlans` | plans |
| `GET /plans/access` | `planAccessData` | plans |
| `POST /plans/subscriptions/search` | `listSubscriptions`, `subscriptionTotals` | plans |
| `GET /plans/addons` | `listAddons` | plans |
| `POST /plans`, `PUT /plans/{id}` | `savePlanAction` (including `moveGarages` for the billing-cycle warning) | plans, SA |
| `PUT /plans/access` | `savePlanAccessAction` (including `acknowledge` for the access-impact warning) | plans, SA |
| `POST /plans/addons`, `PUT /plans/addons/{id}` | `saveAddonAction` | plans, SA |
| `DELETE /plans/{id}` | `deletePlanAction` | plans, SA |
| `DELETE /plans/addons/{id}` | `deleteAddonAction` | plans, SA |

Built (17 Dec 2026): `GET /plans` (with `sortOrder`, `addonIds` and `everUsed` for the edit form), the subscriptions search, and plan and add-on create, edit and delete. Still to build: `GET` and `PUT /plans/access`; add-ons come with `GET /plans`.

Changing a plan's billing cycle moves the garages paying by a cycle it no longer has. Until the app sends `moveGarages: true`, the save is refused with their names in `fieldErrors.moveGarages`, and nothing changes. CarVolf-API has its own copy of the plans service and needs this change ported before the app can use it.

### Phase 5: masters

One sub-tree per master area, each asserting its own area:

| Paths | Source | area |
|---|---|---|
| `GET /master/vehicles/stats`, `POST /master/vehicles/{makes,models,variants}/search`, `POST`/`PUT`/`DELETE …/{makes,models,variants}[/{id}]`, `GET /master/vehicles/options`, `PUT`/`DELETE /master/vehicles/options/{kind}/{id}` | `vehicle-queries`, `vehicle-actions`, `vehicle-option-*` | vehicle_master (options: SA) |
| Service Master paths: not to be built. Garages manage their own services since 24 Dec 2026 (Settings → Services) | — | service_master |
| `POST /master/locations/search` (one route, `kind`), `GET /master/locations/states` (picker), `POST`/`PUT`/`DELETE /master/locations/{states,cities}[/{id}]` (built) | `location-queries`, `location-actions` | locations (delete: SA) |
| `POST /master/parts/{categories,brands}/search`, `POST`/`PUT`/`DELETE …/{categories,brands}[/{id}]` | `parts-queries`, `parts-actions` | parts_master |

Deletes follow the † row in section 4. `resetGarageOverrides` (bulk, all garages) stays on the web until someone asks for it.

### Phase 6: garage features

| Method and path | Source | area / SA |
|---|---|---|
| `GET /features` | `featureMatrix` | features |
| `GET /features/garages/{garageId}` | `garageFeatures` | features |
| `POST /features/garages/{garageId}` (`{ moduleKeys, target, reason? }`) | `applyModuleStateAction` for one garage | features |
| `POST /features` (`{ allGarages: true, moduleKeys, target, reason? }`) | `applyModuleStateAction` for every garage | features |

`target` is `on`, `off` or `plan`; on and off need a reason (422 `fieldErrors.reason` without one). One garage and every garage are separate routes, and every garage needs `allGarages: true` in the body (400 otherwise), so a request that lost its garage id can't change every garage. `applyModuleStateAction` can change many garages in one call: the app shows the count the web shows and asks for confirmation before sending it.

### Phase 7: admin users

| Method and path | Source | area / SA |
|---|---|---|
| `POST /admins/search` | `listAdmins`, `adminStats` | admins |
| `GET /admins/options` | `adminFormOptions` (console roles only) | admins |
| `PATCH /admins/{id}` | `updateAdminAccess` (role, areas, console role; keeps the name and personal details) | admins, SA |
| `POST /admins/{id}/status` | `setAdminStatus` (`active` or `disabled`; disabling revokes their console sessions) | admins, SA |
| `POST /admins/{id}/reset-two-factor` | `resetAdminMfa` (`{ reason }`; never on one's own account) | admins, SA |

No invite or resend (section 5).

Built (17 Dec 2026). `updateAdmin` clears any personal detail it isn't sent, so the phone uses `updateAdminAccess`, which keeps them in the same transaction. The search also returns `platformRoleId` and `isSelf` for the app's edit sheet. It still leaves out whether two-step sign-in is set up (sign-in set-up stays off the phone); a reset for someone without it is refused.

### Phase 8: branding

| Method and path | Source | area / SA |
|---|---|---|
| `GET /branding` | `brandingForConsole`, `getBrandAssets` (URLs only) | branding |
| `PUT /branding` | `saveBranding` | branding |

About 70 routes in all, most of them three-line wrappers.

## 8. Audit and rate limits

### Audit

- **Business changes** keep the trail they have on the web: every action writes `activity_log` through `logPlatformActivity` in the same transaction as the change. `tests/guardrails/audit-coverage.test.ts` already fails on a writing action that doesn't. The API adds no write path, so it needs no new audit code for these.
- **Authentication** writes `security_event` through `recordSecurityEventSafely`, as the web does: `sign_in_failed`, `sign_in_throttled`, `mfa_challenge`, `mfa_failed`, `mfa_backup_code_used`, `sign_in` (`{ mfa }`), `sign_in_refused`, `sign_out`, `session_revoked`. The API adds `detail.client: "console_app"` (from the route, not from a header the caller controls), so the trail tells phone sign-ins from browser ones.
- **Every API write** (any non-GET that reaches an action) also writes `recordSecurityEventSafely({ event: "console_api_write", userId, headers, detail: { method, route, status, entityId } })`. The route is the pattern (`/garages/[id]/status`), never a body. `activity_log` says what changed; this row says it came from the phone, with which IP network and app version. It needs a new kind in `SECURITY_EVENTS` (`packages/authorization/src/security-event.ts`). `event` is a `text` column, so no migration is needed. This is open question 4.

### Rate limits

Better Auth's per-IP limits only cover HTTP requests to `/api/auth`. Server-side `auth.api` calls skip them (garage spike), so the API sets its own in `RATE_LIMITS`:

| Rule | Limit | Key |
|---|---|---|
| `consoleSignInIp` | 5 a minute | IP |
| `consoleMfaIp` | 10 per 10 minutes | IP |
| `signInAccount` (existing) | 10 per 15 minutes | hashed email, in the hook |
| Two-factor plugin | 5 tries per challenge; 5 wrong codes lock the account's code check for 15 minutes | challenge, account |
| `consoleApiUser` | 120 a minute | user |
| `inviteUser`, `exportUser` (existing) | unchanged; not reachable from the API in v1 | user |

All are stored in the `rate_limit` table, so they hold across serverless instances.

### CORS

None. A native app isn't subject to CORS. The API sends no `Access-Control-*` headers and answers no preflight, so a web page on another origin can't read its responses. Bearer-only means there's no ambient credential to abuse either.

## 9. Security checklist

- Every `route.ts` under `src/app/api/console/v1` uses `consoleRoute` or `publicConsoleRoute` (the latter for sign-in and the two code steps only). A guardrail test, like `tabs-row.test.ts`, fails otherwise, and also fails on a `consoleRoute` without an explicit `area`.
- No new permission paths: writes are existing actions with their existing `assertPlatform`. Reads are guarded by the wrapper.
- Cookies are refused and support mode is never entered. A trusted device is only ever the body's `deviceToken`, created only by an authenticator code (section 3).
- Tokens and challenges travel only in headers and bodies, never URLs, and are never logged (`scrub.ts`).
- Garage tokens fail here and console tokens fail in the garage app (section 2).
- `set-auth-token` is stripped from the browser auth route in the same commit that turns `bearer()` on.
- `docs/security/rbac-permission-matrix.md` gets a "Console mobile API" section in the change that adds the first route, as CLAUDE.md requires, and resolves the † rows in section 4.

## 10. Contract for the Kotlin app

Same plan as the garage API: zod schemas registered with `@asteasolutions/zod-to-openapi`, served as `GET /api/console/v1/openapi.json` (development only, or behind the flag), and a generated Ktor client and kotlinx.serialization types in the app's `shared` module. Until then the client is written by hand. CI checks that the committed `openapi.json` matches the schemas.

## 11. Testing

Modelled on `apps/volfconsole/tests/integration/platform-*.test.ts` (real Postgres via `TEST_DATABASE_URL`, `describe.skipIf(!url)`). Those tests mock `assertPlatform`, so they test the actions but not the wrapper's area check. The API needs three more layers:

1. **Wrapper and area unit tests** (`tests/unit/console-api-handler.test.ts`): 404 with the flag off and on the garage surface; 401 without bearer or with a cookie alone; 403 for `mustChangePassword`, `mustSetUpMfa`, no platform, wrong area, Admin on an SA route; error-to-status mapping; `no-store`.
2. **Route-to-area matrix test**: for each route, each method and a context per role (Super Admin; Admin with only that area; Admin with every area but that one; Admin with no areas), assert allow or deny against a table derived from RBAC matrix section 3. New routes are covered automatically by reading the route tree. This is the test that fails on the † rows until phase 4 fixes them.
3. **Real sign-in tests** (`tests/integration/console-api-auth.test.ts`), modelled on `apps/garage/tests/integration/security-mfa.test.ts`. They drive the real endpoints against a real `auth`:
   - password, then challenge, then TOTP: a token that opens `/me`;
   - backup code works once, and a second use is `invalid_code`;
   - wrong code is `invalid_code` and writes `mfa_failed` for the right user;
   - the per-challenge budget runs out (`challenge_expired`), then account lockout (`429 mfa_locked`);
   - an expired or reused challenge is refused;
   - an account without two-step sign-in gets `403 mfa_setup_required` and **no session row remains**;
   - garage staff without a console record: `forbidden`;
   - `trustDevice: true` with an authenticator code returns a `deviceToken`; with it the next password signs in without a code and renews it; the old token, a malformed one, a cookie carrying it, a backup code with `trustDevice` and `forgetTrustedDevices` all mean a code again;
   - a garage-app token is refused (401); a console token is refused by the garage `/api/v1/me`;
   - after `setAdminStatus(disabled)`, `resetAdminMfa` or a password change, the next call is 401;
   - a `cv_support` cookie on a bearer request doesn't enter support mode;
   - the browser auth route no longer exposes `set-auth-token`;
   - `security_event` rows carry `detail.client = "console_app"`.
4. **Per-area integration tests**: happy path, validation error (422 with `fieldErrors`), business refusal (409), unknown id (404), for one read and one write in each phase, reusing the existing fixtures.

`pnpm check` (typecheck, lint, test, design) passes before every merge.

## 12. Rollout and rollback

1. **Phase 0 (spike, 1–2 days, local only):** `bearer()` behind `CONSOLE_API_ENABLED` in both `auth.ts` copies, the `withoutSessionToken` auth route, the proxy exclusion, `consoleRoute`, and phase 1. Prove the two points marked "to confirm" in section 3, and that `loadContext`'s `"use cache: private"` stays per request for console tokens (as the garage spike found).
2. Point the debug build at `http://10.0.2.2:6001/api/console/v1`. Release builds keep showing "Not Connected Yet" until production serves the API.
3. Phases 2–8 one at a time, each after its area's phase 4 reconciliation, each with its RBAC matrix rows and tests.
4. **Production (option B).** Each step is done by a person, in this order:
   1. Merge the pull request. Merging to `main` releases both projects with the API still off: every `/api/console/v1` path answers 404 and `bearer()` stays off. Check that the web console sign-in still works and that `POST https://volfconsole.carvolf.com/api/console/v1/auth/sign-in` answers 404.
   2. Set the flag on the console project only, then redeploy it:
      `vercel env add CONSOLE_API_ENABLED --environment production --project volfconsole-carvolf --scope xcarvolf --value true --yes`, then redeploy: `vercel redeploy <latest production deployment URL> --scope xcarvolf --environment production`. A variable changes nothing until a new deployment is built: the running one keeps the value it was built with.
      **Never set it with `infrastructure/scripts/set-production-secrets.sh`.** That script replaces `BETTER_AUTH_SECRET`, which signs everyone out, and admins would have to set up two-step sign-in again, because their TOTP secrets are encrypted with keys derived from it. Never set the flag on `garage-carvolf`.
   3. Check: the sign-in path now answers `422` to an empty body, and the web console sign-in still works.
   4. A Super Admin signs in from a release build of the app: password, then code, then Garages. In `security_event`, the `sign_in` and `mfa_*` rows for that sign-in carry `detail.client = "console_app"`.
5. **Rollback:** `vercel env rm CONSOLE_API_ENABLED --environment production --project volfconsole-carvolf --scope xcarvolf --confirm-name CONSOLE_API_ENABLED`, then redeploy as above. Until the redeploy finishes the API stays on. Every route answers 404 and `bearer()` is off again. Bearer sessions that already exist stop working, because nothing accepts their tokens. Browser sessions are untouched: the browser auth route only loses a header it never used. Reverting the merge is the fallback if the code itself misbehaves while the flag is off.
6. **Monitoring:** Sentry for 5xx; the `api.request` log line per route; an alert on more than 2% 5xx over 15 minutes, and on `mfa_failed` or `sign_in_throttled` spikes with `client = console_app`.

## 13. Decisions (8 Dec 2026)

1. **Serving app:** `apps/garage` on the console surface (option B), so the app can reach production before phase 4.
2. **Session lifetime:** unchanged. 30 minutes idle, 12 hours absolute.
3. **Invites and password links:** off the phone (not asked again; section 5 stands).
4. **`console_api_write`:** added. Every API write records it, with the route pattern and status.
5. **Master deletes:** Super Admin only, as the matrix says (section 4), and never forced: the API refuses anything in use, and force delete stays on the web.
6. **Two-step set-up on the phone:** stays on the web.

First slice: sign-in with the code step, `/me`, `/overview`, and the garages list and detail, read only.

The questions as first asked:


1. **Serving app and production timing.** This design builds the API in `apps/volfconsole` (option A), so it reaches production only after ADR 0001 phase 4 moves the console project there. Is that acceptable, or does the app need production sooner, which means option B and building in `apps/garage` first?
2. **Session lifetime on the phone.** The phone keeps the console's 30 minutes idle and 12 hours absolute, so admins enter a code at least daily. Keep that, or define a separate, still-bounded mobile policy (for example 8 hours idle, 7 days absolute)? The second needs its own session tag and an RBAC matrix change.
3. **Invite and password links.** Leave invites, resends and owner temporary passwords off the phone entirely (this design), or allow them for Super Admins with the link shared straight to WhatsApp without being shown?
4. **`console_api_write` event.** Add the new `security_event` kind for every API write (this design), or rely on `activity_log` alone and accept that it can't tell phone changes from web ones?
5. **Master deletes.** Section 4 lists deletes that the matrix reserves for Super Admins but `apps/volfconsole` lets any Admin with the area run. Is the matrix right (fix the code in phase 4), or should the matrix change?
6. **Two-step set-up on the phone.** Out of v1. Should a first-time admin ever be able to set it up in the app (QR scanned by an authenticator on the same phone is awkward), or always on the web?
