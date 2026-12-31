# CarVolf Garage: build plan

How we get from the current baseline to Release 1 ("run a visit end to end"), then Releases 2 and 3. Screen-level detail is in [screens.md](screens.md); the database is in [../architecture/data-model.md](../architecture/data-model.md); the UI rules are in [../design/design-system.md](../design/design-system.md).

Sources: the product document (v1.0, 13 Nov 2026), a read-through of all 45 screens of the original HTML prototype, and decisions made so far.

---

## Where we are (phases 0–7 done; phase 8 engineering done, pilot next)

- Next.js 16 app with Postgres + Drizzle, Better Auth, the server-side permission layer, Cache Components and partial prerendering.
- CarVolf UI design system (identity, tokens, components, `/design-system` page) and brand assets.
- Local database with no install (PGlite), migrations, seeded test accounts for each role, dev-only login prefill.
- Full Release 1 schema migrated (`drizzle/0000`–`0002`).
- Records: customers, vehicles (QR sticker and public history page), staff and roles, branches, settings, garage profile.
- Inventory: parts catalogue (shared CarVolf categories and brands plus each garage's own, from Settings → Parts Master), per-branch stock with a ledger, adjustments, suppliers, purchase orders with partial receipt, cancel and print.
- Service journey: check-in with Job ID, inspections, estimates with versions and customer decision, job cards with stock reservation and PO for shortages, QC with rework or pass (draft invoice), RWR from any open stage, and A4 prints.
- Billing and delivery: invoices (job and counter sale, GST or payment memo, FY numbering, void and reissue, UPI QR), payments with receipts and allocation, Pay Later, outstanding ageing and CSV, delivery checklist, gate pass with hashed OTP and QR, gate view, RWR follow-up and handover, completed jobs.
- Overview dashboard (headline numbers, 6-month revenue chart, workshop status, pending payments, recent activity, engineer performance, CSV), in-app notifications for key events with module/branch-aware recipients, and live business alerts in the header bell.
- Platform console: garages (list, export, 5-step wizard that provisions a complete garage with owner invite link, detail with subscription/usage/services/team), pending approvals that apply changes, garage features, plans with module access/subscriptions/add-ons, vehicle/service/location/parts masters, admin users with invites, branding, and the garage-side Subscription page.
- Hardening: database-backed rate limits, security headers and CSP, error pages, Sentry (off until a DSN is set), `/api/health`, production env checks, tenant-scope and audit-coverage guardrail tests, cross-tenant tests, indexes from a 3M-row performance pass, Playwright E2E with axe accessibility checks, and an operations runbook (Vercel + Neon Mumbai, backups, restore drill).

---

## What the prototype teaches us

The prototype is a good map of screens and flows, but most of it is client-side demo state. Things to carry over and things to fix:

| Carry over | Fix |
| --- | --- |
| The screen set, tab structure and column choices | Everything is in `localStorage`; nothing persists across devices |
| The flow: check-in → inspection/estimate → job card → QC → bill → delivery | Inspection, estimates, appointments, pick & drop, QC approvals and workshop monitor don't persist at all |
| Auto-creation: inspection → job card, estimate → job card, completion → invoice | Three conflicting number schemes for job cards and estimates; colliding IDs |
| Delivery checklist, gate pass with OTP and scan | OTPs and passwords stored in plain text; no 2FA; all permission checks in the browser |
| Role matrix with six rights per module | Three separate role systems that don't agree |
| Vehicle master (45 makes, 443 models), service catalogue, location master | No IGST; place of supply and customer GSTIN collected but not saved |
| Indian amount-in-words, ₹ formatting | "Overdue" computed three ways; low stock fixed at 5 instead of reorder level |
| A4 document layout shared by invoice/estimate/job card/inspection | Parts linked by name, not ID; PO partial receipt and cancel missing |
| Plan → module access and per-garage feature toggles | Feature toggles can only switch off; plan limits not enforced |

---

## Release 1: Core garage

Each phase ends with something you can click through and test. Phases run in order because each depends on the one before; inside a phase, screens can be built in parallel.

### Phase 1 · Foundation (the platform every screen stands on) · **done 13 Nov 2026**

Delivered: auth refactor (identity in Better Auth; garage roles, staff and platform admins in our tables; customer portal and self sign-up removed), module registry with plan defaults and landing order, plan ∩ override ∩ role gating, request context with branch switcher, DAL kit (guards, tenant scope, gap-free numbering, audit writer), single baseline migration, idempotent seed with prototype master data (36 states, 228 cities, 36 makes, 261 models, 650 variants, 48 services, 4 plans) and a demo garage with one login per role, shell v2 with grouped navigation and mobile sheet, console shell, UI kit (DataTable on TanStack v9, toolbar, pagination, FormField, action result, toaster, empty and planned states), 35 unit + integration tests, CI workflow.

Follow-ups: email provider for invites and password reset; Playwright end-to-end per role (needs browser download); push to a git remote so CI runs; `use cache` for master-data reads.


| Work | Done when |
| --- | --- |
| **Auth refactor**: platform admins vs garage staff; per-garage roles from `role`; `staff` with optional login; drop the customer portal and `/register` | A Technician sees only their modules; a Super Admin sees the console; no route trusts the browser |
| **Module registry** (`packages/config/src/modules.ts`): keys, labels, nav groups, rights | Navigation, plan gating and the role matrix read one list |
| **Gating**: plan modules ∩ garage overrides ∩ role rights, computed once per request | Turning a module off for a garage hides it and blocks its routes and actions |
| **Tenant context**: active garage and branch, header branch switcher | Every query is scoped; switching branch filters lists |
| **DAL kit**: tenant-scoped query helpers, `assertCan(module, right)`, audit writer, number allocator, transaction helper | Unit tests cover permissions, numbering under concurrency, GST maths |
| **First migration + seed**: states/cities, vehicle master, service master, plans, system role templates (ported from `docs/reference/legacy-data`) | `db:migrate && db:seed` builds a usable demo garage |
| **App shell v2**: sidebar groups from the registry, branch switcher, notifications bell, profile menu, route restructure (see screens.md §1) | Matches the design system; works at 375 / 768 / 1280 |
| **UI kit**: DataTable (TanStack Table: server pagination, sort, filters, column visibility, CSV export), form kit (React Hook Form + Zod shared with server actions), dialog, sheet, select/combobox, date picker, tabs, empty/loading/error states, toasts | Used by the first records screens without one-off components |
| **Testing and CI**: Vitest, Playwright login per role, typecheck/lint/build in CI | A PR can't merge with failing checks |

### Phase 2 · Records · **done 14 Nov 2026**

Customers · Vehicles (incl. public QR history page) · Staff & Roles · Branch & Bays (single branch in R1) · Settings (company, tax rates, numbering, document defaults) · Garage Profile.

Done when: a garage can be set up and its customers and vehicles entered, with duplicate checks, and staff can be given roles that change what they see.

### Phase 3 · Inventory · **done 14 Nov 2026**

Parts Catalogue · Stock movements · Suppliers · Purchase Orders (partial receipt, cancel, raised from job card shortages).

Done when: stock is correct after any sequence of receipts, adjustments and job usage, with a full ledger per part.

Carried forward: raising a PO from job card shortages and job usage both land with Phase 4 job cards (`createPurchaseOrderDraft` and `reserveStock`/`issueReservedStock` are ready). CSV import, part images, PO attachments and server-side part search in the pickers are still to do.

### Phase 4 · Service journey · **done 14 Nov 2026**

Check-In · Inspections · Estimates (versions, send, approve/reject) · Job Cards (tasks, parts with reservation, engineer/bay, timeline, files) · Quality Control · printable Inspection Report, Estimate and Job Card.

Done when: a vehicle can go from arrival to "QC passed" on one Job ID, with every auto-creation rule from the product document working.

Carried forward: photos and job card files (needs file storage), PDF export (print covers it), inline vehicle form reuse in Check-In, per-garage inspection and QC checklists, "Monitor" items as recommendations, Playwright tests.

### Phase 5 · Billing and delivery · **done 14 Nov 2026**

Invoices (GST incl. IGST, payment memo, void) · Payments & Outstanding (partial, Pay Later, receipts, ageing) · Vehicle Delivery (checklist, gate pass, OTP + scan verify) · RWR (all five stages, follow-up, reopen) · Completed Jobs · printable Tax Invoice with UPI QR, Receipt, Gate Pass (4×6), QR sticker.

Done when: the full visit closes, no vehicle can leave unpaid or unverified, and the GST numbers match a hand calculation.

Carried forward: SMS/WhatsApp provider for reminders, server-side PDF, refunds and credit notes, deleting drafts, vehicle photo strip at the gate, charts (Phase 6).

### Phase 6 · Dashboard and alerts · **done 14 Nov 2026**

**Charts:** Recharts (v3) through the `chart` component in `src/components/ui`, themed from the CarVolf tokens (`--chart-1…5`: CarVolf blue, navy, orange, sky, periwinkle). Bars for trends (6-month revenue, monthly collections), stacked bars for workshop status, a donut only for part-to-whole with five or fewer slices (payment methods), sparklines in stat cards. Server components aggregate in SQL and pass small arrays; charts render client-side with accessible tables behind them. Large or real-time views (Workshop Monitor TV board, R3) can move to Apache ECharts if Recharts' SVG becomes the bottleneck.

Overview (revenue, active jobs, in workshop, pending payments, 6-month trend, workshop status, pending-payments queue, recent activity, quick actions), engineer performance, in-app notifications and business alerts (low stock, overdue 30+ days, awaiting parts, plan limits).

Carried forward: /notifications page and outbound channels (email/WhatsApp/SMS), branch on activity_log so branch-limited managers see their own activity, sparklines, a Payments branch filter for cross-branch Collect links.

### Phase 7 · Platform console · **done 14 Nov 2026**

Garages (list, 5-step add wizard, detail with Overview/Subscription/Usage/Services/Team) · Pending Approvals · Plans & Plan Access · Garage Features · Masters (Vehicle, Service, Location, Parts) · Admin Users · Platform Branding · garage-side Subscription page (plan compare/switch; payment gateway later).

Carried forward: logo and seal uploads (file storage), payment gateway for plan upgrades (R2; upgrades are requests today), branding seal on documents, welcome email/WhatsApp, notifying garages when an approval is decided.

### Phase 8 · Hardening and pilot · **engineering done 14 Nov 2026; pilot pending**

Row-level security, audit coverage, rate limits, error tracking (Sentry), backups and restore drill, performance pass on the 10 heaviest queries, accessibility pass, pilot with one garage, feedback fixes.

Gate OTP: generated by the system and shown once to the service desk when the gate pass is issued, never sent by SMS (decided 16 Nov 2026). Decisions taken: app-level tenant scoping with guardrail tests instead of Postgres RLS (revisit before multi-region or at scale); Sentry inactive until `SENTRY_DSN`; Vercel + Neon in Mumbai. Before the pilot: create the Vercel and Neon accounts and follow [docs/operations/runbook.md](../operations/runbook.md), set up a git remote with CI (typecheck, lint, tests, E2E, migrations), then onboard one garage and collect feedback.

---

## Release 2: Grow (after R1 pilot)

Branches (multi-branch, comparison, inter-branch stock) · Reports & GST filing exports · Documents & Downloads · Notifications + WhatsApp/SMS/email provider · Pick & Drop · Appointments · Campaigns & Reminders · Membership & Coupons · Feedback & Complaints · Leads · Staff attendance & leave · Activity Logs viewer.

## Release 3: Differentiate

Workshop Monitor (bay board, TV view) · AI (predictive maintenance, smart estimates, parts and scheduling) · customer self-booking via the CarVolf listing · fleet, insurance and connected-car integrations (Enterprise) · white label.

---

## Decisions needed

Defaults in brackets are what the plan and schema assume today.

| # | Decision | Default |
| --- | --- | --- |
| D1 | Membership tier names | Silver / Gold / Platinum everywhere |
| D2 | Starter plan | Four tiers: Free, Professional, Business, Enterprise |
| D3 | Professional branch count | 1 |
| D4 | At the monthly vehicle limit | Warn, then block new check-ins at 110% |
| D5 | Role names | One list: Garage Admin, Manager, Service Advisor, Technician, QC Inspector, Receptionist, Store Keeper, Accountant, (Driver flag) |
| D6 | QC vs delivery handover | QC ends at pass/fail; all handover in Delivery |
| D7 | Inspections entry | Sidebar item under Service Operations + "Send to Inspection" in Check-In |
| D8 | "New Booking" | Deferred to R2 (Appointments) |
| D9 | "Check-In" naming | Arrival only; the prototype's `check-in` screen becomes Pick & Drop |
| D10 | Job ID counter | Never resets |
| N1 | Invoice series | Financial-year series `INV/2026-27/0001` (GST) |
| N2 | Customers per garage or per branch | Per garage, shared by branches |
| N3 | Staff login | Email + password; phone OTP in R2 |
| N4 | OTP/WhatsApp provider in R1 | Simulated (OTP shown to staff in dev) behind a provider interface |
| N5 | Hosting and data region | Vercel + managed Postgres in an India region |
| N6 | File storage | S3-compatible (R2/S3); local disk in dev |
| N7 | Payments | Record only; UPI QR from the branch UPI ID; no gateway in R1 |
