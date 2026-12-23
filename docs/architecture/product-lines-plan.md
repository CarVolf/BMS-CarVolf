# Product lines: project plan

- **Status:** accepted, 22 Dec 2026. Stage 1 is built in this repository: all seven changes. Both gates (section 5) are still closed, and nothing is released.
- **Source:** "Product lines plan: handoff" (18 Dec 2026), checked against `main` at `032cc8e2`.
- **Covers:** what to build, in what order, and what must be true before each step. The handoff still describes each product line's screens and records; this plan doesn't repeat them.

## 1. Outcome

A business can have any of five product lines: Garage, Inventory Management, Body Shop, Detailing Studio, Used Car Dealers. CarVolf switches them on per business in VolfConsole. Each line is a set of existing module keys, checked in the one place access is already decided.

Stage 1 ships that layer with Garage and Inventory Management on for everyone, and nobody's screens change. Stages 2 to 5 add one line at a time.

**The code goes into this repository, in the separate copy under `CarVolf Code/CarVolf BMS`**, decided 22 Dec 2026. The original projects stay as they were, as the way back. The access rule, the schema and both web apps are here, and a separate project would need its own copy of all three.

## 2. Where the handoff and the code disagree

The design holds. These points change the work:

| # | Handoff says | The code shows | This plan |
| --- | --- | --- | --- |
| 1 | The sidebar needs no change | Job Cards has a Payments tab guarded by `payments`, a shared module (`navigation.ts`). With Garage off, the sidebar still shows Job Cards, linking to `/job-sheets/payments` | Change 4 fixes it |
| 2 | Product lines come before plan and overrides | Overrides can add a module. If they run last, Garage Features can reopen a line that's off | Product lines filter after overrides (section 3) |
| 3 | The backfill covers every business | A business created by the old code, after the migration and before the new deploy is live, gets no rows and would lose its screens | No rows means Garage and Inventory Management (section 3) |
| 4 | Business creation is in the `garages` service, and approval writes lines too | Creation is `provisionGarage` in `platform/provision.ts`, copied in VolfConsole. Approval only changes status | Change 2 edits `provision.ts` only |
| 5 | Callers listed | `notifications/notify.ts` is missing: it loads the plan and overrides that `rules.ts` reads | Added to change 3 |
| 6 | Backups not mentioned | `backup-tables.test.ts` fails for any table not listed in `BACKUP_TABLES`, and backup refuses composite foreign keys | Every new table is listed in the change that adds it |
| 7 | VolfConsole deploys after the garage app and doesn't migrate | Both Vercel projects build `apps/garage`, both run the migration under a lock, and the console usually builds first | Console work ships from `apps/garage/src/app/admin`; `apps/volfconsole` is the port |
| 8 | The API ships in the same release | CarVolf-API has its own copies of `core`, `config`, `authorization` and `database`. It can only follow a migration, never ship with it | A gate, section 5 |
| 9 | A new module appears once its line is on | Role rights are stored per business in `role.permissions`. Existing Garage Admins have no rights on a module added later | Checklist, section 6 |
| 10 | Branch lines are set in Settings → Branches | The screen is `/branches/[id]`, module `branches` | Change 6 |
| 11 | One job, two invoices | The code allows one open invoice per job, and releases a car when any issued invoice is paid | A billing change before Body Shop (stage 3) |
| 12 | Used Cars reuses inspections for valuation | `inspection.job_id` is required, so a car being bought can't be inspected without a job | A schema change in stage 5 |
| 13 | RWR is Garage only | Body Shop's own section reuses RWR. Body Shop and Detailing also need Check-In, which they don't list | Body Shop owns `rwr`; both own `check_in` |

## 3. Design decisions

**Access rule.** For a business at a branch:

```
(plan modules ± overrides) ∩ modules of its product lines, plus always-on, minus workflow steps left off
```

Then role rights, as today. A module no line owns is shared and passes. A module several lines own passes when any of them is on. A line that isn't released yet is ignored even if a row exists. A line never grants a module the plan lacks.

**No rows means the defaults.** One helper, `productLines(rows)`, returns Garage and Inventory Management when a business has no rows. The console refuses to switch off the last line, so an empty set is never a real choice. This closes the deploy gap (row 3) without a second release.

Every write must respect that default: lock the business, insert the default rows if it has none, then apply the change. Otherwise switching Body Shop on for a business with no rows would leave it with Body Shop alone.

**Branch narrowing hides screens; it isn't a security boundary.** `staff_branch` stays the control on who sees which branch.

- No rows for a branch: every line the business has.
- Rows that match none of the business's lines, for example after CarVolf switches one off: shared modules only, not everything.
- The guards use the current branch, but many reads and writes accept any branch the person can see. Creating or changing a job must therefore check the lines of the job's own branch.
- Notifications use the branch of the event.
- The session carries both sets: the current branch's modules for guards and the sidebar, and the business-wide set for the role editor and Plan Details. Both read `ctx.access.modules` today and would otherwise show "Not in Plan" for a module that is only off at this branch.

**One line per job.** `job.product_key` is required and defaults to `garage`. A visit that needs mechanical and body work becomes two linked jobs: a job has one current estimate and one invoice, and the code already allows a second open job for a vehicle.

**Session cost.** `loadContext` reads everything in one round of at most five statements, to fit the pool. Product lines are added as subselects in the existing garage and branch reads, not as new statements.

## 4. Stage 1: foundation

Seven changes, in order, each its own pull request. Revert them newest first, since later ones build on earlier ones. Changes 1 to 4 are invisible to users.

| # | Change | Main files | Done when |
| --- | --- | --- | --- |
| 1 | **Registry.** Five lines with key, label, modules and a `released` flag of their own, so lines can ship in any order; `productLines`, `ownersOf(module)`, `SHARED_MODULES` | `packages/config/src/products.ts` (new) and its tests | `SHARED_MODULES` is written out, not worked out. A test checks that owned and shared keys don't overlap and together equal `MODULE_KEYS`, so a new module can't become shared by accident. Hidden lines list only keys that exist today |
| 2 | **Data.** `garage_product`, `branch_product`, `job.product_key`; backfill; new businesses get both lines; demo data and seed | `packages/database/src/schema/{tenancy,service}.ts`, migration, `platform/provision.ts` (both copies), `server/backup/tables.ts` | Every business has two rows, a new one gets them in the same transaction, and the backup guardrail passes |
| 3 | **Access rule.** Product lines become a required argument, so a missed caller fails typecheck | `authorization/src/access.ts`; `core/src/server/auth/session.ts` and the console copy; `notifications/{notify,rules}.ts`; `settings/settings-store.ts`; `platform/features/queries.ts` (both copies) | The before-and-after test below passes |
| 4 | **Inventory without Garage.** Job Cards tab fix; hide job-card links, reserved quantity and "used on job cards" when `job_sheets` is off; Overview without job figures | `config/src/navigation.ts`, inventory and overview screens | An Inventory-only business has no link that ends in `/no-access` |
| 5 | **Console.** Product Lines tab, new-business checkboxes, list column and filter, Garage Features locked and marked for a line that is off (it keeps the side menu's order, which staff already know) | `apps/garage/src/app/admin/garages/[id]/products` (new), `platform/products/*` (new), ported to `apps/volfconsole` | Only a Super Admin can switch; each switch needs a reason and writes one activity entry |
| 6 | **Branch narrowing.** Lines per branch, both module sets in the session, the job branch check | `/branches/[id]`, `session.ts`, `jobs/service.ts` | Switching branch changes the sidebar; a job can't be created at a branch without its line |
| 7 | **Jobs and Overview by line.** Set `product_key` on create, the picker and list filter, one Overview section per line | `jobs/service.ts`, `job-sheets/*`, `overview/*` | The picker and filter stay hidden while a branch has one job line; Overview looks the same for today's businesses |

Notes:

- **Change 4:** decide the Payments tab by whether the *business* has Job Cards, not the person. Someone who can only take payments sees that tab on purpose today, and a test covers it.
- **Change 5:** switching a line off shows what it hides, such as open job cards. It also warns when the plan lacks the line's modules: the Free plan has no `inventory`, so an Inventory-only business on Free gets almost nothing.
- **Change 6** has little use until a second job line exists. If stage 1 runs long, move it to the start of stage 3; nothing in stage 2 needs it. The table still ships in change 2.
- **Technician filtering** by line isn't in stage 1. Every job is a Garage job, so a Bodyshop Technician would see nothing.

### Migration

The next number is `0056` today. Generate it with `pnpm db:generate` after rebasing, so the number and snapshot follow whatever has merged by then.

```
garage_product  (garage_id, product_key, enabled_at, updated_by)   PK (garage_id, product_key)
branch_product  (garage_id, branch_id, product_key)                PK (branch_id, product_key)
job.product_key text not null default 'garage'
```

Single-column foreign keys only. The backfill includes deleted businesses, which can be restored, and uses `on conflict do nothing`. In `BACKUP_TABLES`, `garage_product` is `skip` (CarVolf controls it) and `branch_product` is `reference`.

### Tests

- **Nothing changes (the main one):** save `buildNav` output for every default plan and role template before change 3, and compare it after. Add an Inventory-only case.
- **Rule:** an override can't reopen a line that's off; no rows gives the defaults; switching a line on or off for a business with no rows keeps the other defaults; an unreleased line grants nothing; a line never adds a module the plan lacks.
- **Integration:** the backfill; a switched-off line refuses both pages (`requireModule`) and actions (`assertCan`); notifications for it stop; `context-one-round.test.ts` still passes.
- **Tenant isolation:** another business's branch id is refused on `branch_product`.
- Each change ends with `pnpm check`, and updates `docs/security/rbac-permission-matrix.md` if it touches access.

### Rollback and monitoring

Revert the app code and keep the schema and migration files. The old code ignores the new tables, and the new column has a default. Any line switched off becomes visible again until the fix ships. Drop the tables only in a later migration.

After change 3 goes live, watch `/no-access` redirects and `ForbiddenError`. A jump means a business lost a module it should have.

## 5. Gate before any business loses a line

CarVolf-API applies the old rule until it is updated. Until then, a phone keeps full access to a line the web has hidden. There are three ways to take a line away, and the **server refuses all three** until the gate opens:

| Path | Change | Until the gate opens |
| --- | --- | --- |
| Switching a line off | 5 | Refused |
| Creating a business without Garage or Inventory Management | 5 | Both boxes ticked and locked |
| Narrowing a branch, which Garage Admins do themselves | 6 | The control is hidden and its action refused |

The gate opens in two steps:

1. **For switching off and new businesses:** the migration is live, and CarVolf-API has copied the four packages as of change 3 or later and is deployed.
2. **For branch narrowing:** CarVolf-API has also copied change 6 and is deployed.

One constant in `products.ts` per step holds the gate, so opening it is a reviewed code change. They are `PRODUCT_LINES_REMOVABLE` and `BRANCH_LINES_ENABLED`.

What this project needs from the others, each done in its own repository and session:

- **CarVolf-API:** apply the same rule; add `products` to `/api/v1/me`; return 403 from routes of a line that's off. `access.modules` keeps its meaning, so older app versions still work.
- **BMS app:** no change needed for stage 1. Its tabs are a fixed list, but each is shown only when `access` from `/me` allows it (checked in `AppScope.kt` and `App.kt`). Test it once with a business that has no Garage. New lines need new screens there, planned with each stage.

## 6. Checklist for every new module

`supplier_bills`, `claims`, `packages`, `stock`, `sales` and `rc_transfer` each need all of these. The same goes for `appointments`, `membership` and `leads` when they are built.

- [ ] Module entry, owner line, sidebar entry and icon
- [ ] Rights added to existing businesses' roles by migration, Garage Admin included
- [ ] New role templates inserted for existing businesses (`0045_default_roles_six.sql` is the pattern)
- [ ] A decision on which plans include it, written to `plan_module` for existing plans
- [ ] `garage_id` on every table, `inGarage` on every query, tenant-isolation tests
- [ ] `BACKUP_TABLES` entry, and a check that erasing a business removes its rows
- [ ] Number series through `allocateNumber`
- [ ] Notifications, reports and the Overview section, shown only when the line is on
- [ ] RBAC matrix and tenant-isolation report updated
- [ ] Its master list and `PLATFORM_AREAS` key, where the line has one: `insurers`, `packages`, `rto_offices`
- [ ] API and mobile work raised in their own repositories

## 7. Stages 2 to 5

Each stage gets its own detailed plan when it starts. This is the scope, what must come first, and what ends it. The handoff's other questions for each line are asked then.

### Stage 2: Inventory Management

| Step | Delivers |
| --- | --- |
| 2.1 | Stock counts, and turning on stock counting with an opening count |
| 2.2 | Reorder list to draft purchase orders; supplier returns |
| 2.3 | Stock cost and value |
| 2.4 | Branch transfers with sent and received quantities |
| 2.5 | Batch and expiry, earliest expiry issued first, for the parts that need it |
| 2.6 | Supplier bills and payables |

- The detailed plan, and why this order, is in [inventory-plan.md](inventory-plan.md).
- Batches are opt-in per part, so parts without them keep today's stock code.
- `supplier_return` is a new value in a Postgres enum. Don't use it in the migrations of the release that adds it: Postgres rejects a new value until the transaction that added it commits.
- **Ends when** batch and expiry are live and stock totals match before and after.

### Stage 3: Body Shop

The detailed plan is in [body-shop-plan.md](body-shop-plan.md); steps 3.0, 3.1 and 3.2a are built. It moves settlements ahead of photos; where the two differ, follow the detailed plan.

| Step | Delivers |
| --- | --- |
| 3.0 | **Billing with two payers**, with no visible change for Garage |
| 3.1 | Insurers master, claims, survey, insurer estimate, split invoices |
| 3.2 | Damage photos per panel, re-inspection, insurer dues, bulk settlements |
| 3.3 | Bay board and claim ageing; job lists filtered by line for technicians |

Step 3.0 is the largest hidden cost in the handoff. Today:

- `invoices/service.ts` and `reissueInvoice` allow one open invoice per job.
- `billClearedSql` releases the car when *any* issued invoice is paid. With two invoices, the insurer paying would release a car whose owner still owes the excess, and the reverse.
- `jobInvoiceForUpdate` returns one invoice for the job.
- `payment.customer_id` is required, but an insurer's settlement covers several customers.

Recommended model: `invoice.payer_type` (customer or insurer) with an optional `insurer_id`, and one open invoice per job *per payer*. A payment comes from a customer or an insurer, never both. The car is released when the customer's invoice, if there is one, is cleared, and the insurer's, if there is one, is issued. Insurer balances stay out of customer dues.

- Surveys use Inspections, a workflow step that is off by default. Claims must work whether or not the business has turned it on.
- **Ends when** an insurance job runs from claim to delivery with both invoices correct, and Garage billing tests pass unchanged.

### Stage 4: Detailing Studio

| Step | Delivers |
| --- | --- |
| 4.1 | Package templates master in VolfConsole, packages priced by segment, bay calendar, booking to job card, condition photos |
| 4.2 | Coating and film records with batch numbers, warranty and inspection reminders |
| 4.3 | Memberships with visit counting and renewals |

- Prevent double bookings in the database with an exclusion constraint on bay and time range, not only in code.
- Reminders need email switched on (Resend). WhatsApp and SMS templates need approval, so start that before 4.2.
- **Ends when** two people can't book one bay for the same time, and a membership visit bills zero for covered services.

### Stage 5: Used Car Dealers

| Step | Delivers |
| --- | --- |
| 5.0 | Inspections without a job; internal jobs that aren't invoiced |
| 5.1 | Purchase, stock cars, listing, booking, sale, ownership moved to the buyer |
| 5.2 | Refurbishment costed to the car, margin, days in stock |
| 5.3 | Leads, test drives, RC transfer tracker, RTO offices master |

- **5.0:** `inspection` gets an optional `stock_car_id`, and exactly one of job or stock car is set. A refurbishment job must skip the invoice that completing a job creates, and the paid-before-delivery check.
- Purchase price and margin need their own right, checked on the server and left out of exports and API responses for everyone else.
- Seller KYC holds identity documents. Store them privately, as `change_request_file` does, not in the public Blob store, and log each view.
- **Ends when** a car goes from purchase to RC transfer with the correct margin, and a Sales Executive can't see its cost anywhere.

Stages 3 to 5 can swap order by which customer signs first. Stages 1 and 2 can't.

**Not scheduled:** Pick & Drop comes after stage 5, or earlier if pilot garages ask. Workshop Monitor is later still. Console reporting per line (accounts, active users, switches each month) starts once a second new line is live.

## 8. Decisions needed

### Before stage 1

| Decision | Recommendation |
| --- | --- |
| Which project holds the code? | **Decided 22 Dec 2026:** this repository. Unfinished lines stay hidden by their `released` flag |
| Who can switch lines? | Super Admin only, as the handoff's work breakdown says |
| Switching off a line with open work: warn or block? | Warn, show the counts, require a reason. Nothing is deleted, and switching it back on restores the screens |
| Does a line cost extra? | No, for now. The table can support add-ons later |
| Garage Type field | Keep as a label. It decides nothing |

The handoff asks whether `job.product_key` should go in before the pilot. It doesn't have to: every job created before this ships is a Garage job, so the default is correct whenever it lands. **The pilot doesn't wait for stage 1.** It does still need email switched on, and decisions G7 and G9 in the RBAC matrix.

### Before later stages

| Before | Decision | Recommendation |
| --- | --- | --- |
| 2 | Valuation: average cost or first-in-first-out | Average cost; confirm with an accountant |
| 2 | Must the receiving branch confirm a transfer? | Yes, so goods in transit and shortages are visible |
| 2 | Do spare-parts shops without a workshop matter? | If not, change 4 can shrink to the sidebar fix |
| 3 | Cashless or reimbursement claims first | Ask the pilot body shop |
| 3 | Depreciation: entered or calculated | Entered from the surveyor's approval |
| 3 | Insurer invoice numbering | Same series as customer invoices; confirm with an accountant |
| 3 | Sidebar with three or more lines | One section per line; decide on real screens |
| 4 | Membership for the customer or one vehicle | One vehicle, which is simpler to count and harder to share |
| 4 | Online booking by customers | Staff only at first |
| 4 | What screens call the business, and whether the app stays CV Garage | "Business" on screens, `garage` in code. The app name is the owner's call |
| 5 | GST on the margin or the full price | The dealer's accountant decides; support both |

## 9. Main risks

| Risk | Handling |
| --- | --- |
| An existing business loses a screen | Defaults when rows are missing, and the before-and-after sidebar test |
| Web and phone disagree on access | The gate in section 5 |
| `core` and VolfConsole copies drift | Port in the same commit. Finishing ADR 0001 phase 4 before stage 3 would remove the double work; recommended |
| Split billing breaks Garage billing | Step 3.0 ships alone, before any claims work |
| Batch tracking corrupts stock | Compare totals per part and branch before and after the migration |

## 10. Next step

1. **CarVolf-API**, in its own project: copy the packages, apply the rule, deploy, then open both gates here.
2. **Stage 2**, Inventory Management: [inventory-plan.md](inventory-plan.md), built and waiting to go live.
3. **Stage 3**, Body Shop: [body-shop-plan.md](body-shop-plan.md), steps 3.0, 3.1 and 3.2a built.

Decided while building stage 1:

- **Inventory's Overview figures** (parts to reorder, stock value, orders awaiting delivery) show only at a branch without job cards. Everyone has Inventory today, so showing them always would change every business's Overview. Whether to add them there too is the owner's call.
- **Overview's job figures** add up every line that uses job cards. Stage 3 gives Body Shop its own row, and Garage's then counts Garage jobs only.
- **The product line picker, filter and column** appear only where a branch has two lines with job cards. A job's line can't be changed afterwards; stage 3 decides whether it should be.
- **Service History** stays on vehicle and customer profiles without Garage, because old visits are still the record. Lists open records from any of the person's branches, as before; only changes check the job's own branch.
