# CarVolf BOS: User Roles and Permissions Specification

| | |
| --- | --- |
| Document | 03 · User Roles and Permissions |
| Product | CarVolf BOS, built and deployed as **CarVolf Garage** |
| Version | 1.0 (draft for review) |
| Date | 23 Nov 2026 |
| Companions | [01 · Business Overview](01-business-overview.md), [02 · Product Requirements](02-product-requirements.md) (requirements PR-091 – PR-098, PR-171 – PR-178, PR-201 – PR-206) |
| Source of truth | `src/config/modules.ts` (modules, rights, platform areas), `src/config/role-templates.ts` (default roles), `src/lib/access.ts` (access rules), `src/server/auth/session.ts` (request context and guards), `src/server/actions/context.ts` (garage and branch switching), `src/features/staff/*` (staff, roles, per-person permissions), `src/features/platform/*` (console, admins, support mode) |

### Conventions

| Label | Meaning |
| --- | --- |
| **Verified** | Enforced by the application today. The reference column names where |
| **Proposed** | Not in the application. Recommended by this document; needs a decision before it is built |
| **[Confirm]** | A decision for the business owner. Collected in section 22 |

Rights are abbreviated in matrices: **V** view · **C** create · **E** edit · **D** delete · **X** export · **S** settings. A dash (–) means no access.

Permission IDs (PERM-001 onwards) are unique across the document. Each PERM row states one rule.

---

## 1. Summary

CarVolf BOS has **two separate permission systems** that never mix:

1. **Platform permissions** for CarVolf's own staff (Super Admin, Admin) in the platform console. They are stored in `platform_admin`, apart from any garage.
2. **Garage permissions** for each garage's staff. They are stored per garage in `role` and `staff`, and every rule is evaluated inside one garage.

A garage's highest role, Garage Admin, has no platform powers. A CarVolf Super Admin has no standing access to garage data: they act inside a garage only through **support mode**, which is explicit, logged and shown on screen.

Inside a garage, access is the intersection of three things, computed on the server on every request:

> **What the plan and garage switches allow** ∩ **what the person's role grants (with any per-person overrides)** ∩ **the branches the person can see**

Eight default roles cover the operational work. The roles named in the brief (Admin, Finance Manager, Sales Manager, Trainer, Garage Owner, Inventory Manager) are mapped onto these in section 6. Two are recommended as renames, one as a deferred role and one needs clarification. No new role is needed for Release 1.

## 2. Role hierarchy

```
CarVolf (platform)                                  Garage (tenant: one per garage, isolated)
──────────────────                                  ──────────────────────────────────────────
Super Admin  ── every console area, manages admins,  Garage Admin  ── every module and right; at least one per garage
   │            support mode, plan pricing,             │            (the garage owner is the first Garage Admin)
   │            garage archive/erase                    │
Admin        ── only the console areas granted          Garage Manager ── daily operations; views settings, branches,
                (garages, approvals, plans, masters…)   │                garage profile and subscription
                                                        │
   Support mode: a Super Admin opens one garage and    ├── Service Advisor     ├── Technician
   acts with that garage's Garage Admin role,          ├── QC Inspector        ├── Receptionist
   logged as "CarVolf Support"                         ├── Store Keeper        └── Accountant
                                                        │
                                                        └── Custom roles (garage-defined)
```

The hierarchy is one of **scope**, not of inherited rights: no role automatically receives another role's rights (section 17).

## 3. Platform-level access

### 3.1 Platform roles

| Role | Definition | Status | Reference |
| --- | --- | --- | --- |
| Super Admin | Complete CarVolf platform administration: every console area, plus actions reserved to Super Admins (3.3) | Verified | `platform_admin.role = super_admin`; areas resolved to all |
| Admin | Opens only the console areas granted to them; cannot manage admins or edit plan pricing | Verified | `platform_admin.role = admin`, `areas` (at least one required) |

### 3.2 Console areas

| Area | Console screens | Super Admin | Admin with area |
| --- | --- | --- | --- |
| `garages` | Garages list and export, add-garage wizard, garage detail (overview, subscription, usage, services, team) | Full | View, add, approve, edit details and branches, change status and plan, extend trial, cancel subscription, resend owner invite |
| `approvals` | Pending Approvals | Full | Approve or reject garage change requests |
| `plans` | Plans catalogue, Plan Access, Subscriptions, Add-ons | Full | View only |
| `features` | Garage Features (module switches per garage) | Full | Full, except Services, which only a Super Admin turns on or off |
| `vehicle_master` | Vehicle Master | Full | Full |
| `service_master` | Facility Master (the key is kept from Service Master, removed 24 Dec 2026) | Full | View only |
| `locations` | Locations | Full | Full |
| `parts_master` | Parts Master | Full | Full |
| `admins` | Admin Users | Full | View only |
| `branding` | Branding (brand assets, seal) | Full | Seal settings; brand assets view only |

### 3.3 Platform permissions

| ID | Permission | Who | Status | Reference |
| --- | --- | --- | --- | --- |
| PERM-001 | Open the platform console | Super Admin; Admin | Verified | `requirePlatform()` |
| PERM-002 | Open a console area | Super Admin (all); Admin (granted areas only) | Verified | `requirePlatform(area)`, `assertPlatform(area)` |
| PERM-003 | Invite, edit, disable and re-invite console admins; set role and areas | Super Admin | Verified | `admins/actions.ts` (`superAdmin: true`) |
| PERM-004 | Change own role or disable own access | Nobody | Verified | `admins/rules.ts` |
| PERM-005 | Demote or disable the last active Super Admin | Nobody | Verified | `admins/rules.ts` |
| PERM-006 | Create, edit and price plans; set plan access; manage add-ons and subscriptions | Super Admin | Verified | `plans/actions.ts` (`superAdmin: true`) |
| PERM-007 | Onboard a garage (wizard) and approve a new garage | Super Admin; Admin with `garages` | Verified | `garages/actions.ts` |
| PERM-008 | Change a garage's status, plan, trial or subscription | Super Admin; Admin with `garages` | Verified | `garages/actions.ts` |
| PERM-009 | Edit a garage's registered details and branches from the console | Super Admin; Admin with `garages` | Verified | `saveGarageDetails`, `saveGarageBranch` |
| PERM-010 | Archive, restore or permanently erase a garage (typed confirmation code) | Super Admin | Verified | `runLifecycle` (`superAdmin: true`) |
| PERM-011 | Set a temporary password for a garage owner; edit a garage member from the console | Super Admin | Verified | `setOwnerTemporaryPasswordAction`, `saveGarageMember` |
| PERM-012 | Approve or reject a garage's request to change its name or GSTIN | Super Admin; Admin with `approvals` | Verified | Approvals |
| PERM-013 | Switch modules on or off for one garage | Super Admin; Admin with `features` | Verified | Garage Features |
| PERM-014 | Maintain shared masters (vehicles, services, locations, parts) | Super Admin; Admin with that master's area | Verified | Masters |
| PERM-015 | Upload brand logos and the default garage icon and cover | Super Admin | Verified | `assets-actions.ts` (`superAdmin: true`) |
| PERM-016 | Open a garage in support mode | Super Admin | Verified | `openGarageAsSupport` (`superAdmin: true`) |
| PERM-017 | In support mode, permanently delete a job card, estimate, invoice or purchase order | Super Admin in support mode | Verified | `erase-actions.ts` |
| PERM-018 | In support mode, change a garage's document numbering (prefix, next number) | Super Admin in support mode | Verified | `numbering-actions.ts` |
| PERM-019 | Require a second factor (2FA) for console sign-in | Super Admin; Admin | **Proposed** (roadmap Phase 8 mentions 2FA for platform admins) |
| PERM-020 | Require a written reason when entering support mode, shown in the garage's activity log | Super Admin | **Proposed** |

### 3.4 Support mode

| Rule | Status |
| --- | --- |
| Only an active Super Admin can enter support mode; the support cookie is re-checked against the live admin record on every request, so demotion ends it | Verified |
| In support mode the Super Admin acts with the garage's own Garage Admin role, has no staff record, and appears as "CarVolf Support" in the garage | Verified |
| Entering and leaving support mode are written to the garage's activity log | Verified |
| A suspended or pending garage can be opened in support mode to fix it | Verified |
| A visible banner with Exit shows throughout support mode | Verified |

## 4. Garage-level access

### 4.1 The access formula

| Step | Rule | Status | Reference |
| --- | --- | --- | --- |
| 1 | The garage must be usable: status **trial** or **active** (support mode excepted) | Verified | `requireGarage()` |
| 2 | Modules the garage has = plan modules, then per-garage overrides (on or off), plus always-on modules (Overview, Garage Profile, Settings, Subscription) | Verified | `enabledModules()` |
| 3 | Modules the garage uses = step 2 minus the workflow steps it switched off (Check-In, Inspections, QC) | Verified | `garageModules()` |
| 4 | The person's rights = their role's rights, with per-person overrides applied (never to a Garage Admin) | Verified | `staffPermissions()` |
| 5 | Effective access = a module is open only if step 3 includes it **and** step 4 grants the right | Verified | `can()` |
| 6 | Navigation, buttons, page guards (`requireModule`), server actions (`assertCan`) and route handlers all use the same rule; the browser is never trusted | Verified | DAL |

### 4.2 Garage modules

| Group | Modules (key) | Release |
| --- | --- | --- |
| Operations | Overview (`dashboard`), Vehicles (`vehicles`), Customers (`customers`) | 1 |
| Service | Check-In (`check_in`), Inspections (`inspections`), Estimates (`estimates`), Job Cards (`job_sheets`), Quality Control (`qc`), Ready to Deliver (`delivery`), RWR (`rwr`), Completed Jobs (`completed`) | 1 |
| Finance | Invoices (`invoices`), Payments (`payments`) | 1 |
| Inventory | Inventory (`inventory`: parts, Part In, suppliers, purchase orders) | 1 |
| Garage | Garage Profile (`garage_profile`), Staff (`staff`), Branches (`branches`), Settings (`settings`), Subscription (`subscription`) | 1 |
| Later | Notifications, Pick & Drop, Appointments, Leads, Reports, Documents, Campaigns, Feedback, Membership, Activity Logs (`audit`) | 2 |
| Later | Workshop Monitor, AI & Automation | 3 |

## 5. Organisation and branch access

### 5.1 Garage (organisation) isolation

| ID | Permission | Status | Reference |
| --- | --- | --- | --- |
| PERM-021 | Every operational record carries its garage; every read and write filters by the active garage | Verified | `inGarage` / `liveInGarage`, `garageId` on every table |
| PERM-022 | A user can never read or change another garage's records, even by guessing an ID | Verified | Cross-tenant integration tests; tenant-scope guardrail test |
| PERM-023 | A garage's data is visible to CarVolf staff only through support mode (PERM-016) or console screens that show garage-level summaries (usage, team, subscription) | Verified | Console queries |
| PERM-024 | Shared masters (vehicle, service, location, parts categories) are platform data, readable by every garage, editable only in the console | Verified | Masters |

### 5.2 Branch access

| ID | Permission | Status | Reference |
| --- | --- | --- | --- |
| PERM-025 | A Garage Admin sees every branch of the garage | Verified | `loadContext` |
| PERM-026 | Other staff see the branches assigned to them; staff with no branch assignment see every branch | Verified | `staff_branch`, `loadContext` |
| PERM-027 | Each staff member has one home branch, opened by default after sign-in | Verified | `staff_branch.is_home` |
| PERM-028 | The active branch is switched from the header and must be one the person can see | Verified | `setActiveBranch` |
| PERM-029 | Branch-scoped lists (job cards, stock, payments, delivery…) show the active branch only | Verified | Queries filter by branch |
| PERM-030 | Customers and vehicles are shared across the garage's branches | Verified | Decision N2 (per garage) |
| PERM-031 | Notifications go only to staff who can see the module **and** the branch | Verified | `notify` recipients |
| PERM-032 | A branch-limited manager sees activity only for their branches | **Proposed** (roadmap: add branch to the activity log) |
| PERM-033 | Treat "no branch assigned" as "home branch only" instead of "all branches" | **Proposed [Confirm]**. Today's default is open; a closed default is safer for multi-branch garages |

### 5.3 People who belong to more than one garage

A person has one CarVolf login (email) and can be staff at several garages. Each garage holds its own staff record, role and branch assignments for them.

| ID | Rule | Status | Reference |
| --- | --- | --- | --- |
| PERM-034 | One login may hold one staff record per garage; never two in the same garage | Verified | Unique index `staff (garage_id, user_id)` |
| PERM-035 | Roles, branches, permissions and status are per garage; a Garage Admin in garage A has no rights in garage B | Verified | Per-garage `role` and `staff` |
| PERM-036 | Only garages where the person's staff record is **active** (not deactivated or deleted) are reachable | Verified | Memberships query |
| PERM-037 | One garage is active at a time; it is remembered in a cookie, or else the first garage alphabetically | Verified | `GARAGE_COOKIE`, `loadContext` |
| PERM-038 | Switching garage is accepted only for a garage the person belongs to, and resets the branch | Verified (server action `setActiveGarage`) |
| PERM-039 | A garage switcher in the profile menu for people with two or more memberships | **Proposed**. The server action exists; no screen calls it yet, so a second garage is unreachable unless the first is left |
| PERM-040 | Every record created in a garage is attributed to the person's staff record **in that garage** | Verified |
| PERM-041 | A person who is also a CarVolf console admin keeps both: the garage app for their garage, the console for their areas | Verified (`homeFor` opens the garage first) |

## 6. Role definitions

### 6.1 Default garage roles (verified)

Copied into each garage at onboarding as system roles. A garage can edit them (except Garage Admin, which always keeps every right), reset them to the template, duplicate them, or add its own.

| Role | Purpose | Default rights (summary) | Status |
| --- | --- | --- | --- |
| Garage Admin | Full control of the garage | Every module, every right | Verified |
| Garage Manager | Runs daily operations | View, create, edit, export on operational, finance, inventory and staff modules; view only on branches, settings, garage profile, subscription | Verified |
| Service Advisor | Checks vehicles in, raises estimates, opens job cards, talks to customers | View/create/edit on check-in, inspections, estimates, RWR, vehicles, customers, delivery; create job cards and payments; view invoices, inventory | Verified |
| Technician | Works on assigned job cards | View/edit job cards and inspections; view vehicles and inventory | Verified |
| QC Inspector | Pass/fail before delivery | View/create/edit QC; view job cards, vehicles, inspections | Verified |
| Receptionist | Front desk records and bookings | View/create/edit check-in, customers, vehicles; view dashboard, estimates, delivery | Verified |
| Store Keeper | Parts, stock, suppliers, purchase orders | All except settings on inventory; view job cards | Verified |
| Accountant | Invoices, payments, dues, tax | All except settings on invoices and payments; view/export reports and documents; view dashboard, customers, completed jobs, inventory, settings | Verified |

**Driver** is a flag on a staff member (for pick-up and drop), not a role. Staff without a login (helpers, some drivers) can exist for assignment and history without any access.

### 6.2 Roles named in the brief

The brief names roles that do not exist by these names. The table maps each to the product without adding roles that duplicate existing ones.

| Requested role | Level | Recommendation | Status |
| --- | --- | --- | --- |
| **Super Admin** | Platform | Exists as defined (section 3) | Verified |
| **Admin** (garage) | Garage | Is the **Garage Admin** role. Keep the name "Garage Admin" in the product to avoid confusion with the console's "Admin" | Verified |
| **Garage Owner** | Garage | Not a separate role. The owner is the first Garage Admin, created by the onboarding wizard with the owner invite. Recommend marking that staff record as the **account owner** (one per garage, transferable) for subscription and legal contact, without extra rights | Owner as Garage Admin: Verified. Account-owner marker: **Proposed** |
| **Finance Manager** | Garage | The **Accountant** template already covers invoices, payments, voids, dues and exports. Recommend renaming the template to "Finance Manager" if that is the term garages use, rather than adding a second finance role | **Proposed rename [Confirm]** |
| **Sales Manager** | Garage | The sales modules (Leads, Campaigns, Membership, Feedback) are Release 2. Today, quotes are handled by Service Advisor and Manager. Recommend adding a "Sales Manager" template **when those modules ship**, with full rights on them and view on customers, vehicles and estimates | **Proposed (Release 2)** |
| **Trainer** | Garage or platform | The product has no training function. Two readings: (a) someone at the garage who trains new staff and needs to see screens without changing data; (b) a CarVolf person who onboards and trains garages. For (a), a read-only **Viewer** template (view on every operational module, no create/edit/delete/export, no staff or settings). For (b), a console Admin with the `garages` area plus support mode is enough and needs no new role | **Proposed [Confirm] which reading** |
| **Inventory Manager** | Garage | Is the **Store Keeper** template. Recommend renaming to "Inventory Manager" if preferred | **Proposed rename [Confirm]** |
| Service Advisor, Technician | Garage | Exist as defined | Verified |
| QC Inspector, Receptionist | Garage | Exist; keep | Verified |

**Net change recommended for Release 1: none required.** Optional: two renames, an account-owner marker, and a Viewer template if the Trainer meaning is (a).

## 7. Permission definitions

### 7.1 The six rights

| ID | Right | Meaning | Implies | Status |
| --- | --- | --- | --- | --- |
| PERM-042 | View (V) | Open the module's pages and read its records | – | Verified |
| PERM-043 | Create (C) | Add new records (and run "start" actions such as issuing a gate pass) | View | Verified |
| PERM-044 | Edit (E) | Change records and move them through their workflow (approve, issue, receive, pass/fail) | View | Verified |
| PERM-045 | Delete (D) | Archive, void or cancel records; destructive actions | View | Verified |
| PERM-046 | Export (X) | Download the module's list as CSV | View | Verified |
| PERM-047 | Settings (S) | Change the module's configuration (e.g. Staff Settings = roles, logins, salary visibility; Settings Settings = tax rates, documents, alerts, workflow; Subscription Settings = change plan) | View | Verified |
| PERM-048 | Granting any right also grants View; removing View removes every right on that module | Verified | `normalizePermissions` |
| PERM-049 | Unknown modules or rights in stored data are ignored, so bad data can never grant access | Verified | `sanitizePermissions` |

### 7.2 Per-person rights (overrides)

| ID | Rule | Status |
| --- | --- | --- |
| PERM-050 | On a person's page, View / Edit / Delete can be set per module, overriding their role for that person only | Verified |
| PERM-051 | Per-person Edit means create **and** edit; Export and Settings stay as the role has them while View remains | Verified |
| PERM-052 | Only modules that differ from the role are stored; "Reset to Role" clears them | Verified |
| PERM-053 | Overrides never apply to a Garage Admin | Verified |
| PERM-054 | Nobody can change their own permissions | Verified |
| PERM-055 | Setting overrides needs the Staff Settings right | Verified |

## 8. Module-level permissions and CRUD mapping

What each right lets a person do, module by module. This is the contract every screen and server action follows.

| ID | Module | V | C | E | D | X | S | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PERM-056 | Overview | Dashboard, alerts | – | – | – | CSV | – | Verified |
| PERM-057 | Check-In | List and panel | Check a vehicle in | Send to inspection or estimate; return without repair | – | – | – | Verified |
| PERM-058 | Inspections | List, report | – | Fill, finish, mark RWR | – | – | – | Verified |
| PERM-059 | Estimates | List, print | Create estimate | Revise, send, record approval or rejection | – | CSV | – | Verified |
| PERM-060 | Job Cards | List, sheet, print | Create job card (opens the visit) | Start, pause, resume, tasks, lines, assign engineer, complete | – | CSV | – | Verified |
| PERM-061 | Quality Control | Queue, history | Submit a QC result | Rework handling | – | CSV | – | Verified |
| PERM-062 | Ready to Deliver | List, gate view | Issue gate pass | Handover checklist, revoke pass, verify at gate | – | CSV | – | Verified |
| PERM-063 | RWR | List, report | Mark a visit RWR | Follow-up, hand back | – | CSV | – | Verified |
| PERM-064 | Completed Jobs | List, detail | – | – | – | CSV | – | Verified |
| PERM-065 | Customers | List, profile | Add | Edit | Archive | CSV | – | Verified |
| PERM-066 | Vehicles | List, profile, sticker | Add | Edit, change owner, status | Archive | CSV | – | Verified |
| PERM-067 | Invoices | List, print | Draft, counter sale, reissue | Issue | Void | CSV | – | Verified |
| PERM-068 | Payments | Payments, Outstandings, receipts | Record payment | Pay Later, payment edits | – | CSV (Outstandings) | – | Verified |
| PERM-069 | Inventory | Parts, Part In, suppliers, POs | Add part, supplier, PO | Edit part, adjust stock, Record Part In, place and receive PO | Delete part, delete supplier, cancel PO | CSV | – | Verified |
| PERM-070 | Garage Profile | Profile | – | Edit; name and GSTIN via approval | – | – | – | Verified |
| PERM-071 | Staff | Directory, profiles | Add staff | Edit, deactivate | Delete (soft) | CSV | Roles, logins, per-person rights, salary | Verified |
| PERM-072 | Branches | List, detail | Add branch (plan limit) | Edit, bays, hours, facilities | – | – | – | Verified |
| PERM-073 | Settings | Settings pages | – | Company details | – | – | Tax, documents, alerts (workflow and numbering: CarVolf support mode only) | Verified |
| PERM-074 | Subscription | Plan and usage | – | – | – | – | Change plan request | Verified |

## 9. Financial permissions

| ID | Permission | Right required | Default holders | Status |
| --- | --- | --- | --- | --- |
| PERM-075 | Draft a job invoice or counter sale | Invoices C | Garage Admin, Manager, Accountant | Verified |
| PERM-076 | Issue an invoice (assigns its number) | Invoices E | Garage Admin, Manager, Accountant | Verified |
| PERM-077 | Void an issued invoice | Invoices D | Garage Admin, Accountant | Verified |
| PERM-078 | Reissue a voided invoice | Invoices C | Garage Admin, Manager, Accountant | Verified |
| PERM-079 | Record a payment and issue a receipt | Payments C | Garage Admin, Manager, Service Advisor, Accountant | Verified |
| PERM-080 | Allow Pay Later | Payments E | Garage Admin, Manager, Accountant | Verified |
| PERM-081 | Export outstanding dues | Payments X | Garage Admin, Manager, Accountant | Verified |
| PERM-082 | See a staff member's salary | Staff S | Garage Admin | Verified |
| PERM-083 | Change GST rates and document terms | Settings S | Garage Admin | Verified |
| PERM-084 | Change document numbering | CarVolf Super Admin in support mode only | – | Verified |
| PERM-085 | Apply a discount above a set percentage only with Manager or Admin approval | Proposed approval right | – | **Proposed [Confirm]** |
| PERM-086 | Issue refunds and credit notes | Invoices D + a dedicated approval | – | **Proposed** (feature planned, PR-080) |
| PERM-087 | A reason (3–300 characters) is required for every void | Invoices D | Garage Admin, Accountant | Verified (`voidSchema`) |

## 10. Approval permissions

| ID | Approval | Who approves | Status |
| --- | --- | --- | --- |
| PERM-088 | Customer approval of an estimate (recorded by staff) | Holder of Estimates E | Verified |
| PERM-089 | QC pass or fail | Holder of QC C | Verified |
| PERM-090 | Release a vehicle unpaid (Pay Later) | Holder of Payments E | Verified |
| PERM-091 | Release at the gate (gate pass verification) | Holder of Delivery E | Verified |
| PERM-092 | Garage name or GSTIN change | CarVolf (Super Admin or Admin with `approvals`) | Verified |
| PERM-093 | New garage going live | CarVolf (Super Admin or Admin with `garages`) | Verified |
| PERM-094 | Plan change | CarVolf; the garage requests it (Subscription S) | Verified |
| PERM-095 | Large stock adjustments (above a threshold) need Manager or Admin approval | Proposed | **Proposed [Confirm]** |
| PERM-096 | Customer self-approval of an estimate through a link | Customer | **Proposed** (feature planned, PR-066) |

## 11. Staff management permissions

| ID | Permission | Right required | Status |
| --- | --- | --- | --- |
| PERM-097 | Add a staff member (within the plan's staff limit) | Staff C | Verified |
| PERM-098 | Edit, deactivate and reactivate staff | Staff E | Verified |
| PERM-099 | Delete a staff member (soft: name stays on past records, login detached) | Staff D | Verified |
| PERM-100 | Give login access or reset access (one-time set-password link) | Staff S | Verified |
| PERM-101 | Create, edit, duplicate, reset and delete roles | Staff S | Verified |
| PERM-102 | Change someone's role | Staff S | Verified |
| PERM-103 | Set per-person permission overrides | Staff S | Verified |
| PERM-104 | Manage a person whose rights exceed your own | Only with Staff S | Verified (`canManageRole`) |
| PERM-105 | Delete or deactivate yourself | Nobody | Verified |
| PERM-106 | Leave the garage without an active Garage Admin who can sign in | Nobody (blocked) | Verified (`breaksLastAdmin`) |
| PERM-107 | Delete a role that is assigned to staff | Nobody (move staff first) | Verified |
| PERM-108 | Remove any right from the Garage Admin role | Nobody | Verified |

## 12. Customer and vehicle data access

| ID | Rule | Status |
| --- | --- | --- |
| PERM-109 | Customer and vehicle records are garage-wide (all branches) and visible with Customers V or Vehicles V | Verified |
| PERM-110 | People with Vehicles V but not Customers V (technicians, QC) see vehicles without the owner's customer record beyond what the vehicle list shows | Verified (separate vehicle-only list) |
| PERM-111 | Customer contact details (mobile, email, address) are shown only to holders of Customers V | Verified |
| PERM-112 | The public vehicle page (QR) shows registration, recent services and next service date; no prices or personal data | Verified |
| PERM-113 | Archiving a customer or vehicle (D) keeps its history and documents | Verified |
| PERM-114 | Export of customers needs Customers X | Verified |
| PERM-115 | Mask customer mobile numbers for Technician and QC roles everywhere they appear (job card, QC) | **Proposed [Confirm]** |
| PERM-116 | Data-subject requests (export or delete a customer's personal data, DPDP Act) handled by Garage Admin | **Proposed** (runbook notes; no tool yet) |

## 13. Inventory permissions

| ID | Permission | Right required | Status |
| --- | --- | --- | --- |
| PERM-117 | View parts, stock, Part In, suppliers and purchase orders | Inventory V | Verified |
| PERM-118 | Add parts, suppliers and purchase orders | Inventory C | Verified |
| PERM-119 | Edit parts, adjust stock (with a reason), Record Part In, place and receive purchase orders | Inventory E | Verified |
| PERM-120 | Delete parts (archived when they have history, deleted when they never moved), restore archived parts, delete suppliers, cancel purchase orders | Inventory D | Verified |
| PERM-121 | Raise a purchase order from job card shortages | Inventory C | Verified |
| PERM-122 | Every stock change goes through the stock ledger; no right allows editing stock levels directly | Verified (system rule) |
| PERM-123 | Separate rights for "adjust stock" and "receive stock" so stores staff can receive without being able to write off | **Proposed** (today both are Inventory E) |

## 14. Report permissions

| ID | Permission | Status |
| --- | --- | --- |
| PERM-124 | Each list's CSV export needs that module's Export right; exports apply the list's filters and the active branch | Verified |
| PERM-125 | Exports are rate-limited (20 per 10 minutes per person) | Verified |
| PERM-126 | Engineer Performance on the Overview follows Overview V | Verified |
| PERM-127 | The Reports module (Release 2) uses Reports V to open and Reports X to download; financial reports also need Invoices V | **Proposed** (module planned) |
| PERM-128 | The activity log viewer (Release 2) needs Activity Logs V; Garage Admin by default | **Proposed** (module planned) |

## 15. Role assignment

| ID | Rule | Status |
| --- | --- | --- |
| PERM-129 | Each staff member has exactly one role per garage (or none, which grants nothing) | Verified |
| PERM-130 | Only holders of Staff S can assign or change roles | Verified |
| PERM-131 | A person without Staff S can add staff only into roles whose rights are within their own | Verified (`canManageRole`) |
| PERM-132 | Role changes take effect on the person's next page load | Verified |
| PERM-133 | The onboarding wizard creates the owner as Garage Admin | Verified |

## 16. Custom roles

| ID | Rule | Status |
| --- | --- | --- |
| PERM-134 | A garage can create custom roles with any combination of the six rights per module | Verified |
| PERM-135 | A system role can be edited and reset to its template; it cannot be deleted | Verified |
| PERM-136 | A custom role can be duplicated, renamed and deleted (when no staff hold it) | Verified |
| PERM-137 | Rights on modules the garage's plan doesn't include can be set in a role but grant nothing until the module is enabled | Verified |
| PERM-138 | Recommend custom roles over new system roles for garage-specific jobs (e.g. "Senior Technician" with Job Cards E plus Inventory C) | Guidance |

## 17. Permission inheritance

| ID | Rule | Status |
| --- | --- | --- |
| PERM-139 | No role inherits from another; each role lists its own rights | Verified |
| PERM-140 | Within a module, every right implies View | Verified |
| PERM-141 | Per-person overrides replace the role's View/Edit/Delete for that module only | Verified |
| PERM-142 | Garage modules (plan, overrides, workflow) cap every role, including Garage Admin | Verified |
| PERM-143 | Platform roles never inherit garage rights; support mode borrows the garage's Garage Admin role for the session only | Verified |

Inheritance between roles is not recommended: explicit role definitions plus custom roles are easier to audit.

## 18. Access restrictions

| ID | Restriction | Status |
| --- | --- | --- |
| PERM-144 | A user on a temporary password can open only Change Password until they set their own | Verified |
| PERM-145 | A garage that is pending, suspended or archived is closed to its staff (CarVolf support mode excepted) | Verified |
| PERM-146 | A deactivated or deleted staff member loses access to that garage on their next request | Verified |
| PERM-147 | Public endpoints are rate-limited: set-password (10 per 15 min per IP), public vehicle page (60 per min per IP), gate verification (30 per 10 min per user, 10 per 10 min per pass; 5 wrong codes lock a pass); set-password links and temporary passwords (20 per hour per issuer) | Verified |
| PERM-148 | Issued invoices cannot be edited or deleted by any garage role (void and reissue only) | Verified |
| PERM-149 | Document numbers cannot be changed by any garage role | Verified |
| PERM-150 | Records erased in support mode are logged in the garage's activity log | Verified |
| PERM-151 | Sign out other devices from My Profile | Verified |
| PERM-152 | Automatic sign-out after a period of inactivity, configurable per garage | **Proposed [Confirm]** |
| PERM-153 | Restrict sign-in to the garage's network or working hours | **Proposed (not recommended for Release 1)** |

## 19. User account lifecycle

### 19.1 Garage staff

| Stage | What happens | Who | Status |
| --- | --- | --- | --- |
| Created without login | Staff record exists for assignment and history; no sign-in | Staff C | Verified |
| Invited | "Give Login Access" creates a one-time set-password link (valid 72 hours, single use); shared by the admin (for example over WhatsApp) | Staff S | Verified |
| Activated | Person sets a password; staff becomes active | The person | Verified |
| Owner onboarding | Wizard creates the owner as Garage Admin with an invite link; a Super Admin can instead set a temporary password, which forces a change at first sign-in and signs out other sessions | CarVolf | Verified |
| Active | Works within role, branches and overrides | – | Verified |
| Access reset | "Reset Access" issues a new link; earlier links stop working | Staff S | Verified |
| Deactivated | Cannot sign in to this garage; stays in history and lists; can be reactivated (plan staff limit applies) | Staff E | Verified |
| Deleted | Soft-deleted: hidden from lists, login detached (so the same email can be added again), name kept on past records | Staff D | Verified |
| Multiple garages | Each garage's staff record has its own lifecycle; deactivation in one garage does not affect another | – | Verified |
| Email invites and password reset by email | – | – | **Proposed** (needs an email provider; roadmap) |
| Phone OTP sign-in | – | – | **Proposed** (roadmap N3) |

### 19.2 CarVolf console admins

| Stage | What happens | Status |
| --- | --- | --- |
| Invited | Super Admin invites with role and areas; one-time link | Verified |
| Active | Opens granted areas | Verified |
| Edited | Role and areas changed by a Super Admin; not by themselves | Verified |
| Disabled | Loses console access; support mode ends | Verified |
| Last Super Admin | Cannot be demoted or disabled | Verified |
| Second factor | – | **Proposed** (PERM-019) |

## 20. Role × Module × Action matrix

Default rights of each verified role template, as copied into a new garage. A garage may have changed its roles since onboarding; per-person overrides and the garage's enabled modules then apply on top (section 4.1).

**GA** Garage Admin · **GM** Garage Manager · **SA** Service Advisor · **TE** Technician · **QC** QC Inspector · **RE** Receptionist · **SK** Store Keeper · **AC** Accountant · **SU** Super Admin in support mode

### 20.1 Release 1 modules (verified)

| Module | GA | GM | SA | TE | QC | RE | SK | AC | SU |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Overview | VCEDXS | VCEX | V | – | – | V | – | V | as GA |
| Check-In | VCEDXS | VCEX | VCE | – | – | VCE | – | – | as GA |
| Inspections | VCEDXS | VCEX | VCE | VE | V | – | – | – | as GA |
| Estimates | VCEDXS | VCEX | VCE | – | – | V | – | – | as GA |
| Job Cards | VCEDXS | VCEX | VC | VE | V | – | V | – | as GA |
| Quality Control | VCEDXS | VCEX | – | – | VCE | – | – | – | as GA |
| Ready to Deliver | VCEDXS | VCEX | VCE | – | – | V | – | – | as GA |
| RWR | VCEDXS | VCEX | VCE | – | – | – | – | – | as GA |
| Completed Jobs | VCEDXS | VCEX | V | – | – | – | – | V | as GA |
| Customers | VCEDXS | VCEX | VCE | – | – | VCE | – | V | as GA |
| Vehicles | VCEDXS | VCEX | VCE | V | V | VCE | – | – | as GA |
| Invoices | VCEDXS | VCEX | V | – | – | – | – | VCEDX | as GA |
| Payments | VCEDXS | VCEX | VC | – | – | – | – | VCEDX | as GA |
| Inventory | VCEDXS | VCEX | V | V | – | – | VCEDX | V | as GA |
| Garage Profile | VCEDXS | V | – | – | – | – | – | – | as GA |
| Staff | VCEDXS | VCEX | – | – | – | – | – | – | as GA |
| Branches | VCEDXS | V | – | – | – | – | – | – | as GA |
| Settings | VCEDXS | V | – | – | – | – | – | V | as GA, plus numbering |
| Subscription | VCEDXS | V | – | – | – | – | – | – | as GA |

### 20.2 Release 2 and 3 modules (rights pre-set in templates; modules not built)

| Module | GA | GM | SA | TE | QC | RE | SK | AC |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Notifications | VCEDXS | VCEX | – | – | – | – | – | – |
| Appointments | VCEDXS | VCEX | VCE | – | – | VCE | – | – |
| Pick & Drop | VCEDXS | VCEX | VCE | – | – | VCE | – | – |
| Leads | VCEDXS | VCEX | VCE | – | – | VCE | – | – |
| Reports | VCEDXS | VCEX | V | – | – | – | – | VX |
| Documents | VCEDXS | VCEX | – | – | – | – | – | VX |
| Campaigns, Feedback, Membership | VCEDXS | – | – | – | – | – | – | – |
| Activity Logs | VCEDXS | – | – | – | – | – | – | – |
| Workshop Monitor | VCEDXS | VCEX | – | – | – | – | – | – |
| AI & Automation | VCEDXS | – | – | – | – | – | – | – |

### 20.3 Proposed templates (not in the product)

| Module | Viewer (for "Trainer", reading a) | Sales Manager (Release 2) |
| --- | --- | --- |
| Overview | V | V |
| Service modules (Check-In → Completed Jobs) | V | Estimates V, others – |
| Customers, Vehicles | V | VCEX |
| Invoices, Payments | V | V |
| Inventory | V | – |
| Leads, Campaigns, Membership, Feedback | V (when built) | VCEDX |
| Garage Profile, Staff, Branches, Settings, Subscription | – | – |

### 20.4 Platform matrix (verified)

| Area / action | Super Admin | Admin (with area) | Admin (without area) |
| --- | --- | --- | --- |
| Garages: view, add, approve, edit details, status, plan, trial | Yes | Yes | No |
| Garages: archive, restore, erase, owner temporary password, edit member | Yes | No | No |
| Support mode (open garage, erase records, numbering) | Yes | No | No |
| Approvals | Yes | Yes | No |
| Plans: view | Yes | Yes | No |
| Plans: edit prices, access, add-ons, subscriptions | Yes | No | No |
| Garage Features | Yes | Yes | No |
| Masters (each) | Yes | Yes | No |
| Admin Users: view | Yes | Yes | No |
| Admin Users: invite, edit, disable | Yes | No | No |
| Branding: seal settings | Yes | Yes | No |
| Branding: brand assets | Yes | No | No |

## 21. Summary of proposed changes

| ID | Proposal | Priority | Depends on |
| --- | --- | --- | --- |
| PERM-019 | 2FA for console admins | Should | Auth provider support |
| PERM-020 | Reason required to enter support mode | Should | – |
| PERM-032 | Branch on activity log for branch-limited managers | Could | Activity log viewer |
| PERM-033 | "No branch" means home branch only | Should **[Confirm]** | – |
| PERM-039 | Garage switcher for multi-garage people | Must (before any person works at two garages) | – |
| Section 6.2 | Rename Accountant → Finance Manager, Store Keeper → Inventory Manager | Could **[Confirm]** | – |
| Section 6.2 | Account-owner marker on the owner's staff record | Should | – |
| Section 6.2 | Viewer template (Trainer, reading a) | Could **[Confirm]** | – |
| Section 6.2 | Sales Manager template | Release 2 | Leads, Campaigns |
| PERM-085 | Discount approval above a threshold | Could **[Confirm]** | – |
| PERM-086 | Refund and credit-note approval | Should | Refunds (PR-080) |
| PERM-095 | Approval for large stock adjustments | Could **[Confirm]** | – |
| PERM-115 | Mask customer mobiles for Technician and QC | Could **[Confirm]** | – |
| PERM-116 | Data-subject request tooling | Should | – |
| PERM-123 | Separate "receive" and "adjust" stock rights | Could | – |
| PERM-127, PERM-128 | Reports and activity log rights | Release 2 | Modules |
| PERM-152 | Inactivity sign-out | Could **[Confirm]** | – |

## 22. Open items requiring confirmation

| # | Item | Section |
| --- | --- | --- |
| R-1 | Meaning of "Trainer": garage-side read-only user or CarVolf onboarding staff | 6.2 |
| R-2 | Rename Accountant to Finance Manager and Store Keeper to Inventory Manager | 6.2 |
| R-3 | Whether "Admin" should ever appear as a garage role name (recommendation: keep "Garage Admin") | 6.2 |
| R-4 | Default branch access for staff with no branch assigned | 5.2 |
| R-5 | Discount and stock-adjustment approval rules and thresholds | 9, 10 |
| R-6 | Masking of customer contact details for workshop roles | 12 |
| R-7 | Inactivity sign-out period | 18 |
| R-8 | Priority of the garage switcher (needed as soon as one person works at two garages) | 5.3 |
