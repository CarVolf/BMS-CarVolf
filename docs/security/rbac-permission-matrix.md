# RBAC permission matrix

Status: **approved 2026-12-01; being implemented (section 6).** Describes what the code does today (`apps/garage`,
which is the newest copy of the shared access code), and lists the gaps against the
Authentication & RBAC requirements. No authorization behaviour has been changed yet; the
implementation waits on approval of this matrix.

Sources of truth: `apps/garage/src/config/modules.ts` (modules, rights, platform areas),
`src/config/role-templates.ts` (garage roles), `src/lib/access.ts` (rules),
`src/server/auth/session.ts` (server guards), `src/server/auth/auth.ts` (sign-in policy).
The garage table below is generated from those files, not typed by hand.

## 1. Two authorization contexts

| | Garage context | Platform (VolfConsole) context |
|---|---|---|
| Who | Staff of a garage (`staff` row with a `role`) | CarVolf staff (`platform_admin` row) |
| Roles | Garage Admin, General Manager, Technician, Bodyshop Technician, Inventory Manager, CCO (plus roles a garage adds itself; garages onboarded before 16 Dec 2026 also keep their older system roles) | Super Admin, Admin |
| Unit of permission | module × right | platform area (+ Super-Admin-only operations) |
| Resource scope | One garage (`garageId` from the membership, never the request) and its branches | Platform-wide, limited to assigned areas |
| Page guard | `requireModule(module, right)` | `requirePlatform(area)` |
| Action guard | `assertCan(module, right)` | `assertPlatform(area, { superAdmin? })` |
| Audit | `logActivity` in the business transaction | `logPlatformActivity` |

There is no "Service" role, and none is proposed.

## 2. Garage roles

Effective access = **role rights ∩ modules the garage has** (plan modules, then per-garage
overrides, plus always-on modules; workflow steps Check-In / Inspections / QC only when the
garage switched them on). Anything not granted is denied (`can()` returns false; unknown
modules or rights in stored role JSON are dropped by `sanitizePermissions`).

Rights: **V** view · **C** create · **E** edit · **D** delete · **X** export · **S** settings · **—** none.
Release-1 screens only. Later-release modules (notifications, pick & drop, workshop, leads, documents, campaigns, feedback, membership, AI, activity logs) carry
the same template rights but have no screens yet.

| Module | Garage Admin | General Manager | Technician | Bodyshop Technician | Inventory Manager | CCO |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| Overview (`dashboard`) | VCEDXS | VCEX | — | — | — | V |
| Check-In (`check_in`) | VCEDXS | VCEX | — | — | — | VCE |
| Inspections (`inspections`) | VCEDXS | VCEX | VE | VE | — | VCE |
| Appointments (`appointments`) | VCEDXS | VCEX | — | — | — | VCE |
| Estimates (`estimates`) | VCEDXS | VCEX | — | — | — | VCE |
| Job Cards (`job_sheets`) | VCEDXS | VCEX | VE | VE | V | VC |
| Quality Control (`qc`) | VCEDXS | VCEX | — | — | — | — |
| Ready to Deliver (`delivery`) | VCEDXS | VCEX | — | — | — | VCE |
| RWR (`rwr`) | VCEDXS | VCEX | — | — | — | VCE |
| Completed Jobs (`completed`) | VCEDXS | VCEX | — | — | — | V |
| Vehicles (`vehicles`) | VCEDXS | VCEX | V | V | — | VCE |
| Customers (`customers`) | VCEDXS | VCEX | — | — | — | VCE |
| Invoices (`invoices`) | VCEDXS | VCEX | — | — | — | VCEX |
| Payments (`payments`) | VCEDXS | VCEX | — | — | — | VCEX |
| Inventory (`inventory`) | VCEDXS | VCEX | V | V | VCEDX | V |
| Reports (`reports`) | VCEDXS | VCEX | — | — | V | V |
| Garage Profile (`garage_profile`) | VCEDXS | V | — | — | — | — |
| Staff (`staff`) | VCEDXS | VCEX | — | — | — | — |
| Attendance (`attendance`) | VCEDXS | VCEX | — | — | — | — |
| Branches (`branches`) | VCEDXS | V | — | — | — | — |
| Settings (`settings`) | VCEDXS | V | — | — | — | — |
| Plan Details (`subscription`) | VCEDXS | V | — | — | — | — |

**Appointments is on trial** (`optIn` in `packages/config/src/modules.ts`): a plan that lists it doesn't switch it
on. It appears only for a garage where CarVolf turned it on in Garage Features. Accepting a registration from the
customer app needs `appointments/edit`, plus `customers/create` to add a new customer and `vehicles/create` to add
their vehicle. Linking gives that customer sight of the record's visits, so only staff do it; a matching email
or mobile number is shown as a hint, and the email itself isn't shown. Opening the visit still needs `check_in/create` or `job_sheets/create`. Customers are a
separate identity (`customer_account`) and never resolve to a staff `user`.

Feature switch `job_services` (Services) carries no role rights: it is on or off per garage, off by
default, and only a CarVolf Super Admin changes it (Garage Features; checked in
`features/platform/features/actions.ts → applyModuleStateAction`). What it opens, Settings →
Services, follows the Settings rights below.

### Customer API (built 31 Dec 2026, off, not released)

Car owners are a third identity, beside garage staff and console admins. They hold no role, right or
module, and no staff check (`assertCan`, `getContext`) ever sees one
(`docs/architecture/customer-api-v1.md` in CarVolf/API-CarVolf, where this code lives).

| Rule | Where |
|---|---|
| A customer token opens only `/api/customer/v1`, and a staff token never does: separate Better Auth instance, secret and tables | `server/customer/auth.ts`; every route is tried both ways in `tests/integration/customer-api.test.ts` |
| The verified email is the customer, proven by an emailed code or by Google. The mobile number is unchecked, may be shared, and never signs anyone in, finds an account or shows a record | `server/customer/identity.ts`, `google.ts`, `codes.ts`; `tests/guardrails/api-customer-routes.test.ts` |
| Until a name, a mobile number and consent are saved, only `/me` and sign-out answer | `server/api/customer-handler.ts → customerRoute` |
| Bearer only; cookies are never read or set | `server/api/customer-handler.ts`, `tests/guardrails/api-customer-routes.test.ts` |
| A customer reads and changes only their own account, vehicles, registrations and appointments. Someone else's id answers 404 | `features/customer-app` |
| A garage can be seen and booked only if it is trial or active, has Online Bookings and the `appointments` module on, and has an active branch. By id too | `features/customer-app/garages.ts → findBookable` |
| A customer can request and cancel. Only staff with `appointments/edit` confirm, decline or accept a registration | `features/appointments`, `features/customer-app/appointments.ts` |
| A mobile number or email the garage already has gives no access, and signing in links nothing. Customers never see garage records, `notes` or staff names | `features/customer-app/appointments.ts → own, view` |
| A service price leaves the server only while the garage has Service Prices on (Garage Profile, off by default) | `features/customer-app/garages.ts → serviceView` |
| Staff with `appointments/view` at the branch are notified of a request; those with it anywhere in the garage, of a registration | `features/notifications/notify.ts` |
| Off unless `CUSTOMER_API_ENABLED=true` | `env.ts` |

### Restricted actions (enforced in code beyond the table)

| Rule | Where |
|---|---|
| Changing someone's role needs **Staff S**; anyone but a Garage Admin can only assign (on add or edit), manage, or issue a login link for, a role whose rights are within their own (Staff S alone doesn't lift this, since 3 Dec 2026); nobody changes their own role or deactivates themselves | `features/staff/rules.ts → canManageRole`, `features/staff/actions.ts` |
| Giving a staff member a login needs **Staff S** | `createStaff`, `giveLoginAccess` |
| The customer list (Vehicles & Customers → Customers, `/customers`) and its CSV export are for CarVolf **Super Admins** only (since 17 Dec 2026), on top of **Customers V** / **X**. Garage roles, whatever their Customers rights, get no Customers tab or menu entry (the menu reads "Vehicles"), `/customers` sends them to `/vehicles` and the export answers 403. They still reach a customer through a vehicle's owner link (profile, edit, Add Vehicle), and customer pickers in forms are unchanged | `features/customers/visibility.ts → seesCustomerList`, `app/(garage)/customers/page.tsx`, `customers/export/route.ts`, `(garage)/layout.tsx` |
| Create Job Card with **New Owner** (the vehicle was sold) also needs **Vehicles E**, the same right as Change Owner on the vehicle page (since 17 Dec 2026). Without it the option is greyed out and the action refuses. Same Owner and Brought By need only **Job Cards C**; Brought By never changes the owner or the billed customer | `features/job-sheets/actions.ts → createServiceOrder`, `features/vehicles/ownership.ts → transferOwnership` |
| Create Estimate from a vehicle needs **Estimates C** (since 31 Dec 2026). It opens the visit too, without Check-In C or Job Cards C, as Create Job Card does with its own right; the vehicle search accepts any of the three. New Owner also needs **Vehicles E**, and Save & Send **Estimates E** | `features/estimates/actions.ts → createEstimateForVehicle`, `features/check-in/actions.ts → searchCheckInVehicles` |
| Every garage keeps at least one Garage Admin | role template + staff actions |
| Creating, editing or deleting roles (Settings → Roles; under Settings → Sync With CarVolf from 16 to 18 Dec 2026) needs **Staff S**. A role can be deleted only when no staff hold it. Default (system) roles can be deleted only by a Garage Admin (since 16 Dec 2026), and Garage Admin itself never; a deleted default can't be added back (since 18 Dec 2026, when Sync With CarVolf and its Add Missing Roles were removed) | `features/staff/role-actions.ts` |
| Deleting parts, one at a time or selected in the Parts Catalogue (at most 1,000 per action), needs **Inventory D**. Since 21 Dec 2026 a part with history (a stock movement, stock on hand, a purchase order line, or an estimate, job card or invoice line) is archived: hidden from the catalogue and every picker, with its ledger, purchase orders and document links kept. Only a part that never moved is deleted for good, and its row is kept in the activity log. Parts still to be issued on an open job card (reserved or waiting for stock) are kept. Restoring archived parts (Parts Catalogue → Archived, or the part's page) needs **Inventory D** too; a part whose number another live part now uses stays archived. From 9 to 21 Dec 2026 every delete was permanent and erased the ledger and purchase order lines | `features/inventory/parts/actions.ts → previewPartRemoval, deletePart, deleteParts, restoreParts` |
| Parts Catalogue → Import from CarVolf, picked parts or every part not yet in the catalogue, needs **Inventory C**. Imported parts become the garage's own; a part number the garage already has is skipped | `features/inventory/parts/import-actions.ts → importInventoryItems, importAllInventoryItems` |
| Stock moves only through `server/inventory/stock.ts` inside the business transaction | inventory, job cards, purchase orders |
| Track Inventory (off by default) is set only by a CarVolf **Super Admin** in the console's **Garage Features** area (Garage Features → Inventory, one garage at a time, with a reason); other console admins with Garage Features see it read-only. Since 18 Dec 2026 the garage has no switch for it, whatever its role, Garage Admin and Settings S included. Switching it re-syncs open job cards in the same transaction and is logged. While it's off nothing is reserved, issued or counted, Adjust Stock is refused, Stock Valuation is hidden, and parts are marked In Stock / Out of Stock by hand, which needs **Inventory E** | console `features/platform/features/actions.ts → setStockTrackingAction` (`assertPlatform("features", { superAdmin: true })`), `features/settings/stock-tracking.ts`, `features/inventory/parts/actions.ts → setPartAvailability`, `server/inventory/stock.ts` |
| Legal name, GSTIN and PAN are edited in Garage Profile → Edit Profile and need **Garage Profile E** (before 16 Dec 2026: Settings → Company, Settings E). A GSTIN or name change is filed for CarVolf approval, not saved directly. Garage alert choices (Settings → Alerts) are changed only by CarVolf in support mode, with **Settings S** | `features/garage-profile/actions.ts → updateGarageProfile`, `features/settings/actions.ts → saveAlertSettings` |
| Self-service attendance (own check-in/out, leave) for anyone in a garage with the Attendance module, whatever the role; anyone else's attendance needs Attendance rights | `lib/access.ts → hasSelfAttendance` |
| Exports need **X** on the module and are logged | `server/export.ts` |
| A report also needs **V** on the module it adds up: Sales and GST Summary need Invoices V, Collections Payments V, Stock Valuation Inventory V, Job Turnaround Job Cards V. Opening needs Reports V; CSV and print need Reports X (PERM-127) | `features/reports/reports.ts → canReport`, `/reports/[report]` page, export and print |
| Plan changes from the garage side need **Plan Details S** | `features/subscription` |
| A garage's brand colour (the staff app's primary colour) is set only by a CarVolf **Super Admin**, on the garage's console page (Overview → Brand Colour); the garage itself cannot set or clear it (since 16 Dec 2026; before that Garage Profile E could). Setting a colour needs the garage's subscription status to be `active` (not trialing, past due, cancelled or expired), checked in the action; going back to the default is always allowed. Changes are logged in the garage's history. `GET /api/v1/me` returns the colour only while the subscription is active (since 8 Dec 2026) | `features/platform/garages/brand-color-actions.ts → setGarageBrandColor`, `features/garage-profile/brand-color-store.ts` |
| A garage's services and their categories (Settings → Services) are the garage's own since 24 Dec 2026: adding, editing, turning on or off, deleting, and renaming or deleting a category need **Settings S** (Garage Admin by default) while Services is on for the garage. **Settings V** sees the list read-only. CarVolf support mode is refused, though it acts as a Garage Admin: CarVolf only turns Services on or off. A deleted service that an estimate, job card or invoice uses is archived, not removed. New garages start with none, and the copies CarVolf gave garages before are never listed or offered. Every change is in the garage's activity log. The parts that go with a service are set in the same form | `features/services/guard.ts → assertManageServices`, `features/services/actions.ts`, `features/services/scope.ts` |
| A purchase order can only be raised for one of the person's own branches | `features/inventory/purchase-orders/actions.ts` |
| Force close (Work Complete while parts are pending) needs **Job Cards S**, as Reopen does, and a reason, checked in the action and the service. Pending parts are issued anyway, so stock can go below zero; the reason goes on the visit timeline (`force_closed`), the stock ledger note and the activity log. Open requested service items still block it (since 8 Dec 2026) | `features/job-sheets/actions.ts → forceCloseSheet`, `workflow.ts → forceCompleteWork`, `server/inventory/stock.ts → issueShortStock` |
| Settings → Backups (since 9 Dec 2026): seeing backups, Back Up Now, the schedule and connecting or disconnecting Google Drive need **Settings S**; downloading a backup file and This Computer (saving the newest backup into a folder the browser picked) need **Settings X**; the encrypted file opens only on a CarVolf server; a readable Excel copy was offered until 21 Dec 2026 and is gone, so no garage data leaves CarVolf unencrypted through Backups; restoring needs **Settings D**, the person's own password and the typed garage code, and takes a safety backup first; deleting a backup (since 21 Dec 2026) needs **Settings D** after a confirmation naming the backup, removes CarVolf's copy and moves the Drive copy to the owner's Drive trash, is logged, and from the Drive list touches only a file the app tagged as a backup in that garage's own folder. Only Garage Admin holds these by default. CarVolf support mode can see the Backups tab but never changes, downloads, restores or deletes. A restore never writes staff, roles, branches, the plan or the activity log, so it can't give anyone access back. The Google Drive callback is bound to the garage and person who started it (signed state plus an httpOnly cookie) | `features/backup/actions.ts`, `api/backup/[id]/download`, `api/backup/google/callback`, `server/backup/restore.ts` |
| Adding, changing or removing parts on a job card (Job Cards **C**/**E**) keeps that job card's draft purchase order in step, without Inventory **C**: the system raises it at the job's branch with the default supplier. Placing, editing and receiving it, and Create PO on the job card, still need Inventory **C** | `features/job-sheets/job-card-po.ts`, `features/job-sheets/actions.ts → createPoForShortages` |

### Resource scope

- **Garage:** resolved from the signed-in user's `staff` membership; the `cv_garage` cookie only
  picks *which* of the user's memberships is active and is re-checked against them. Every query
  filters by that `garageId` (`inGarage` / `liveInGarage`).
- **Branch:** staff with branch assignments see only those branches; **Garage Admins and staff
  with no assignments see every branch** (see gap G7).
  Branch assignments limit what staff see; changes are not yet limited by branch, except purchase
  orders (finding F-05 in `security-audit-report.md`).

## 3. Platform roles (VolfConsole)

| Area (`PLATFORM_AREAS`) | Super Admin | Admin (area assigned) | Super Admin only within the area |
|---|:-:|:-:|---|
| Garages | ✓ | ✓ | edit garage details (profile, legal name, GSTIN, PAN, primary address; enforced since 3 Dec 2026), set or reset the garage's brand colour (since 16 Dec 2026), set owner temporary password, add/edit garage members, archive / restore / erase a garage |
| Pending Approvals | ✓ | ✓ | — |
| Plans | ✓ | view | every change: save/delete plan, add-ons, plan access |
| Garage Features | ✓ | ✓ | Services (`job_services`) on or off, for one garage or all, and its Reset to Plan (since 24 Dec 2026; Track Inventory has its own row above) |
| Vehicle Master | ✓ | ✓ | delete make/model/variant (force delete); Delete All on makes, models, variants and each option list (options in use stay); add, edit and delete fuel types, transmissions and segments (Options tabs, since 3 Dec 2026; an option in use can't be deleted by anyone) |
| Facility Master (area key `service_master`; Service Master and Plan Services were removed on 24 Dec 2026, garages manage their own services) | ✓ | view | add, edit, import and delete facilities; Delete All facilities |
| Locations | ✓ | ✓ | delete state/city; Delete All states and cities (states on invoices stay) |
| Parts Master (Inventory Master sidebar entry) | ✓ | ✓ | delete brand/category; Delete All part categories, brands or Inventory Master items |
| Admin Users | ✓ | view | invite, resend invite, update, enable/disable admins |
| Branding (Settings → Platform Branding since 22 Dec 2026) | ✓ | ✓ (text) | upload/remove brand assets |
| Console settings (payment methods, tax/document/alert defaults, console roles, test email) | ✓ | ✗ | all |
| Receiving account (Payments → Receiving Account) and Payments: request, confirm, reject, cancel (since 22 Dec 2026) | ✓ | ✗ | all |
| "Open Garage" (support mode); needs the garage's one-time support code (since 9 Dec 2026) | ✓ | ✗ | all |
| Vehicles & Customers (`/admin/directory`): every garage's vehicles and customers, read-only (since 21 Dec 2026; off unless `CONSOLE_DIRECTORY_ENABLED=true`); opens directly, each view logged | ✓ | ✗ | all |

Master imports (since 8 Dec 2026): the Import button on a master list takes a CSV or Excel file and
adds or updates rows with the same right as adding and editing that list, checked on the server
(fuel types, transmissions, segments and facilities: Super Admin only, as for their Add). An import
never deletes or renames; any row with an error stops the whole import. Download Current List
(`/admin/master/export/<kind>`) needs only the list's area, like the other console exports.
The Inventory Master template (since 16 Dec 2026, `/admin/master/inventory/template`, an .xlsx with
Category and Brand dropdowns from the Parts Master) is Super Admin only, checked in the route handler;
it is rate-limited and logged like an export. Importing the filled template keeps the Import button's
right (Parts Master area), and every Category and Brand is checked against the database on import.

An Admin with no areas assigned can open nothing (deny by default). Super Admins get every area
automatically.

**Admins with the Garages area can today, without Super Admin:** approve a garage, change its
status (including **suspend**), change its plan, extend a trial, cancel a subscription, resend
the owner invite (and see the set-password link it makes: finding F-06) and edit branches. See gap G9.

## 4. Requirements check

| # | Requirement | Today | Status |
|---|---|---|---|
| 1 | Separate login routes, auth policies, cookies, contexts | One Better Auth config and one `/login` route in both apps; separation is by host (`APP_SURFACE`) and a post-password refusal hook. Same cookie name, same `user`/`session` tables; one `AppContext` type carries both `garage` and `platform` | **Gap G1** |
| 2 | Garage user never gets Console access | Console refuses sign-in without an active `platform_admin` row; console guards re-check every request | Met in production (`APP_SURFACE=console`); local `all` mode mixes both |
| 3 | Console admin never gets Garage access automatically | Garage app refuses platform accounts. Super Admins can enter a garage through "Open Garage" support mode | **Gap G2**: support mode needs short-lived, single-garage, audited grants |
| 4 | Same person in both apps only by explicit provisioning in each | Impossible today: one `user` row; a `platform_admin` row makes the garage app refuse that account | **Gap G3** |
| 5 | Many users per garage with own credentials and roles | `staff` + `role` per garage, one login each | Met |
| 6 | Invitations, activation, recovery, suspension, revocation | Staff and admin invites with set-password links; staff/admin disable; garage suspend. Self-service password reset (Forgot Password, own token flow; Better Auth's reset routes stay disabled) is built and on only while email is configured (`authentication-security.md`); `requireEmailVerification: false` until an email provider is live. Session revocation on password change and garage lifecycle; on staff/admin disable not yet verified | **Gap G4, G5** |
| 7 | Role and resource checks on every protected server operation | 49 of 52 server-action files call a guard; the other 3 are public token flows (unsubscribe, public rating, set-password) | Met; the 3 public flows to re-review (G8) |
| 8 | Garage permissions scoped to garage and branch memberships | Garage: yes. Branch: unassigned staff see all branches | **Gap G7** |
| 9 | Console permissions scoped to assigned responsibilities | Areas per Admin; Super-Admin-only operations | Met, with G9 |
| 10 | Deny by default | `can()`, `sanitizePermissions`, empty areas = nothing | Met, except G7 |
| 11 | No elevation through modified requests | Garage and role resolved server-side; role assignment bounded by actor's rights; no self role change | Met (add tests, G10) |
| 12 | Audit sensitive auth, permission and admin changes | `logActivity` / `logPlatformActivity` on staff, roles, garages, plans, admins | Partial: sign-in, sign-out, failed sign-in and session revocation are not audited (**G6**) |
| — | MFA for Super Admins and Admins (CarVolf.md §4) | Not implemented | **Gap G11** |

## 5. Proposed changes (for approval)

| Gap | Proposal | Risk |
|---|---|---|
| G1 | Two auth instances from one shared factory in `@bms-carvolf/auth`: different `basePath`, cookie prefix (`cvg` / `cvc`), secret (`GARAGE_AUTH_SECRET` / `CONSOLE_AUTH_SECRET`), session lifetime (console: 12 h absolute, 30 min idle; garage: unchanged 7 days). Split `AppContext` into `GarageContext` and `PlatformContext` packages so neither app can import the other's guards | Signs everyone out once at release; needs new env vars in Vercel (the user sets them) |
| G2 | Replace the `cv_support` cookie with a `support_grant` row: one garage, reason required, 60-minute expiry, revocable, logged on open and close; garage app reads it with the garage role "CarVolf Support" (existing) | Changes the "Open Garage" flow; ties in with `SUPPORT_HANDOVER_READY` |
| G3 | Keep one `user` table, but make access per context explicit: a garage sign-in needs an active `staff` membership, a console sign-in an active `platform_admin` row; drop the rule that a platform row blocks garage sign-in. Separate sessions (G1) mean holding both never merges them | Schema unchanged; behaviour change for anyone who is both |
| G4 | Password recovery and email verification on, once Resend is configured (user task) | Depends on `RESEND_API_KEY` |
| G5 | Disabling a staff member or admin, suspending a garage and changing a role revoke that user's sessions in that context, in the same transaction | Low |
| G6 | Audit sign-in success/failure, sign-out, revocation, MFA events (no passwords, tokens or full IPs) | Low; table growth |
| G7 | Decide: should staff with no branch assignment see **no** branch (deny by default) or **every** branch (today)? | Product decision; changing it hides data from existing users |
| G8 | Re-review the three public server actions for token expiry, single use and rate limits | Low |
| G9 | Decide: should suspending a garage, changing its plan and cancelling a subscription become Super-Admin-only? | Product decision |
| G10 | Tests for the 12 mandatory security cases in CarVolf.md §13 that are not yet covered | None |
| G11 | MFA (TOTP via Better Auth `twoFactor` plugin, already part of the installed library) required for every console account, enforced at sign-in and by `requirePlatform` | Every admin enrols once |

## 6. Implementation log

G7 (branch default) and G9 (which console garage operations are Super-Admin-only) await a product
decision; both keep today's behaviour.

### G1: separate sessions (done, 2026-12-01)

Policy: `packages/authorization/src/session-policy.ts` (tested). Applied in each app's
`src/server/auth/auth.ts`, `session.ts` and `proxy.ts`.

| | Garage | VolfConsole | Local development (`APP_SURFACE=all`) |
|---|---|---|---|
| Session cookie | `__Secure-cvbms-garage.session_token` | `__Secure-cvbms-console.session_token` | `cvbms-local.session_token` |
| Signing key | HMAC of `BETTER_AUTH_SECRET` for `garage` | HMAC of `BETTER_AUTH_SECRET` for `console` | for `local` |
| Lifetime | 7 days, refreshed daily | 30 minutes idle, 12 hours at most | as garage |
| Cookie cache | 5 minutes (Better Auth only) | off | 5 minutes |
| Accepts sessions made by | garage only | console only | any (one server plays both apps) |

- Every session row records the app that made it (`session.app`, migration 0025). `getContext`
  reads the row on every request, in the same database round trip as the rest of the context, so a
  revoked session (deleted row) stops working on its next request, whatever the cookie cache says.
- Cookies stay host-only (no parent-domain sharing), HttpOnly, SameSite=Lax, and Secure with the
  `__Secure-` prefix in production.
- **At release, everyone is signed out once:** the cookie names and signing keys change, and
  sessions from before the change carry no app tag, so they are refused.
- Gate-pass OTP hashes and unsubscribe links keep signing with the raw `BETTER_AUTH_SECRET`
  (made in one app, checked in the other); invite tokens are unkeyed SHA-256 and unaffected.

### G3: access to each app is provisioned separately (done, 2026-12-01)

| | Garage app | VolfConsole |
|---|---|---|
| Sign-in needs | an active staff record in a garage that isn't deleted | an active console admin record |
| Context loads | garage memberships, role, branches; **never** console roles | console role and areas; **never** garage memberships (a garage only through support mode) |
| Refusal text | "This account has no garage access. Ask your Garage Admin to add you as staff." (same for a console admin, so it reveals nothing) | "This page is for CarVolf staff. Sign in at your garage's CarVolf Garage page." |

- The old rule "a console admin can't sign in to the garage app" is gone: someone provisioned in
  both signs in to each app separately, with separate sessions, and neither grants the other.
- Rule: `signInRefusal` in `packages/authorization/src/surface.ts` (unit tests). Enforcement:
  the sign-in hook in `auth.ts` and `getContext` in `session.ts`.
- Integration test `apps/garage/tests/integration/security-app-boundary.test.ts` covers mandatory
  cases 1, 2, 9, 10 and 11 against a real database. A mutation check (removing the session app-tag
  check) makes two of its tests fail.
- On the console, My Profile treats the person as a console account: the mobile is optional there,
  and clearing it leaves the number on their garage staff record.

### G5: sessions end when access is taken away (done, 2026-12-01)

`src/server/auth/revoke.ts` (both apps), run inside the same transaction as the change:

| Change | Sessions ended |
|---|---|
| Garage app: deactivate or delete a staff member | Their garage-app sessions, unless they still work at another usable garage |
| Console: disable a garage member | Same as above (before: every session, console included) |
| Console: deactivate, suspend or archive a garage | Garage-app sessions of everyone there with no other usable garage |
| Console: disable a console admin | Their console sessions; a garage session stays |
| Console: set an owner's temporary password | Every session, both apps (unchanged: a credential change) |
| Role or permission change | None needed: `getContext` re-reads role, areas and statuses on every request |

Tests: `apps/garage/tests/integration/security-revocation.test.ts` (mandatory cases 8 and 9); a
mutation check (removing the staff revocation call) makes it fail.

### G6: authentication audit trail (done, 2026-12-01)

Table `security_event` (migration 0026), written by each app's `src/server/auth/security-events.ts`.
Separate from `activity_log`, which is per garage and shown in the app.

| Event | When | Stored with it |
|---|---|---|
| `sign_in` | Password accepted and the app allowed the account | user |
| `sign_in_failed` | Wrong password or unknown address (recorded the same way) | user when the address has an account, otherwise a keyed hash of the address |
| `sign_in_refused` | Password right, but no access to this app (G3) | user, app |
| `sign_in_throttled` | Per-account sign-in limit hit | user or address hash |
| `sign_out` | Signed out | user |
| `session_revoked` | Access removed (G5), "sign out other devices" | user, actor, app, reason, sessions ended |
| `password_changed` | Own change, temporary password replaced, or an admin set one | user, actor, sessions ended |

- Every row has the app, the IP's network only (`/24` IPv4, `/48` IPv6) and a short browser string.
  Never a password, token, cookie, session id or raw email (asserted in tests).
- Sign-in and sign-out events never block the person if the write fails (logged as
  `security_event.write_failed`); revocation and password events are written in the same
  transaction as the change, so neither happens without the other.
- Tests: `apps/garage/tests/integration/security-auth-events.test.ts` (real Better Auth sign-in)
  and the event assertions in `security-revocation.test.ts`.
- Not yet: a screen to read the trail, and a retention rule. Until then, query the table directly.

### G11: two-step sign-in for console accounts (done, 2026-12-02)

Local testing: `DEV_SKIP_MFA=true` in `apps/volfconsole/.env.local` signs in without the code, only under `next dev` (`sessionPolicy`). Builds ignore it, and both apps' `env.ts` refuse it in production.

Better Auth's `twoFactor` plugin (TOTP + backup codes), enabled only where the session policy says
`mfa: "required"`: VolfConsole. The garage app does not load the plugin and stays password-only,
even for someone who also has a console account (each app encrypts the TOTP secret with its own
key, so the garage app could not check a console code anyway).

| | Behaviour |
|---|---|
| Sign-in, set up | Password, then a 6-digit authenticator code or a backup code. No session exists until the code is accepted; the console's access rule (G3) is checked then. |
| Sign-in, not set up | Password gives a session that opens only `/two-factor` (set-up); every other page redirects there and every action refuses, like the temporary-password gate. |
| Set-up | Password again, scan the QR code (or type the key), confirm with a first code, then the 10 one-time backup codes are shown once (copy or download). |
| Turning it off | Refused (`/two-factor/disable` returns 403 on the console). |
| "Trust this device" | Optional checkbox on the code step (added 2026-12-02, user decision). Ticked, that browser skips the code for 30 days, renewed at each sign-in there; the password is still needed and the access rule (G3) still runs, so a disabled admin is refused. Disabling the admin, resetting their two-step sign-in, or any password change forgets all their trusted devices (`forgetTrustedDevices`, `src/server/auth/revoke.ts`). |
| Wrong codes | 5 wrong codes lock the code check for 15 minutes. |
| Audit (`security_event`) | `mfa_challenge`, `mfa_failed` (attributed to the account mid sign-in), `mfa_enrolled`, `mfa_backup_code_used`, `mfa_backup_codes_regenerated`, `mfa_device_trusted`, then `sign_in` with `{ mfa: "totp" | "backup_code" | "trusted_device" }`. |

- Schema: `user.two_factor_enabled`, table `two_factor` (migration 0027, additive). The TOTP secret
  and backup codes are stored encrypted (asserted in tests).
- Tests: `apps/garage/tests/integration/security-mfa.test.ts` drives the real endpoints (enrol,
  challenge, wrong code, backup code reuse, disable refused, trusted device skip and its revocation);
  `security-app-boundary.test.ts` covers the set-up gate. Checked in the browser end to end on a
  throwaway console (set-up, gate, code step, wrong code, success), then removed.
- **Rollout:** every existing console admin is sent to set-up at their first sign-in after release.
- **Lost phone, no backup codes:** Admin Users → row menu → Reset Two-Step Sign-In (added
  2026-12-02). Super Admins only, never on their own account, reason required. Clears the
  authenticator and backup codes, signs them out of the console (a garage session stays), and their
  next sign-in opens only set-up. Logged in the console activity log and as `mfa_reset` in
  `security_event`. Admin Users shows whether each active admin has two-step sign-in on. Tested in
  `security-revocation.test.ts` and checked in the browser.

### Login limits on both apps (2026-12-18)

Every limit is stored in the `rate_limit` table, so it holds across Vercel's serverless instances.
Browser sign-ins reach Better Auth in CarVolf-API through the web apps' `/api/*` rewrite (the
console's own `/api/auth` route locally); the same `auth.ts` runs in both places.

| Step | Per IP | Per account |
|---|---|---|
| Password (`/sign-in/email`) | 5 a minute (Better Auth `customRules`) | 10 in 15 minutes, every attempt counted, right password included (`signInAccount`, before hook); logged as `sign_in_throttled` |
| Two-step code (`/two-factor/verify-totp`, `/two-factor/verify-backup-code`) | 10 in 10 minutes (`signInCodeIp`; added 2026-12-18, replacing the plugin's 3 per 10 seconds) | 5 wrong codes in a row lock the code check for 15 minutes (plugin `accountLockout`); 5 tries per challenge |

- Every refusal is a 429 with a `Retry-After` header and a message that says how long to wait
  ("Too many sign-in attempts. Try again in 40 seconds."). Better Auth's own per-IP refusals are
  reworded by `explainAuthRateLimit` in the auth route; the code lock is refused by the before hook
  with the time left (`refuseWhileCodeLocked`), since the plugin's message has none. The console
  app's API reports that time too (`mfa_locked`).
- The sign-in form shows the server's message on both steps; five wrong codes on one challenge send
  the person back to the password.
- Tests: `security-login-limit.test.ts` in `apps/garage` and `apps/volfconsole`, and
  `apps/api-carvolf/tests/integration/login-limit.test.ts` through the real auth route on both surfaces.
- **Open:** whether CarVolf-API sees the browser's IP or Vercel's proxy address through the rewrite
  is not yet verified (`docs/deployment/api-carvolf-on-vercel.md`). If it is the proxy's, the per-IP
  limits are shared by every browser on that app; the per-account limits do not depend on it.

### G2: audited support grants for "Open Garage" (done, 2026-12-02)

Support mode is now a row in `support_grant` (migration 0028), not a garage id in a cookie.

| | Before | Now |
|---|---|---|
| Cookie `cv_support` holds | the garage id | the grant id only |
| Checked on each request | admin is a Super Admin | grant belongs to this signed-in Super Admin, has not ended, `expires_at > now()` (database clock), garage not archived; admin still a Super Admin |
| Reason | none | required (5–500 characters), kept on the grant and in the garage's activity log |
| Lasts | until the browser closes | 60 minutes (`SUPPORT_GRANT_MINUTES`); the banner shows the end time |
| Ends on | Exit | Exit (`exited`), opening another garage (`replaced`), the admin being disabled (`admin_disabled`), or expiry |
| Audit | activity log on open and exit | activity log with reason and grant id, plus `support_opened` / `support_closed` in `security_event` |

- Unchanged: only Super Admins can open a garage; inside it they act with that garage's Garage Admin
  role as "CarVolf Support", and every change is logged with that actor.
- Tests: `platform-garages.test.ts` (old-style cookie, other admin's grant, expired, ended, reason
  required, replaced, exit). A mutation check (dropping the grant-owner condition) makes it fail.
  Checked in the browser on a throwaway garage app: reason dialog, banner end time, Exit, and access
  ending at expiry with the cookie still present.
- Expiry is not written back to the row (`end_reason` stays empty and `expires_at` is in the past);
  it is enforced on every request.
- **Support code (since 9 Dec 2026):** Open Garage also needs a one-time 6-digit code that the
  garage's own admin issues in Settings → Support Access (**Settings S**, refused in support mode so
  support can't issue themselves the next code). Table `support_access_code` (migration 0042) keeps
  only an HMAC of the code bound to its row id. One live code per garage (a new one revokes the
  old), single use, 15 minutes (`SUPPORT_CODE_MINUTES`, database clock), locked after 5 wrong tries
  (`SUPPORT_CODE_MAX_ATTEMPTS`), plus a per-admin rate limit. The code row is locked while it is
  checked, and a used code is linked to the grant it opened. Events: `support_code_issued`,
  `support_code_failed` (reason `none`, `wrong`, `locked` or `expired`); issuing is also in the
  garage's activity log. Tests: `platform-garages.test.ts` → support code. There is no break-glass:
  if nobody at the garage can sign in, reset their admin's password from the console first.
- **Still not built:** the hand-over from the standalone VolfConsole to the garage app
  (`SUPPORT_HANDOVER_READY = false` in `apps/volfconsole`). Production support mode runs where the
  console and garage screens share one deployment. The grant table is the basis for the hand-over:
  the console would create the grant and pass a one-time token to the garage app.

### Customer directory (built 21 Dec 2026, on in production since 24 Dec 2026)

The console's Vehicles & Customers (the directory, `/admin/directory`) lists the vehicles and customers every garage added, for Super Admins. It
reads across garages **without the garage's support code**, so it is off unless
`CONSOLE_DIRECTORY_ENABLED=true`, and production needed a DPDP and privacy-policy review first. The
owner confirmed that sign-off on 24 Dec 2026, and the switch was turned on for Production on
`volfconsole-carvolf` only. To turn it off, set it to `false` and redeploy the console.

| | Rule | Where |
|---|---|---|
| Who | Super Admins only: the menu entry, the pages (`requireDirectoryPage`) and every query (`assertDirectoryAccess` → `assertPlatform(…, { superAdmin: true })`). Admins are sent back to `/admin` | `features/platform/directory/access.ts` |
| Access | Opens directly, with no reason and no time limit (owner decision, 22 Dec 2026; until then a reason opened it for 60 minutes). `directory_grant` (migration 0052) is no longer written and keeps the earlier records | `directory/access.ts` |
| Lists | Customers and Vehicles, at most 50 rows a page, no export. Mobile numbers are masked on the server (`98•••••007`); customers show their newest 3 linked vehicles (registration, make and model; since 22 Dec 2026) and how many more; vehicles show the owner's name only. Archived garages and deleted records are left out | `directory/queries.ts`, `directory/schemas.ts` |
| Profile | Read-only: full contact details, vehicles, last 20 visits. Changes still need Open Garage and the garage's code | `app/admin/directory/customers/[id]` |
| Audit | `directory_viewed` for every list page (view, page, garage filter, whether a search was typed, row count; never the search text) and every profile. Each profile view is also written to that garage's activity log ("CarVolf viewed customer CU-…"), so the garage can see it | `security_event`, `activity_log` |

Tests: `tests/integration/console-directory.test.ts` (masked lists, every view logged without the
search text, the garage's activity log on a profile view, an Admin and a signed-out visitor
refused), `tests/unit/console-directory.test.ts` (masking, every query checks for a Super Admin and
logs), `e2e/flows/console-directory.spec.ts` (the screens end to end; an Admin gets no menu entry
and is sent back).

### Payments to CarVolf (22 Dec 2026)

| | Rule | Where |
|---|---|---|
| Receiving account | Super Admin only. Shown to anyone with a payment link; the account number is masked in the activity log and on payment records | `features/platform/payments/actions.ts → saveReceivingAccount` |
| Confirm, reject, cancel, request | Super Admin only, logged (in the garage's history too when a garage pays) | `payments/actions.ts`, `service.ts` |
| Pay for a plan request | **Plan Details S**, own garage only; the amount is the plan's price on the server | `payments/garage-actions.ts → payForPlanRequest` |
| Payment page | No sign-in: a random 24-byte token, limits per IP and per link. Never shows the payer's name or phone. A submitted reference is a claim and unlocks nothing | `payments/public-actions.ts`, `app/pay/[token]/page.tsx` |

Approving a plan request that has a confirmed payment for the same plan and cycle starts a full paid
period, even during a trial (`subscriptions.ts → changePlan`, `paid`). Unpaid approvals keep the trial.

Customers' payments for a garage's own repair invoices are not collected here: CarVolf taking money on
a garage's behalf may fall under RBI's payment aggregator rules (`api-platform-database.md` §4.8).

### Product lines (Garage, Inventory and Detailing Studio)

Each garage has product lines (`garage_product`), and a branch inherits them unless it has its own list
(`branch_product`). They only narrow access: a module opens when the plan and overrides allow it, the
active branch has one of the module's product lines (`MODULE_PRODUCTS` in `packages/config/src/products.ts`;
shared modules need none) and the role has the right. A garage starts with the lines chosen in Add Garage,
both unless a Super Admin changes them.

| Action | Who | Enforced by |
|---|---|---|
| Choose a new garage's product lines in Add Garage | Super Admin only; other admins' garages get both | `provisionGarage` refuses anything but the defaults from other admins; logged with the garage's creation |
| Turn a product line on or off for a garage | Super Admin only, with a reason | `changeBusinessProduct`: `assertPlatform("features", { superAdmin: true })`; logged |
| Give a garage Detailing Studio | Nobody yet: held back until CarVolf-API supports it. Then Super Admin only; it also turns on Services | `ASSIGNABLE_PRODUCT_KEYS`; `turnOnServices` in `setBusinessProduct` and `provisionGarage` |
| Set a car's size, add or remove condition photos | Job Cards edit, while the card is open | `setCarSize`, `addConditionPhoto`, `removeInspectionPoint`: `assertCan("job_sheets", "edit")`, `lockSheet`; logged |
| Choose a branch's product lines | Garage Admin with branches:settings; never in support mode; only lines the garage has | `changeBranchProducts`: `assertCan("branches", "settings")`, role check in `setBranchProducts`; logged |
| Turn off a line that has records | Nobody | `assertUnused` |

Database triggers (migration 0056) refuse job, part, supplier, purchase order and stock writes for a line
that is off. Details: `docs/architecture/product-lines.md`. Tests: `products.test.ts` in
`packages/authorization/test`, `packages/config/test` and `apps/garage/tests/integration`.

### Cross-garage service history (21 Dec 2026, not released)

A vehicle row belongs to one garage, so a car serviced at two garages is two rows with one
registration key. Service history joins them by that key and shows every garage's visits. It
reads across garages without the other garage's consent or support code; the owner's privacy
notice should say so before release (the same DPDP question as the Customer directory above).

| | Rule | Where |
|---|---|---|
| Garage | Vehicle page → Service History, with **Vehicles V** on a live vehicle of the person's own garage (no new right). Shows every garage's visits on that registration: garage name, job ID, date, odometer, complaint, stage and parts used with quantities. Never another garage's owner, phone, billed customer or amounts. At most 50 visits | `features/vehicles/history.ts → getVehicleServiceHistory`, `app/(garage)/vehicles/[id]/page.tsx` |
| Public (QR) | `/v/[token]`, no sign-in, same per-IP limit as before. Free: the vehicle, next service and the last visit at any garage (date, garage, job ID, odometer, complaint, services). The earlier visits and parts are counted, not shown; they are the paid full history (₹149 including GST). Buying it is offered only while CarVolf has a receiving account set | `features/vehicles/history.ts → getPublicVehicle`, `app/v/[token]/page.tsx` |
| Buyer | `/pay/[token]`, no sign-in: the full history opens only on the buyer's own payment link, only after a Super Admin confirms the payment, and only up to the day it was confirmed. Whoever holds that link can read it. The sticker's token never opens it | `features/platform/payments/queries.ts → getPayPage` |
| Left out | Cancelled visits, deleted vehicles, archived garages | `history.ts → onRegistration` |

**Setting a receiving account switches this sale on**, so the privacy sign-off above is needed first.

Lookup by registration across garages uses `vehicle_registration_key_idx` (migration 0053).

### G8: review of the public server actions (done, 2026-12-02)

The three server actions anyone can call without signing in, reviewed for token strength, expiry,
single use, rate limits, input checks and what their answers reveal.

| Action | Token | Expiry | Single use | Rate limit | Finding | Action taken |
|---|---|---|---|---|---|---|
| `setPasswordFromInvite` (invite / reset link) | 256-bit random, only its SHA-256 stored | 72 h | atomic `DELETE … RETURNING` | 10 / 15 min per IP, 5 / 15 min per person | **Medium:** consumed the link, then saved the password and ended sessions in separate steps; a failure in between lost the link without setting a password. Not in the audit trail. No tests. | One transaction for all of it; `password_changed` in `security_event`; tests for wrong/expired/reused token, two simultaneous submissions, the per-person limit and the session sign-out (`security-set-password.test.ts`) |
| `resetPasswordFromLink` / `requestPasswordReset` (Forgot Password, added 2026-12-21) | 256-bit random, only its SHA-256 stored, identifier apart from invites | 30 min | atomic `DELETE … RETURNING`; a new request replaces the old link | requests 5 / 15 min per IP and 3 / hour per address hash; resets 10 / 15 min per IP, 5 / 15 min per person | Same answer for every address; lookup and email after the response; link origin from config, not Host | Tests: `security-password-reset.test.ts` |
| `submitRating` (customer rating link) | 144-bit random | none | one rating per visit, under a row lock | 20 / 15 min per IP, 5 / 15 min per link | **Low:** links never expire; the last-4-digits check allows ~480 guesses a day per link (the 144-bit token must be known first) | Recorded, not changed (product decision: e.g. expire after 30 days, lock a link after 10 wrong answers) |
| `unsubscribeGarage` (offer email link) | HMAC-SHA256 of the garage id, 192 bits, constant-time compare | none (normal for unsubscribe links) | idempotent | 20 / 15 min per IP | **Medium, operational:** made by the console, checked by the garage app, both keyed with `BETTER_AUTH_SECRET`; if the two deployments hold different values, every link fails | New optional `LINK_SIGNING_SECRET` (same value in both deployments); falls back to `BETTER_AUTH_SECRET`, so links already sent keep working (`unsubscribe-signing.test.ts`) |

Also noted, not changed:

- **Low:** deactivating or deleting a garage staff member doesn't cancel a pending invite link, so
  they can still set a password within 72 hours. It gives no access: sign-in needs an active staff
  record (G3). Cancelling it safely needs care, because one invite link per person is shared by
  garage and console invites.
- Public pages outside this review (vehicle QR `/v/…`, rating page `/r/…`) read by unguessable
  token and show no money or full contact details; worth the same review when touched.

### Security audit fixes (3 Dec 2026)

Full audit: `security-audit-report.md`; changes and tests: `security-remediation-report.md`.

| Finding | Change |
|---|---|
| F-01 | `canManageRole`: only a Garage Admin skips "role within your own rights"; the staff settings right no longer does. Applies to add, edit, deactivate, delete and Give Login Access |
| F-02 | Editing someone's role checks the new role against your rights (it checked only their current one) |
| F-10 | Deactivating through the edit form refuses yourself and ends the person's sessions, like Deactivate |
| F-04 | Edit garage details on the console: Super Admin only, as §3 already stated |
| F-05 (part) | Purchase orders only for your own branches |

Built-in roles behave as before (only Garage Admin holds Staff S in the templates). Tests:
`security-role-escalation.test.ts`, `platform-garages.test.ts`, `security-cross-tenant.test.ts`, each
seen failing with its fix removed.

Second pass, after the owner's decisions (3 Dec 2026):

| Finding | Change |
|---|---|
| F-05 | Changes to job cards, work orders and invoices (and everything that loads them: check-in, estimates, inspections, QC, delivery, RWR) only in your own branches. Garage Admins and staff without assignments keep every branch (G7 unchanged) |
| F-06 | Owner set-password links from the console: Super Admins only. Admins see where it was emailed |
| F-18 | Rating links work for 1 day and lock after 10 wrong mobile numbers; sharing again gives a new link. Still no login (F-14, F-15 kept as they are) |
| F-21 | Two-step sign-in is optional on the garage app: anyone turns it on or off (with their password) in My Profile. CarVolf console admins' two-step sign-in stays the console's, and becoming a console admin clears a garage-made one |

Tests: `security-branch-scope`, `platform-garages`, `ratings-owner-emails`, `security-mfa-garage`.

### Mobile API sign-in (spike, 3 Dec 2026, not released)

The garage app accepts the Better Auth session token as `Authorization: Bearer` for the planned
mobile app (`docs/architecture/mobile-api-v1.md`). No role, right or module changes: a bearer request
runs the same DAL and `assertCan` checks as the browser.

| Rule | Where |
|---|---|
| Garage app only: `/api/v1` answers 404 on the console. The console accepts bearer tokens only for its own API, while `CONSOLE_API_ENABLED` is on (next section) | `bearer()` gated on `appSurface()` and the flag in `auth.ts`; `src/server/api/handler.ts` |
| Signed tokens only (`requireSignature`) | `auth.ts` |
| Tokens are issued only by `POST /api/v1/auth/sign-in`, which runs Better Auth's sign-in (per-account limit, audit, G3 garage-staff rule) plus its own per-IP limit; the browser auth route strips `set-auth-token`, so page scripts never see a token | `api/v1/auth/sign-in/route.ts`, `api/auth/[...all]/route.ts` |
| A bearer request is identified by its token alone: cookies are removed before the session read | `loadContext` in `session.ts`, `bearer.ts` |
| Garage and branch come from `X-CarVolf-Garage` / `X-CarVolf-Branch`, checked against the person's own memberships and branches; garage cookies are ignored | `loadContext` |
| Support mode (G2) is browser-only: a bearer request never reads `cv_support` | `loadContext` |
| `/api/v1` accepts bearer requests only (no cookies, so no CSRF), refuses temporary-password accounts, and rate-limits per person; a guardrail test fails for a route that skips the wrapper | `handler.ts`, `tests/guardrails/api-v1-routes.test.ts` |
| Revocation (G5) and sign-out apply to tokens: they are ordinary session rows | — |
| Off unless `MOBILE_API_ENABLED=true` | `env.ts` |

Tests: `tests/integration/mobile-api-context.test.ts`, `tests/unit/mobile-api-bearer.test.ts`.

#### Job card endpoints (4 Dec 2026, not released)

Same rights as the web's Job Cards pages; no role, right or module changes.

| Endpoint | Check | Notes |
|---|---|---|
| `GET /api/v1/job-cards` | `job_sheets/view` | Active branch only, as the web list. `assigned=me` filters to the person's own staff record. |
| `GET /api/v1/job-cards/{id}` | `job_sheets/view` | `getJobSheet`'s garage and visible-branch check; 404 otherwise. Prices, totals, GSTIN, email and VIN are left out of the response. |
| `POST /api/v1/job-cards/{id}/start`, `/pause`, `/resume`, `/complete` | `job_sheets/edit` (403 before the action runs), then the web's server action | The workflow's status rules answer 409 with their reason. |
| `PATCH /api/v1/job-cards/{id}/tasks/{taskId}` | `job_sheets/edit`, then `updateTask` | |

#### Job card line, request and inspection endpoints (11 Dec 2026, not released)

Same rights as the job card page's Add Service, Add Part, Add Labour, Add Request and Inspection Points; no role, right or module changes. Each route checks `job_sheets/edit` first (403 before the action runs), then calls the web's server action, which checks the right again, validates the body and runs one transaction. The workflow locks the job card through `lockSheet` (garage and visible branches), so another garage's job card, or one at a branch the person can't see, is refused with 409 `rejected` ("This job card no longer exists."), as the start and pause routes are; a malformed id is 404.

| Endpoint | Check | Notes |
|---|---|---|
| `POST /api/v1/job-cards/{id}/requests` | `job_sheets/edit`, then `addRequestToSheet` | Open job cards only (409 otherwise). |
| `POST /api/v1/job-cards/{id}/lines` | `job_sheets/edit`, then `addLine` | Open job cards only. Services need the `job_services` feature; catalogue services and parts must be active in this garage. Inventory parts reserve stock through `stock.ts`. |
| `DELETE /api/v1/job-cards/{id}/lines/{lineId}` | `job_sheets/edit`, then `removeLine` | Open job cards only; a reserved part is released back to stock. |
| `POST /api/v1/job-cards/{id}/inspection-points` | `job_sheets/edit`, then `addInspectionPointToSheet` | `multipart/form-data` only. The photo is checked (type, size, content) and stored under the garage's own folder. Not on closed or locked job cards. |
| `DELETE /api/v1/job-cards/{id}/inspection-points/{pointId}` | `job_sheets/edit`, then `removeInspectionPoint` | The point must belong to that job card in this garage; its photo is deleted after commit. |
| `GET /api/v1/options/job-card-lines?jobCardId=` | `job_sheets/edit`, then `getJobSheet`'s visible-branch check (404 otherwise) | Catalogue at the job card's branch. Shows selling prices and available stock to anyone with Job Cards edit, as the web's Add Part does; the job card detail itself still leaves prices out. |
| `GET /api/v1/options/job-card-lines?vehicleId=` | `job_sheets/create` | Catalogue at the person's chosen branch; the vehicle is used only for fitment, within this garage. |

Every change writes `activity_log` in the same transaction, and all but removing an inspection point also add a `job_event` to the timeline, as on the web. Tests, in CarVolf/API-CarVolf under `apps/api-carvolf`: `tests/unit/mobile-api-job-cards.test.ts`, `tests/unit/mobile-api-create.test.ts`, `tests/unit/mobile-api-create-contract.test.ts`.

#### Dashboard endpoints (8 Dec 2026, not released)

Same rights as the web's Overview, Payments and Parts Catalogue pages; no role, right or module changes. All read-only, active branch only.

| Endpoint | Check | Notes |
|---|---|---|
| `GET /api/v1/overview` | `dashboard/view` | Pending Payments only with `payments/view` and Recent Activity (garage-wide log) only with `seesAllBranches`, as the web page. |
| `GET /api/v1/payments` | `payments/view` | `collectionsOverview` runs `requireModule("payments")` again. |
| `GET /api/v1/payments/outstanding` | `payments/view` | No search parameter; customer phone numbers and the payables list are left out. |
| `GET /api/v1/parts` | `inventory/view` | Purchase price, HSN and tax rate are left out. |
| `POST /api/v1/parts` | `inventory/create` | The web's Add Part action; opening stock goes to the active branch. |

Tests: `tests/unit/mobile-api-dashboards.test.ts`.

#### Service endpoints (24 Dec 2026, not released)

Same rights as Settings → Services on the web; no role, right or module changes. Each route checks first (403), then calls the web's server action, which checks again and writes the activity log. Every query is limited to the signed-in garage's own, not deleted services.

| Endpoint | Check | Notes |
|---|---|---|
| `GET /api/v1/services` | `assertViewServices`: `settings/view` and `job_services` on | Read-only for people without Settings S (`canEdit: false`), CarVolf support mode included. |
| `POST /api/v1/services`, `PUT /api/v1/services/{id}`, `POST /api/v1/services/{id}/status` | `assertManageServices`: `settings/settings` and `job_services` on, not support mode | Another garage's service is refused (409) and unchanged; so is another garage's part (422). |
| `DELETE /api/v1/services/{id}` | `assertManageServices` | Archived when an estimate, job card or invoice uses it. |
| `POST /api/v1/services/categories/rename`, `/delete` | `assertManageServices` | Only this garage's services are touched. |
| `GET /api/v1/options/service` | `assertManageServices` | Names, numbers and units of the garage's active parts; no prices or stock. |

Tests: `apps/api-carvolf/tests/integration/services-api.test.ts` in CarVolf/API-CarVolf, where these routes live.

#### Delivery and gate endpoints (8 Dec 2026, not released)

Same rights as the web's Delivery list and `/delivery/gate`; no role, right or module changes.

| Endpoint | Check | Notes |
|---|---|---|
| `GET /api/v1/deliveries` | `delivery/view` | Active branch only, as the web list. No search parameter. |
| `POST /api/v1/gate-passes/lookup` | `delivery/edit` | As the gate page (`requireModule("delivery", "edit")`). Any branch of the garage; another garage's pass is 404. Never returns the scan token or OTP hash. |
| `POST /api/v1/gate-passes/verify-scan` | `delivery/edit` (403 before the action runs), then `verifyScanAction` | The action's per-user gate rate limit applies. |
| `POST /api/v1/gate-passes/{id}/verify-otp` | `delivery/edit`, then `verifyOtpAction` | The 5-attempt lock and per-pass rate limit apply. |

The response's `actions` (which buttons the app shows) mirror `sheet-actions.tsx`; they never grant anything. Tests: `tests/unit/mobile-api-job-cards.test.ts`.

#### Create endpoints: job cards, estimates, counter sales (9 Dec 2026, not released)

Same rights as the web's Create Job Card, Create Estimate and Create Counter Sale pages; no role, right or module changes. Each create runs the web's own server action, so its guard, Zod schema and business rules apply unchanged. The route checks the create right first, so a refusal is a 403 before the action runs.

| Endpoint | Check | Notes |
|---|---|---|
| `POST /api/v1/check-ins/vehicle-search` | `searchCheckInVehicles`: `check_in/create`, `job_sheets/create` or (since 31 Dec 2026, once CarVolf-API takes this change) `estimates/create` | Search text in the body. |
| `GET /api/v1/options/job-card` | `job_sheets/create` | Sources, fuel levels, active staff (id and name). |
| `POST /api/v1/job-cards` | `job_sheets/create`, then `createServiceOrder` | Active branch. Since 11 Dec 2026 the services, parts and charges sent are passed on (before that they were dropped): inventory parts reserve stock, as on the web, and services need the `job_services` feature. An open job on the vehicle answers 200 `{ openJob }` and creates nothing until `allowSecondOpenJob`. Optional since 17 Dec 2026: `party` (`same_owner` when left out, as before), `expectedOwnerId`, `partyCustomerId` and the `broughtBy*` fields; `party: "new_owner"` also needs `vehicles/edit`. |
| `GET /api/v1/estimates/open-jobs` | `estimates/view` and `estimates/create` | Active branch's open visits (`openJobsForEstimate`). |
| `GET /api/v1/options/estimate?jobId=` | `estimates/create` | Job in this garage (404 otherwise) and not closed; active catalogue at the job's branch. `canSend` = `estimates/edit`. |
| `POST /api/v1/estimates` | `estimates/create`, then `saveEstimate` | `intent: "send"` also needs `estimates/edit` (409 otherwise, as on the web). A job with an estimate already is refused (409). |
| `POST /api/v1/invoices/customer-search` | `searchBillingCustomers`: `invoices/create` | Search text in the body. |
| `GET /api/v1/invoices/customers/{id}` | `invoices/create`, then `getBillingCustomer` | Another garage's customer is 404. |
| `GET /api/v1/options/invoice` | `invoices/view` and `invoices/create` | Active catalogue, states, default terms. `canIssue` = `invoices/edit`. |
| `POST /api/v1/invoices` | `invoices/create`, then `saveInvoice(null, …)` | Counter sales only (`jobInvoice` is forced false); job invoices stay with QC on the web. `intent: "issue"` also needs `invoices/edit`. |

Creating requests have no `Idempotency-Key` yet (design section 8): the app disables Save while a request is in flight and never retries a create on its own. Tests: `tests/unit/mobile-api-create.test.ts`.

#### Vehicle endpoints (18 Dec 2026, not released)

Same right as the web's Vehicles list and vehicle page; no role, right or module changes. The routes check `vehicles/view` first (403 before any query), then run the web's own `listVehicles` and `getVehicle`, which keep the `garageId` scope.

| Endpoint | Check | Notes |
|---|---|---|
| `GET /api/v1/vehicles` | `vehicles/view` | Garage-wide, as the web list. No search in the URL: a `q` there is ignored. |
| `POST /api/v1/vehicles/search` | `vehicles/view` | Search text (registration, make and model, owner name or mobile) in the body. |
| `GET /api/v1/vehicles/{id}` | `vehicles/view` | Another garage's vehicle is 404. The QR token and audit columns are left out; VIN, engine number and insurance policy number are included, as on the web's vehicle page. |

Tests: `tests/unit/mobile-api-vehicles.test.ts`.

### CarVolf-API: one deployment for both apps (not released; 10 Dec 2026)

(Since 21 Dec 2026 `apps/api-carvolf` lives in its own repository, CarVolf/API-CarVolf, ADR 0002; the paths below are in that repository.) Every `/api/*` endpoint moved to `apps/api-carvolf`, which serves the garage and the console from one
deployment (`APP_SURFACE=api`). G1 and G3 hold per request instead of per host:

| | How |
|---|---|
| Which app a request is for | `src/proxy.ts` reads the path (`apiRequestRoute`, `packages/authorization/src/surface.ts`): the web apps forward under `/garage/api/...` or `/console/api/...`, the console mobile API is `/api/console/...`, anything else is garage. The proxy **always overwrites** `x-carvolf-surface`; a request without it (one that bypassed the proxy) gets 404 |
| Separate auth | One Better Auth instance per surface (`authFor` in `packages/core/src/server/auth/auth.ts`), each with its own base secret (`BETTER_AUTH_SECRET` garage, `CONSOLE_BETTER_AUTH_SECRET` console, copies of the web deployments' values), cookie name, lifetime and sign-in refusal. The route wrappers run each handler as its surface (`packages/core/src/server/surface.ts`) |
| No crossing | A garage token or cookie never opens a console route and the reverse; the console API answers 404 to garage requests (so it can't be reached through the garage web app's domain) and the mobile API to console requests |
| Enforced by | guardrail `apps/api-carvolf/tests/guardrails/surface.test.ts` (every route wrapped; only `server/surface.ts` reads `appSurface()`); `tests/unit/proxy.test.ts`; integration test `tests/integration/single-deployment.test.ts` |

`APP_SURFACE=garage` or `console` on CarVolf-API still serves one app only, as before (rollback).

Since 31 Dec 2026 `apps/volfconsole` forwards `/api/*` under `/console` too, and its own `/api/auth` and `/api/health` are gone. The web apps' downloads, uploads and files moved to CarVolf-API too (`/api/files/<page path>`): its proxy applies the page's rules (console files 404 on the garage surface, garage files on the console only in support mode), and each route keeps its own check. No role, area or right changes.

### Console mobile API (released 8 Dec 2026; area reads, and approval and garage-status writes, added 9 Dec 2026)

The CarVolf Console app (`com.carvolf.volfconsole`) signs in to `/api/console/v1`
(`docs/architecture/console-mobile-api.md`). It is served by `apps/api-carvolf` (before 10 Dec 2026, `apps/garage`) on the console surface,
the code production runs today, so the API applies the console's current rules. No role, area or
right changes: a request runs the same DAL and `assertPlatform` checks as the console's pages.

| Rule | Where |
|---|---|
| Off unless `CONSOLE_API_ENABLED=true`, and only on the console (or `all` in development): every route answers 404 otherwise, and the console stays cookie-only | `env.ts`, `auth.ts`, `src/server/api/console-handler.ts` |
| Two-step sign-in is required, as on the web (G11). The password step returns the two-factor plugin's signed challenge instead of a cookie; the code step sends it back. Expiry (10 minutes), single use, five tries per challenge, the 15-minute account lockout, the `mfa_*` trail and the G3 console-admin check are the plugin's and `auth.ts`'s own | `src/server/api/console-auth.ts`, `api/console/v1/auth/*` |
| An account without two-step sign-in gets `403 mfa_setup_required` and no session: set-up (QR code, backup codes) stays on the web | `passwordStep` |
| "Trust this device" on the phone (added 2026-12-10, user decision): an authenticator code with `trustDevice: true` returns the plugin's signed trust value as `deviceToken`; the next password step with it skips the code and renews it, exactly as the browser's cookie does (30 days, G3 still runs, `forgetTrustedDevices` ends it). Only the body field counts: the request's cookies are still removed. A backup code never trusts the phone. The app keeps the token behind the fingerprint or screen lock | `console-auth.ts`, `api/console/v1/auth/*` |
| Sessions follow the console's policy unchanged: 30 minutes idle, 12 hours absolute, read on every request; revocation (G5) applies | `session-policy.ts` |
| Bearer requests only (no cookies, so no CSRF); temporary-password and set-up-pending accounts are refused; the caller must be an active console admin | `consoleRoute` |
| **The route's area is checked before the handler** (`assertPlatform(area, { superAdmin })`). The console's read queries don't check access themselves, so this is the only check a read gets. `area: null` only for `/me`, `/overview` and sign-out; a guardrail test fails on any other route without an area, or a route outside the wrapper | `consoleRoute`, `tests/guardrails/api-console-routes.test.ts` |
| Per-IP limits on both sign-in steps (5 a minute; 10 per 10 minutes) and 120 requests a minute per person, on top of Better Auth's per-account limit | `RATE_LIMITS` |
| Every security event written while serving the API carries `detail.client = "console_app"` (set by the wrapper, not by a header); every write also records `console_api_write` with the route pattern and status, never a body | `withAuditClient` in `security-events.ts`, `consoleRoute` |
| Open Garage (support mode), invites, owner temporary passwords, archive, restore, erase, CSV export and brand uploads are not offered | design section 5 |

| Endpoint | Check | Notes |
|---|---|---|
| `POST /auth/sign-in`, `/auth/two-factor/totp`, `/auth/two-factor/backup-code` | none (public) | Per-IP limits above |
| `POST /auth/sign-out`, `GET /me` | any active console admin | `/me` returns the role and areas the app shows; the server checks every call regardless |
| `GET /overview` | any active console admin | Each block is null without its area, as on `/admin` |
| `POST /garages/search`, `GET /garages/{id}` | `garages` | Read only. The list leaves out owner email; contact details only on the garage itself. Archived or unknown: 404 |
| `POST /garages/{id}/approve` | `garages`, then the action's own `assertPlatform("garages")` | `approveGarage`: pending → trial or active, admins emailed. Audited (`activity_log` and `console_api_write`) |
| `POST /garages/{id}/status` | `garages`, then the action's own check | `setGarageStatus`: activate, deactivate or suspend; a reason is required to block, as on the web |
| `POST /approvals/search` | `approvals` | Read only: the queue as on `/admin/approvals`. The supporting file is named, never served |
| `POST /approvals/{id}/approve`, `POST /approvals/{id}/reject` | `approvals`, then the action's own check | `approveChangeRequestAction` / `rejectChangeRequestAction`. A stale request is refused until `acknowledgeStale`; reject needs a note. Attaching a supporting file stays on the web |
| `POST /features/garages/{id}`, `POST /features` | `features`, then the action's own check | `applyModuleStateAction`: turn modules on or off, or back to the plan, for one garage or (`allGarages: true` required) every garage. On and off need a reason, saved in each garage's activity log; always-on modules are refused |
| `GET /plans`, `POST /plans/subscriptions/search` | `plans` | Read only. Plans, add-ons, totals and every subscription; no Super Admin needed to read, as on the web. Each plan carries its display order, add-on ids and whether garages used it, for the edit form |
| `POST /plans`, `PUT /plans/{id}`, `DELETE /plans/{id}` | Super Admin, then the action's own `assertPlatform("plans", { superAdmin: true })` | `savePlanAction` / `deletePlanAction`, with the web's own schema. A used plan's code is locked; a plan garages are on is refused (409), one they used before is archived. Audited (`activity_log` and `console_api_write`) |
| `POST /plans/addons`, `PUT /plans/addons/{id}`, `DELETE /plans/addons/{id}` | Super Admin, then the action's own check | `saveAddonAction` / `deleteAddonAction`. A bought add-on's code is locked and it can't be deleted (409): mark it inactive. Plan access (modules) stays on the web for now |
| `GET /features`, `GET /features/garages/{id}` | `features` | Read only. Per-module counts, and one garage's modules; who changed an override is left out |
| `POST /admins/search` | `admins` | Read only. Name, role, areas, console role, department, status, whether the row is the caller, and who invited them: no email, phone, recovery email, personal details or sign-in set-up (password, two-step) |
| `GET /admins/options` | `admins` | Read only. The console roles (name and areas) an Admin's access can follow |
| `PATCH /admins/{id}` | Super Admin, then the action's own check | `updateAdminAccess`: role, areas and console role only; the name and personal details are kept in the same transaction, so they never reach the phone. Same rules as `updateAdmin`: nobody changes their own role, one active Super Admin must remain |
| `POST /admins/{id}/status` | Super Admin, then the action's own check | `setAdminStatus` (`active` or `disabled`): disabling revokes their console sessions and open support grants; nobody disables themselves. Re-enabling someone without a password returns them to Invited; the new link is sent from the web |
| `POST /admins/{id}/reset-two-factor` | Super Admin, then the action's own check | `resetAdminMfa` with a 5–500 character reason, logged with `mfa_reset`; never on one's own account. Someone without two-step set up is refused (409): the search doesn't say who has it. Invites and invite links stay on the web (design section 5) |
| `GET /branding` | `branding` | Read only. Seal settings and the public brand image URLs; the preview garage's GSTIN and address are left out |
| `POST /master/locations/search` | `locations` | Read only. States or cities, with each row's raw values for the edit form |
| `GET /master/locations/states` | `locations` | Read only. Every state's id and name, for the city form's picker |
| `POST /master/locations/{states,cities}`, `PUT …/{states,cities}/{id}` | `locations`, then the action's own check | `saveState` / `saveCity`, with the web's own schema. Audited (`activity_log` and `console_api_write`) |
| `DELETE /master/locations/{states,cities}/{id}` | Super Admin, then the action's own check | `deleteState` / `deleteCity`, never forced: anything in use is refused (409). Super Admin only as this matrix says, though the web's action asks only for the area unless forced. Force delete stays on the web |
| `POST /master/vehicles/search` | `vehicle_master` | Read only. Makes, models or variants |
| `POST /master/parts/search` | `parts_master` | Read only. Part categories, part brands or the inventory master; category and brand rows carry their raw values for the edit form |
| `POST /master/parts/{categories,brands}`, `PUT …/{categories,brands}/{id}` | `parts_master`, then the action's own check | `savePartCategory` / `savePartBrand`, with the web's own schema. Audited (`activity_log` and `console_api_write`) |
| `DELETE /master/parts/{categories,brands}/{id}` | Super Admin, then the action's own check | `deletePartCategory` / `deletePartBrand`, never forced: one garages' parts use is refused (409). Super Admin only as this matrix says, though the web's action asks only for the area unless forced. Force delete stays on the web |
| `GET /master/services` | `service_master` | Read only. Service categories and facilities |

Tests, in CarVolf/API-CarVolf under `apps/api-carvolf`: `tests/unit/console-api-handler.test.ts`, `tests/integration/console-api-auth.test.ts`.
