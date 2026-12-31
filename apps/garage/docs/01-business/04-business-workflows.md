# CarVolf BOS: Business Workflows and Business Rules

| | |
| --- | --- |
| Document | 04 · Business Workflows and Business Rules |
| Product | CarVolf BOS, built and deployed as **CarVolf Garage** |
| Version | 1.0 (draft for review) |
| Date | 23 Nov 2026 |
| Companions | [01 · Business Overview](01-business-overview.md), [02 · Product Requirements](02-product-requirements.md), [03 · User Roles and Permissions](03-user-roles-permissions.md) |
| Source of truth | Service layer under `src/features/*/service.ts`, `src/features/job-sheets/workflow.ts`, `src/server/inventory/stock.ts`, `src/features/platform/*`, schemas in `src/features/*/schemas.ts` and `src/server/db/schema/*`, `docs/architecture/data-model.md` §4–7 |

### Conventions

| Label | Meaning |
| --- | --- |
| **Verified** | Enforced by the application today, in the server-side service layer (not only in the screen) |
| **Partial** | Part of the rule exists; the gap is stated |
| **Not available** | The workflow does not exist in the product |
| **Proposed** | Recommended by this document; not built; needs a decision |
| **[Confirm]** | A decision for the business owner; collected in section 6 |

- Workflow IDs are **WF-01** to **WF-30**. Business rule IDs are **BR-001** onwards and unique across the document.
- Rights are written as *Module · Right* (for example *Invoices · Edit*). Who holds them by default is in document 03, section 20.
- Every workflow below runs inside one garage. Every write is scoped to the active garage, takes its document number inside the same database transaction, and writes the activity log in that transaction (document 03, PERM-021). These three rules are not repeated in each workflow.
- Error messages quoted in *Validations* are the product's own wording.

---

## 1. The service journey at a glance

One customer visit is one **job** with one **Job ID** (for example `CVG001_0142`) from arrival to exit. The job's *stage* moves the visit across modules; the job card's *status* tracks the workshop work inside the In Service stage.

```mermaid
flowchart TD
  A[Customer arrives] --> CI[Check-In<br/>WF-09]
  CI --> INS[Inspection<br/>WF-08]
  CI --> EST[Estimate<br/>WF-14]
  INS --> EST
  INS --> JC[Job Card<br/>WF-10]
  EST -->|approved WF-15| JC
  EST -->|rejected WF-15| RWR[Return Without Repair<br/>WF-30]
  CI -. garages without Check-In .-> JC
  JC --> EX[Service execution<br/>WF-12, WF-16]
  EX -->|extra work found WF-17| EST
  EX --> QC{QC on?}
  QC -->|yes| QCC[Quality Control]
  QC -->|no| INV
  QCC -->|fail| EX
  QCC -->|pass| INV[Invoice<br/>WF-18]
  INV --> PAY[Payment or Pay Later<br/>WF-19]
  PAY --> DEL[Delivery and gate<br/>WF-29]
  DEL --> OUT[Vehicle leaves]
```

### 1.1 Visit (job) stages

```mermaid
stateDiagram-v2
  [*] --> checked_in : Check in
  checked_in --> inspection
  checked_in --> estimate
  checked_in --> in_service : Job card created directly
  inspection --> estimate
  inspection --> in_service : Inspection completed
  estimate --> in_service : Estimate approved
  estimate --> inspection
  in_service --> quality_check : Work complete (QC on)
  in_service --> ready_for_delivery : Work complete (QC off)
  in_service --> estimate : Additional work
  quality_check --> ready_for_delivery : QC pass
  quality_check --> in_service : QC fail
  ready_for_delivery --> delivered : Released at gate
  ready_for_delivery --> in_service : Job card reopened
  delivered --> [*]
  note right of checked_in
    rwr and cancelled can be reached
    from any open stage
  end note
```

| ID | Rule | Status |
| --- | --- | --- |
| BR-001 | Stage moves follow the diagram above; any other move is refused | Verified (`canMoveStage`) |
| BR-002 | Return Without Repair (RWR) and cancel are allowed from any open stage; Delivered, RWR and Cancelled are closed and can't move again | Verified |
| BR-003 | Every stage change is written to the visit timeline (`job_event`) and the activity log in the same transaction | Verified |
| BR-004 | A garage can switch off the Check-In, Inspections and QC steps (Settings → Workflow); the journey then skips them | Verified |

---

## 2. Platform and garage setup

### WF-01 Garage Registration and Onboarding

| Field | Detail |
| --- | --- |
| Purpose | Create a new garage (tenant) with everything it needs to start work |
| Trigger | A garage signs up with CarVolf (sales or support conversation) |
| Actors | CarVolf Super Admin, or Admin with the `garages` area; the garage owner |
| Preconditions | Plan exists and is active; owner's email is not a CarVolf console login that may not be touched |
| Approval | Optional: the wizard's **Requires Approval** preference creates the garage as Pending (WF-02) |
| Success | Garage, primary branch, roles from templates, staff records, subscription and owner invite link exist; garage status is Pending, Trial or Active |
| Failure | Validation error on a wizard step; nothing is created |
| Related modules | Platform console (Garages, Plans), Staff, Branches, Subscription |

**Steps**

1. Open Garages → Add Garage. The wizard has four steps.
2. **Basic info:** garage name, garage code (optional; 3–16 capital letters, digits or hyphens), garage type, state and address.
3. **People:** the owner (name, email as sign-in ID) and up to 20 more members, each with a role.
4. **Plan:** plan, billing cycle (monthly or yearly), start a trial or not, and the services to load into the garage's catalogue.
5. **Preferences:** whether the garage needs approval before it goes live.
6. Save. Logins are prepared first (users without passwords), then one transaction creates the garage, primary branch, roles, staff, subscription and services.
7. The owner receives a one-time set-password link (valid 72 hours), shared by CarVolf. A Super Admin can instead set a temporary password that must be changed at first sign-in.

```mermaid
stateDiagram-v2
  [*] --> pending : Created, requires approval
  [*] --> trial : Created with trial
  [*] --> active : Created without trial
  pending --> trial : Approved (trial subscription)
  pending --> active : Approved
  trial --> active
  active --> inactive : Deactivated (reason)
  active --> suspended : Suspended (reason)
  inactive --> active
  suspended --> active
  note right of suspended
    Only trial and active garages
    can be used by their staff
  end note
```

**Business rules**

| ID | Rule | Status |
| --- | --- | --- |
| BR-005 | Garages are created only from the CarVolf console; there is no self sign-up | Verified |
| BR-006 | The wizard creates the garage and everything it owns in one transaction; a failure creates nothing | Verified |
| BR-007 | The owner becomes the first Garage Admin | Verified |
| BR-008 | Roles are copied from the CarVolf role templates into the garage | Verified |
| BR-009 | Member emails must be unique within the wizard | Verified |
| BR-010 | Self-service sign-up with phone OTP, landing in Pending for CarVolf approval | **Proposed** (roadmap N3) |

**Validations:** "Use 3–16 capital letters, digits or hyphens." (garage code) · "Enter the owner's email. It becomes their sign-in ID." · "Add up to 20 people here; add the rest from Staff later." · "This email is already used above." · "Choose a plan." · "Choose a state."

**Exceptions:** a member's email that already has a login is linked to that login (one person, several garages; document 03 §5.3). An owner who is also a CarVolf admin is refused a temporary password ("Manage their login from Admin Users").

### WF-02 Garage Approval

| Field | Detail |
| --- | --- |
| Purpose | CarVolf checks a garage before it goes live, and approves changes to its legal identity |
| Trigger | (a) A garage created as Pending; (b) a garage files a change request (garage name, GSTIN, branch GSTIN, registered address, plan upgrade) |
| Actors | Super Admin; Admin with `garages` (a) or `approvals` (b) |
| Preconditions | (a) Garage status is Pending; (b) request status is Pending |
| Approval | This workflow *is* the approval |
| Success | (a) Garage moves to Trial or Active; (b) the requested value is applied and the request closed |
| Failure | Request no longer pending, value invalid, or the target record changed since filing |
| Related modules | Platform console (Garages, Pending Approvals), Garage Profile, Branches, Subscription |

**Steps (a: new garage)**

1. Open the Pending garage. Review details.
2. Approve. The status becomes Trial when the subscription is a trial, otherwise Active, and approval time and approver are recorded.

**Steps (b: change request)**

1. The garage edits its name or GSTIN (Garage Profile), a branch GSTIN or the primary branch's address (Branches). The change is saved as a request; the live value stays until approved.
2. CarVolf opens Pending Approvals, compares current and requested values.
3. Approve (optional note) or Reject (reason required).

```mermaid
stateDiagram-v2
  [*] --> pending : Garage files change
  pending --> approved : Approved, value applied
  pending --> rejected : Rejected with reason
  approved --> [*]
  rejected --> [*]
```

| ID | Rule | Status |
| --- | --- | --- |
| BR-011 | Only a Pending garage can be approved; a Pending garage can't be activated, deactivated or suspended until approved | Verified |
| BR-012 | Deactivating or suspending a garage needs a reason, which the garage sees in its activity log | Verified |
| BR-013 | The requested value is re-validated at approval (for example the city must be in the requested state) | Verified |
| BR-014 | If the live value changed after the request was filed, approval is refused as stale until CarVolf reviews and approves again | Verified |
| BR-015 | A request that is already approved or rejected can't be decided again | Verified |
| BR-016 | Plan upgrade requests are shown read-only; plan changes are made in Garages → Subscription | Verified |
| BR-017 | Archive, restore and erase need the garage code typed to confirm; erase is permanent and only for an archived garage | Verified (Super Admin only) |

**Exceptions:** the target record was deleted after filing ("Reject the request instead"); a requested plan no longer offered.

### WF-03 Branch Creation and Management

| Field | Detail |
| --- | --- |
| Purpose | Add and maintain a garage's branches, their hours, facilities and bays |
| Trigger | Garage opens a new location, or changes details of one |
| Actors | Holder of *Branches · Create* / *Branches · Edit* (Garage Admin by default) |
| Preconditions | Plan's branch allowance not reached (to add) |
| Approval | Branch GSTIN and the primary branch's address go to CarVolf (WF-02); everything else saves directly |
| Success | Branch saved; available in the branch switcher for staff assigned to it |
| Failure | Plan limit reached; validation error |
| Related modules | Branches, Staff (branch assignment), Subscription |

**Steps:** Branches → Add Branch → name, address, contact, GSTIN → save. Then set business hours, facilities and bays (WF-13) on the branch's tabs.

| ID | Rule | Status |
| --- | --- | --- |
| BR-018 | A garage can have as many branches as its plan allows; with no live subscription the allowance is 1 | Verified |
| BR-019 | The primary branch's address is the garage's registered address; changing it needs CarVolf approval | Verified |
| BR-020 | Branch-scoped work (job cards, stock, invoices, payments) belongs to one branch; customers and vehicles are shared across the garage's branches | Verified |
| BR-021 | Inter-branch stock transfer | **Proposed** (Business plan, Release 2) |

**Validations:** "Your plan allows N branches. Upgrade to add more."

### WF-04 Staff Onboarding

| Field | Detail |
| --- | --- |
| Purpose | Add a person to the garage, give them a role, branches and (optionally) a login |
| Trigger | New employee joins |
| Actors | Holder of *Staff · Create*; *Staff · Settings* for login access and permissions |
| Preconditions | Plan's active staff limit not reached |
| Approval | None |
| Success | Staff record exists (code `EMP-…`); with login access, the person can sign in after setting a password |
| Failure | Staff limit reached; email already used by another staff member of this garage; validation |
| Related modules | Staff, Branches, document 03 |

**Steps**

1. Staff → Add Staff: name, mobile, email, role, branches (one home branch), employment details.
2. Optional: **Give Login Access** creates a one-time set-password link (72 hours). The admin shares it (for example on WhatsApp).
3. The person sets a password and signs in to their home branch.
4. Later: edit, deactivate/reactivate, reset access, delete (soft).

```mermaid
stateDiagram-v2
  [*] --> no_login : Added without login
  no_login --> invite_pending : Give Login Access
  invite_pending --> can_sign_in : Password set
  invite_pending --> invite_pending : Reset Access (new link)
  can_sign_in --> deactivated : Deactivate
  deactivated --> can_sign_in : Reactivate (staff limit)
  can_sign_in --> deleted : Delete (soft)
  deactivated --> deleted
```

| ID | Rule | Status |
| --- | --- | --- |
| BR-022 | Active staff can't exceed the plan's staff limit (adding and reactivating) | Verified |
| BR-023 | At least one active Garage Admin who can sign in must remain | Verified |
| BR-024 | Nobody can deactivate or delete themselves or change their own permissions | Verified |
| BR-025 | Deleting keeps the name on past records and detaches the login | Verified |
| BR-026 | Staff without a login (helpers, drivers) can be assigned work and appear in history | Verified |
| BR-027 | Email invites and password reset by email | **Proposed** (needs an email provider) |

All other staff rules: document 03, sections 11 and 19.

---

## 3. Customers and vehicles

### WF-05 Customer Registration

| Field | Detail |
| --- | --- |
| Purpose | Record a customer once, for every branch of the garage |
| Trigger | New customer at the counter, at check-in, or while adding a vehicle |
| Actors | Holder of *Customers · Create* (Garage Admin, Manager, Service Advisor, Receptionist) |
| Preconditions | None |
| Approval | None |
| Success | Customer saved with a code (`CU-…`) |
| Failure | Validation error |
| Related modules | Customers, Vehicles, Check-In, Invoices |

**Steps:** Customers → Add (or inline from Vehicle / Check-In) → type (individual, business, fleet), name, mobile, optional email, gender, address, state and city, preferred channel (WhatsApp, phone, email, SMS) → save.

| ID | Rule | Status |
| --- | --- | --- |
| BR-028 | Customers belong to the garage and are shared by all its branches | Verified |
| BR-029 | Mobile must be a 10-digit Indian number starting 6–9; stored as +91… | Verified |
| BR-030 | Duplicate mobile numbers are allowed after the user confirms (shared family numbers) | Verified |
| BR-031 | Business and fleet customers need a company name | Verified |
| BR-032 | Customer consent for WhatsApp and SMS messages recorded before any message is sent | **Proposed** (needed before WF-27 sends anything) |

**Validations:** "Enter a 10-digit mobile number starting with 6–9." · "Enter the company name for business and fleet customers."

### WF-06 Vehicle Registration and Linking

| Field | Detail |
| --- | --- |
| Purpose | Record a vehicle and link it to its owner |
| Trigger | New vehicle at check-in or at the counter |
| Actors | Holder of *Vehicles · Create* |
| Preconditions | Owner exists or is added in the same flow |
| Approval | None |
| Success | Vehicle saved, linked to one customer, with a QR sticker for its public history page |
| Failure | Registration already exists in the garage; validation |
| Related modules | Vehicles, Customers, Check-In, Vehicle Master |

**Steps:** Vehicles → Add → registration number → make, model, variant (from the Vehicle Master or typed) → year, fuel, transmission, colour, VIN, engine number, odometer → insurance, PUC, RC, warranty and next service dates → owner → save.

| ID | Rule | Status |
| --- | --- | --- |
| BR-033 | A registration number is unique within a garage | Verified (database index) |
| BR-034 | Registration is normalised to `RJ14-UF-9666` or BH series `26BH-9666-VV` (since 17 Dec 2026; before, `RJ-14-UF-9666` and `26-BH-9666-VV`) | Verified |
| BR-035 | A vehicle has exactly one current owner | Verified |
| BR-036 | VIN is 11–17 characters without I, O or Q; year 1950 to next year; odometer 0–2,000,000 km | Verified |
| BR-037 | Each check-in updates the vehicle's odometer reading | Verified |
| BR-038 | Odometer at check-in can't be lower than the vehicle's last reading without a reason | **Proposed [Confirm]** |

**Validations:** "Enter a registration like RJ14-UF-9666 or 26BH-9666-VV." · "Enter the 17-character VIN (chassis number)." · "Choose the owner, or add a new customer."

### WF-07 Customer and Vehicle Management

| Field | Detail |
| --- | --- |
| Purpose | Keep customer and vehicle records current: edit, change owner, mark inactive, archive |
| Trigger | Details change; vehicle sold; customer leaves |
| Actors | *Customers · Edit/Delete*, *Vehicles · Edit/Delete* |
| Preconditions | Record exists in the garage |
| Approval | None |
| Success | Change saved and logged |
| Failure | Record in use by an open visit (archive); same owner chosen (change owner) |
| Related modules | Customers, Vehicles |

| ID | Rule | Status |
| --- | --- | --- |
| BR-039 | Changing owner moves the vehicle to the new customer; past visits and invoices keep the customer they were billed to | Verified |
| BR-040 | A vehicle can be marked Active or Inactive; the vehicle list shows In Workshop while it has an open visit | Verified |
| BR-041 | A customer or vehicle with a vehicle in the workshop can't be archived | Verified |
| BR-042 | Archiving keeps the record's history, invoices and documents | Verified |
| BR-043 | Merging duplicate customers | **Proposed** |

**Validations:** "This customer has a vehicle in the workshop. Close the job first." · "This vehicle is in the workshop. Close the job first." · "X already owns this vehicle."

---

## 4. Service operations

### WF-08 Vehicle Inspection

| Field | Detail |
| --- | --- |
| Purpose | Check the vehicle component by component and turn findings into work |
| Trigger | Advisor sends a checked-in visit to inspection |
| Actors | *Check-In · Edit* (send), *Inspections · Edit* (fill, finish); inspector is a staff member |
| Preconditions | Inspections step on; visit at Checked In; no inspection already in progress for the visit |
| Approval | None |
| Success | Inspection completed (`INS-…`); job card opened from actioned rows; visit In Service |
| Failure | Rows without a result; visit closed |
| Related modules | Inspections, Check-In, Job Cards, Estimates, RWR |

**Steps**

1. Check-In → Send to Inspection: an inspection with the default checklist (one row per component), visit → Inspection.
2. Inspector marks each row **OK**, **Attention** or **Issue**, adds notes, photos, the action and (for Replace) the part.
3. Finish: every row needs a result. Actioned rows become job card tasks; Replace rows with a part become job card part lines (stock reserved). Visit → In Service. If the visit has an estimate the customer has not approved, no job card opens and the visit goes to Estimate instead.
4. Alternatively the advisor sends the visit to Estimate first, or marks RWR.

```mermaid
stateDiagram-v2
  [*] --> draft : Sent to inspection
  draft --> completed : Every row has a result
  completed --> [*]
```

| ID | Rule | Status |
| --- | --- | --- |
| BR-044 | One inspection in progress per visit | Verified |
| BR-045 | A completed inspection can't be changed | Verified |
| BR-046 | Finishing needs a result on every row | Verified |
| BR-047 | If the visit already has a job card (for example a pre-delivery inspection), finishing doesn't open another | Verified |
| BR-047a | While the visit has a draft or sent estimate, finishing opens no job card and reserves no stock; the advisor adds the findings to the estimate and its approval opens the job card | Verified |
| BR-048 | Inspection types: pre-service, insurance survey, pre-delivery, diagnostics, full | Verified (stored) |

**Validations:** "N items have no result. Mark each one OK, Attention or Issue." · "A part on the checklist is no longer in the catalogue. Pick it again."

### WF-09 Service Order Creation (Check-In)

The "service order" is the visit (job) and its Job ID. It is opened by Check-In, or by Create Job Card in garages that don't use Check-In.

| Field | Detail |
| --- | --- |
| Purpose | Open a visit for a vehicle and record its condition on arrival |
| Trigger | Vehicle arrives (walk-in, appointment, pick-up or tow-in) |
| Actors | *Check-In · Create* (Service Advisor, Receptionist); or *Job Cards · Create* |
| Preconditions | Vehicle and owner exist (WF-05, WF-06); branch is active; no open visit for the vehicle |
| Approval | None |
| Success | Job created with a Job ID, stage Checked In (or In Service for Create Job Card) |
| Failure | Vehicle already has an open visit; missing odometer or complaint |
| Related modules | Check-In, Vehicles, Customers, Job Cards, Inspections, Estimates |

**Steps**

1. Check-In → search by registration or mobile; add the vehicle if new.
2. Record: source, odometer in, customer complaint, service advisor, photos and belongings.
3. Save: Job ID allocated; visit → Checked In; vehicle odometer updated.
4. Next: Send to Inspection (WF-08), Send to Estimate (WF-14), or Return Without Repair (WF-30).

**Alternative (Create Job Card):** one page with the check-in fields, engineer, expected delivery and the services, parts and charges. Creates the job and its job card together; visit goes straight to In Service.

| ID | Rule | Status |
| --- | --- | --- |
| BR-049 | One open visit per vehicle; a second needs an explicit override | Verified |
| BR-050 | Odometer in (whole km, ≥ 0) and customer complaint are required | Verified |
| BR-051 | The branch must be active and in the garage; the advisor must be active staff | Verified |
| BR-052 | Job IDs are the garage code + `_` + a running number that never repeats | Verified |

**Validations:** "RJ14-CB-7781 already has an open job, CVG001_0142." · "Enter the odometer reading in km." · "Enter the customer's complaint."

### WF-10 Job Card Management

| Field | Detail |
| --- | --- |
| Purpose | Plan and track the workshop work for a visit: tasks, services, parts, charges |
| Trigger | Inspection completed, estimate approved, or Create Job Card |
| Actors | *Job Cards · Create/Edit*; *Job Cards · Settings* to reopen; *Inventory · Create* to raise a PO |
| Preconditions | Visit open; one job card per visit |
| Approval | Customer approval through the estimate (WF-15, WF-17) when the garage uses estimates |
| Success | Job card completed and locked |
| Failure | Pending parts or open tasks at Work Complete |
| Related modules | Job Cards, Inventory, Purchase Orders, Estimates, QC, Invoices |

```mermaid
stateDiagram-v2
  [*] --> received : Job card opened
  received --> in_progress : Start
  in_progress --> awaiting_parts : A part line is short
  awaiting_parts --> in_progress : Parts reserved
  in_progress --> paused : Pause
  awaiting_parts --> paused : Pause
  paused --> in_progress : Resume
  in_progress --> awaiting_qc : Work complete (QC on)
  in_progress --> completed : Work complete (QC off)
  awaiting_qc --> completed : QC pass
  awaiting_qc --> in_progress : QC fail (rework tasks)
  completed --> in_progress : Reopen (reason, no issued invoice)
  completed --> delivered : Released at gate
  received --> rwr
  in_progress --> rwr
  received --> cancelled
  in_progress --> cancelled
```

| ID | Rule | Status |
| --- | --- | --- |
| BR-053 | One job card per visit (`JC-…`); its source is inspection, estimate or manual | Verified |
| BR-054 | Adding a part line reserves stock at the job's branch; if short, the line is Pending and the job card moves to Awaiting Parts | Verified |
| BR-055 | When enough stock arrives (PO receipt), Pending lines on waiting job cards at that branch are reserved, oldest job card first | Verified |
| BR-056 | A fitted (issued) part line can't be removed, and its quantity can't go below what was fitted | Verified |
| BR-057 | A completed job card is locked; services and parts can't change until it is reopened | Verified |
| BR-058 | Reopening needs *Job Cards · Settings*, a reason, and no issued invoice for the visit (void it first) | Verified |
| BR-059 | RWR or cancel releases every reservation; fitted parts stay issued (return them with a stock adjustment) | Verified |
| BR-060 | Raise PO for shortages creates a draft PO for (quantity − reserved), less what is already on open POs for this job card | Verified |
| BR-061 | Recommendations for future work are kept on the vehicle and resolved by a later visit | Verified |

### WF-11 Service Assignment

| Field | Detail |
| --- | --- |
| Purpose | Assign the engineer, the bay and the expected delivery time |
| Trigger | Job card opened, or plan changes |
| Actors | *Job Cards · Edit* (advisor, manager) |
| Preconditions | Job card not delivered, RWR or cancelled |
| Approval | None |
| Success | Assignment saved; timeline entry lists what changed |
| Failure | Engineer not active; bay not active at the job's branch |

| ID | Rule | Status |
| --- | --- | --- |
| BR-062 | The engineer must be an active staff member of the garage | Verified |
| BR-063 | The bay must be active and at the job's branch | Verified |
| BR-064 | Only an engineer whose role holds *Job Cards · Edit* can be assigned | **Proposed** (any active staff member can be assigned today) |
| BR-065 | Warn when the engineer already has more than N open job cards | **Proposed [Confirm] N** |

### WF-12 Technician Workflow

| Field | Detail |
| --- | --- |
| Purpose | The engineer's day: start the job, work through tasks, fit parts, finish |
| Trigger | Job card assigned |
| Actors | Technician (*Job Cards · View/Edit*, *Inspections · View/Edit*) |
| Preconditions | Job card at Received, In Progress or Awaiting Parts |
| Approval | None for planned work; additional work goes through WF-17 |
| Success | Work Complete accepted |
| Failure | Pending parts or open tasks |

**Steps**

1. Open the job card (tablet layout) → **Start** (Received → In Progress).
2. Move each task Pending → In Progress → Done (or Skipped).
3. Pause with a reason when blocked; Resume to continue.
4. Ask the advisor for additional work when a new fault is found (WF-17).
5. **Work Complete** (WF-16).

| ID | Rule | Status |
| --- | --- | --- |
| BR-066 | Tasks can't be updated while the job card is paused | Verified |
| BR-067 | Only work in progress (In Progress or Awaiting Parts) can be paused | Verified |
| BR-068 | A technician sees every job card in the branches they can see, not only their own | Verified (rights are per module) |
| BR-069 | A "My Job Cards" default view for technicians | **Proposed** |

### WF-13 Workshop Bay Management

| Field | Detail |
| --- | --- |
| Purpose | Keep each branch's bays (lifts, flat bays, detailing, EV) and use them on job cards |
| Trigger | Branch setup or a change in the workshop |
| Actors | *Branches · Edit* (bays); *Job Cards · Edit* (assign) |
| Preconditions | Branch exists |
| Success | Bay available for assignment |
| Failure | Duplicate name in the branch; deleting a bay in use |
| Related modules | Branches, Job Cards, Workshop Monitor (Release 3) |

| ID | Rule | Status |
| --- | --- | --- |
| BR-070 | Bay names are unique within a branch; types: flat, hydraulic lift, detailing, EV | Verified |
| BR-071 | A bay used on job cards can't be deleted; mark it inactive instead | Verified |
| BR-072 | Inactive bays can't be assigned | Verified |
| BR-073 | One open job card per bay at a time (or a warning when a bay is double-booked) | **Proposed [Confirm]** (not checked today) |
| BR-074 | A live bay board (occupancy, time in bay) | **Proposed** (Workshop Monitor, Release 3) |

**Validations:** "This bay is on work orders. Mark it inactive instead." · "Bay not found at this branch."

---

## 5. Estimates, execution and billing

### WF-14 Estimate Creation

| Field | Detail |
| --- | --- |
| Purpose | Price the work for the customer before it starts |
| Trigger | Advisor creates an estimate from the vehicle, or sends a visit to estimate (from Check-In or Inspection) |
| Actors | *Estimates · Create/Edit* (Service Advisor, Manager, Garage Admin) |
| Preconditions | Vehicle in the garage, or registered on the way; no estimate yet for the visit (later changes are versions) |
| Approval | Customer approval (WF-15) |
| Success | Estimate saved (`EST-…`) and sent; status Awaiting Approval with a valid-until date |
| Failure | No lines; part or service not in the garage's catalogue |
| Related modules | Estimates, Job Cards, Inventory (parts catalogue), Settings (GST, validity) |

**Steps**

1. Estimates → Create Estimate: find or register the vehicle, confirm the customer, enter the odometer. Saving opens the visit (Job ID) and the estimate together. For a visit already open, use Choose an Open Job or start from the visit. Lines: catalogue services, parts from inventory, service and other charges; quantity, price, discount, GST rate.
2. **Save** (Draft) or **Save & Send**. Saving the first estimate moves a checked-in visit to Estimate.
3. **Send**: status Awaiting Approval; valid until = today + the garage's validity days (Settings, default 15).
4. Print or share with the customer.

```mermaid
stateDiagram-v2
  [*] --> draft : Saved
  draft --> sent : Send
  sent --> approved : Customer approves
  sent --> rejected : Customer declines (reason)
  sent --> expired : Past valid-until (derived)
  approved --> draft : Edited (new version)
  rejected --> draft : Edited (new version)
  sent --> draft : Edited (new version)
  expired --> draft : Revised (new version)
```

| ID | Rule | Status |
| --- | --- | --- |
| BR-075 | One estimate number per visit; editing a sent, approved or rejected estimate keeps it unchanged and creates a new draft version with the same number | Verified |
| BR-076 | Up to 99 versions per estimate; after that a new visit is needed | Verified |
| BR-077 | Only the current version can be changed or decided | Verified |
| BR-078 | At least one line; every line needs a description and a valid price; parts must be in the garage's catalogue; services in the branch's catalogue | Verified |
| BR-079 | Lines are priced in paise; tax = taxable × rate; CGST+SGST inside the branch's state, IGST otherwise | Verified |
| BR-080 | Expired is derived (Awaiting Approval and past valid-until), never stored | Verified |
| BR-081 | A closed visit's estimate can't change | Verified |
| BR-082 | Estimate creation reserves no stock | Verified |
| BR-083 | Discount above a set percentage needs Manager approval | **Proposed [Confirm]** (document 03, PERM-085) |

**Validations:** "Add at least one service, part or charge." · "X isn't in the parts catalogue. Choose the part from inventory." · "X isn't in this branch's service catalogue." · "EST-0012 has reached 99 versions. Start a new visit for further changes."

### WF-15 Estimate Approval and Rejection

| Field | Detail |
| --- | --- |
| Purpose | Record the customer's decision and act on it |
| Trigger | Customer replies (in person, phone or message) |
| Actors | Staff with *Estimates · Edit* record the decision; the customer decides |
| Preconditions | Estimate sent (Awaiting Approval), current version, not expired (to approve) |
| Approval | The customer's |
| Success | Approved: job card opened or updated, visit In Service. Rejected: visit returned without repair (before work) or work continues unchanged (mid-job) |
| Failure | Estimate expired, not sent, already decided |
| Related modules | Estimates, Job Cards, RWR, Inventory |

```mermaid
flowchart TD
  S[Estimate Awaiting Approval] --> D{Customer decision}
  D -->|Approve| X{Expired?}
  X -->|yes| R1[Refused: revise and send again]
  X -->|no| J{Job card exists?}
  J -->|no| N[Open job card from estimate<br/>reserve parts<br/>visit In Service]
  J -->|yes| U[Sync job card lines to estimate<br/>reservations grow or shrink]
  D -->|Reject + reason| K{Job card exists?}
  K -->|no| RWR[Return Without Repair at estimate stage]
  K -->|yes| C[Record rejection<br/>work continues as before]
```

| ID | Rule | Status |
| --- | --- | --- |
| BR-084 | A decision can be recorded only on a sent estimate | Verified |
| BR-085 | An expired estimate can't be approved; revise it to confirm prices, then send again | Verified |
| BR-086 | Rejection needs a reason (cost too high, repair elsewhere, diagnosis only, parts unavailable, time too long, other); Other needs a note | Verified |
| BR-087 | Approval with no lines is refused | Verified |
| BR-088 | Customer approves or rejects through a link or WhatsApp; the decision is recorded with time and channel | **Proposed** (PRD PR-066) |

### WF-16 Service Execution

| Field | Detail |
| --- | --- |
| Purpose | Finish the work, fit parts, and hand over to QC or billing |
| Trigger | Technician taps Work Complete |
| Actors | *Job Cards · Edit*; QC Inspector (*QC · Create*) |
| Preconditions | Job card in progress; no pending parts; every task done or skipped |
| Approval | QC pass when QC is on |
| Success | Job card completed and locked; visit Ready for Delivery; draft invoice created |
| Failure | Pending parts, open tasks, paused or not started |
| Related modules | Job Cards, QC, Inventory, Invoices, Delivery |

**Steps**

1. Work Complete: reserved parts are issued (stock ledger: used in service).
2. **QC on:** job card Awaiting QC, visit Quality Check. The inspector marks every checklist item pass or fail and submits (attempt number kept).
   - **Pass:** job card Completed and locked, visit Ready for Delivery, draft invoice created.
   - **Fail:** job card back to In Progress with a rework task per failed item, visit In Service.
3. **QC off:** completed, locked, Ready for Delivery and draft invoice in one step (the timeline records that QC was skipped).

| ID | Rule | Status |
| --- | --- | --- |
| BR-089 | Work Complete is refused while any part is pending or any task is open, paused or not started | Verified |
| BR-090 | Whether QC applies comes from the garage's settings on the server, never from the screen | Verified |
| BR-091 | Every QC checklist item must be marked pass or fail; QC score = share of items passed | Verified |
| BR-092 | Only job cards Awaiting QC can be checked | Verified |
| BR-093 | A job card left Awaiting QC after QC was switched off can be completed without QC | Verified |

**Validations:** "Waiting for 2 parts: Brake pads — front, Engine oil 5W-30." · "Work on JC-0062 hasn't started." · "JC-0062 is paused. Resume it first."

### WF-17 Additional Work Approval

| Field | Detail |
| --- | --- |
| Purpose | Get the customer's approval for work found after the job started |
| Trigger | Technician or advisor finds an extra repair mid-job |
| Actors | Technician (reports), advisor (*Estimates · Edit*), customer |
| Preconditions | Visit In Service with a job card; estimate exists |
| Approval | Customer approval of the new estimate version |
| Success | Job card lines updated to the approved version |
| Failure | Customer declines: the job card stays as it was |

**Steps**

1. Advisor edits the estimate: a new draft version is created (visit can move back to Estimate).
2. Send the new version; customer decides (WF-15).
3. Approve: job card lines are synced — matching lines take the new quantity and price, new lines are added (with tasks for services and labour), unissued lines the estimate dropped are removed, fitted lines stay. Visit back to In Service.
4. Reject: recorded; work continues on the existing job card.

| ID | Rule | Status |
| --- | --- | --- |
| BR-094 | Extra work changes the job card only through an approved estimate version when the garage uses Estimates | Verified (sync on approve) |
| BR-095 | A user with *Job Cards · Edit* can also add lines directly to an open, unlocked job card without a new estimate | Verified |
| BR-096 | Adding lines directly above a set amount requires a new estimate version (customer approval) | **Proposed [Confirm]** amount |

### WF-18 Invoice Generation

| Field | Detail |
| --- | --- |
| Purpose | Bill the customer with a GST-correct, numbered invoice |
| Trigger | Job card completed (draft created automatically), or a counter sale |
| Actors | *Invoices · Create* (draft, counter sale, reissue), *Invoices · Edit* (issue), *Invoices · Delete* (void) |
| Preconditions | Job invoice: visit at Ready for Delivery or later; Counter sale: parts in stock at the branch |
| Approval | None today; voiding needs a reason |
| Success | Invoice issued with the next number in the series; due date set |
| Failure | Job not completed; zero total; due date in the past; not enough stock (counter sale) |
| Related modules | Invoices, Payments, Job Cards, Inventory, Settings (GST, documents), Delivery |

**Steps**

1. Draft is created from the job card's lines on QC pass (or Work Complete with QC off). Counter sale: Invoices → New with branch, customer, vehicle (optional) and parts.
2. Review the draft: customer, vehicle, place of supply, lines, discounts, due date.
3. **Issue:** number allocated from the gap-free series, financial year and issue time stamped, due date set (today unless chosen). A counter sale's parts leave the branch store.
4. Print or share; UPI "Scan to Pay" QR with the exact balance when the branch has a UPI ID.
5. Correction: **Void** (reason) then **Reissue** (job invoices) as a new draft with the same lines.

```mermaid
stateDiagram-v2
  [*] --> draft : QC pass / Work complete / counter sale
  draft --> issued : Issue (number allocated)
  issued --> void : Void (reason, nothing paid)
  void --> [*] : Reissue creates a new draft (job invoices)
  state issued {
    [*] --> unpaid
    unpaid --> partial : Part payment
    partial --> paid : Balance paid
    unpaid --> paid : Full payment
  }
```

| ID | Rule | Status |
| --- | --- | --- |
| BR-097 | A job invoice can be issued only after the job card is completed (QC passed, or QC off) | Verified |
| BR-098 | An issued invoice is never edited; corrections are void and reissue; the voided number is kept and never reused | Verified |
| BR-099 | Invoice numbers are gap-free and allocated at issue inside the transaction; a rolled-back issue releases the number | Verified |
| BR-100 | GST on: tax invoice. GST off: payment memo with zero tax and its own number series | Verified |
| BR-101 | Same state as the branch GSTIN → CGST + SGST (odd paisa to SGST); different state → IGST; total rounded to the rupee with the round-off stored | Verified |
| BR-102 | One open invoice (draft or issued) per visit | Verified |
| BR-103 | Void is refused while any payment is allocated to the invoice; a reason (3–300 characters) is required | Verified |
| BR-104 | Job invoices never move stock (the job card already issued the parts); counter sales take stock at issue and put it back on void | Verified |
| BR-105 | Total must be more than zero; due date can't be in the past | Verified |
| BR-106 | Overdue is derived (issued, not paid, due date before today), never stored | Verified |
| BR-107 | Credit notes and refunds against an issued invoice | **Proposed** (PRD PR-080) |
| BR-108 | Invoice series resets each financial year (`INV/2026-27/0001`) for GST | **Proposed [Confirm]** (data model decision 2) |
| BR-109 | e-Invoice (IRN) for garages above the GST turnover threshold | **Proposed** |

**Validations:** "CVG001_0142 isn't completed yet. Invoice it once its Job Card is completed." · "The invoice total must be more than zero." · "INV-0052 has ₹2,000.00 paid against it; it can't be voided." · "Give a reason for voiding, e.g. Wrong customer."

### WF-19 Payment Collection

| Field | Detail |
| --- | --- |
| Purpose | Record money received and keep each invoice's balance right |
| Trigger | Customer pays at delivery, later, or in parts |
| Actors | *Payments · Create* (record), *Payments · Edit* (Pay Later), *Payments · Export* (outstanding) |
| Preconditions | Invoice issued, not void, with a balance |
| Approval | Pay Later (release unpaid) needs *Payments · Edit* (Manager, Accountant, Garage Admin) |
| Success | Payment saved with a receipt number (`RCT-…`); invoice Partial or Paid |
| Failure | Amount mismatch; amount above balance; missing reference |
| Related modules | Payments, Invoices, Delivery, Customers |

**Steps**

1. Record Payment from the invoice, Payments, or the delivery queue: amount, method (UPI, cash, card, bank transfer, cheque, net banking, wallet), reference, date.
2. Allocate the amount to one or more issued invoices of the same customer.
3. Save: receipt issued; each invoice's paid amount and status updated.
4. Or **Pay Later**: set a due date from today onwards; the vehicle can be delivered and the balance moves to Outstandings.

```mermaid
stateDiagram-v2
  [*] --> unpaid : Invoice issued
  unpaid --> partial : Payment < balance
  unpaid --> paid : Payment = balance
  partial --> paid : Remaining paid
  unpaid --> pay_later : Pay Later (due date)
  partial --> pay_later : Pay Later (due date)
  pay_later --> paid : Paid later
```

| ID | Rule | Status |
| --- | --- | --- |
| BR-110 | Amount more than zero; allocations must add up exactly to the amount (no unallocated advances in Release 1) | Verified |
| BR-111 | A payment can't exceed an invoice's balance; all invoices on a payment belong to the same customer | Verified |
| BR-112 | Cheque, bank transfer and net banking need a reference (cheque number or UTR) | Verified |
| BR-113 | Payment date can't be in the future | Verified |
| BR-114 | Payments only against issued invoices; a draft must be issued first | Verified |
| BR-115 | Outstanding ageing (0–30, 31–60, 61–90, 90+ days) uses the due date | Verified |
| BR-116 | Advances (money taken before the invoice) | **Proposed** |
| BR-117 | Refunds and bounced cheques (statuses exist in the schema; no workflow) | **Proposed** |
| BR-118 | Payment reminders to customers for overdue balances | **Proposed** (needs messaging, Release 2) |

**Validations:** "The amounts against invoices (₹4,000.00) must add up to ₹4,500.00." · "INV-0052 has only ₹1,200.00 due." · "Enter the transaction reference (UTR)." · "Issue the invoice before recording a payment."

### WF-20 Expense Management

**Status: Not available.** The product has no expense records, categories or approvals. Garage running costs (rent, salaries, utilities) are kept outside CarVolf today. Parts purchases are tracked through purchase orders and Part In (WF-23, WF-24), but supplier bills and payments to suppliers are not.

Everything below is **Proposed** and needs confirmation before design.

| Field | Proposed detail |
| --- | --- |
| Purpose | Record what the garage spends, to see profit per month and per branch |
| Trigger | A bill is paid or received |
| Actors | Accountant (record), Garage Admin (approve) |
| Preconditions | Expense categories set up per garage |
| Approval | Expenses above a set amount need Garage Admin approval **[Confirm]** |
| Success | Expense recorded against a branch, category and date, with the bill attached |
| Related modules | New *Expenses* module, Reports, Inventory (supplier bills) |

```mermaid
stateDiagram-v2
  [*] --> draft : Recorded
  draft --> submitted
  submitted --> approved : Approver
  submitted --> rejected : Approver (reason)
  approved --> paid : Payment recorded
```

| ID | Rule | Status |
| --- | --- | --- |
| BR-119 | Expense module with categories, branch, amount, GST input, bill attachment | **Proposed [Confirm]** |
| BR-120 | Supplier bills from goods received, with payments to suppliers and supplier balances | **Proposed [Confirm]** |
| BR-121 | Approval threshold for expenses | **Proposed [Confirm]** |

---

## 6. Inventory and purchasing

```mermaid
flowchart TD
  subgraph IN[Stock in]
    PO[PO receipt<br/>WF-24] --> L
    PI[Part In without PO<br/>WF-24] --> L
    ADJA[Adjustment +<br/>correction, customer return] --> L
  end
  L[(stock_movement ledger<br/>+ stock_level per branch)]
  subgraph OUT[Stock out]
    L --> USE[Fitted on job card<br/>used in service]
    L --> CS[Counter sale<br/>invoice issued]
    L --> ADJR[Adjustment −<br/>damaged, correction]
  end
  JC[Job card part line] -. reserve / release .-> L
```

### WF-21 Inventory Management

| Field | Detail |
| --- | --- |
| Purpose | Keep the parts catalogue and the stock at each branch accurate |
| Trigger | New part, price change, stock movement |
| Actors | Store Keeper and Manager (*Inventory · Create/Edit/Delete*); others view |
| Preconditions | Part categories and brands from the CarVolf list or the garage's own |
| Approval | None today |
| Success | Part saved; stock levels and ledger agree |
| Failure | Duplicate part number; invalid quantity |
| Related modules | Inventory, Job Cards, Invoices (counter sale), Purchase Orders, Settings → Parts Master |

| ID | Rule | Status |
| --- | --- | --- |
| BR-122 | Parts are per garage; stock is per part per branch (on hand, reserved, rack and shelf) | Verified |
| BR-123 | Part number unique within the garage among live parts | Verified (database index) |
| BR-124 | Available = on hand − reserved; on hand ≥ 0, reserved ≥ 0, reserved ≤ on hand at all times | Verified |
| BR-125 | Stock changes only through the stock service, which writes a signed ledger row (reason and reference) and updates the level in the same transaction; no screen edits stock directly | Verified |
| BR-126 | Low stock = available at or below the part's reorder level; inventory staff of the branch are notified once, when stock crosses the level | Verified |
| BR-127 | Quantities are exact decimals (no floating-point) | Verified |
| BR-128 | GST rate chosen from the allowed list; part types part, consumable, tool, other | Verified |
| BR-129 | Deleting a part with history (stock movements, stock on hand, purchase order lines, or estimate, job card or invoice lines) archives it: hidden from the catalogue and every picker, ledger and documents kept, restorable from Parts Catalogue → Archived. A part that never moved is deleted for good. Refused while the part is still to be issued on an open job card (since 21 Dec 2026; permanent delete of every part from 9 to 21 Dec 2026) | Verified |
| BR-130 | Stock valuation (FIFO or weighted average) and margin reports | **Proposed** |

### WF-22 Supplier Management

| Field | Detail |
| --- | --- |
| Purpose | Keep the suppliers a garage buys parts from |
| Trigger | New supplier or change of details |
| Actors | *Inventory · Create/Edit/Delete* |
| Success | Supplier available on purchase orders and Part In |
| Failure | Duplicate name |

| ID | Rule | Status |
| --- | --- | --- |
| BR-131 | Supplier names are unique in the garage, ignoring case, among live suppliers | Verified |
| BR-132 | An inactive supplier can't be used on a new purchase order | Verified |
| BR-133 | A default supplier receives purchase orders raised automatically from job card shortages | Verified |
| BR-134 | Supplier GSTIN validation and supplier ledger | **Proposed** (with BR-120) |

### WF-23 Purchase Order Creation and Approval

| Field | Detail |
| --- | --- |
| Purpose | Order parts from a supplier for a branch |
| Trigger | Low stock, job card shortage, or planned buying |
| Actors | *Inventory · Create* (draft), *Inventory · Edit* (place, receive), *Inventory · Delete* (cancel) |
| Preconditions | Supplier active (or a default supplier); parts in the catalogue |
| Approval | **None today:** whoever holds *Inventory · Edit* places the order |
| Success | PO placed (`PO-…`), status Pending |
| Failure | No lines; inactive supplier; invalid quantity or cost |
| Related modules | Purchase Orders, Suppliers, Inventory, Job Cards |

**Steps**

1. Purchase Orders → New: supplier, branch, parts, quantities, unit costs (blank = the part's purchase price). Job cards raise their own draft PO for every stocked part (in stock or not) with the default supplier; **Create PO** on the job card raises it when that was skipped.
2. Save as Draft; edit while Draft.
3. **Place**: status Pending; the order can no longer be edited.
4. Receive goods (WF-24) or Cancel.

```mermaid
stateDiagram-v2
  [*] --> draft : Created / raised from job card
  draft --> pending : Place
  draft --> cancelled : Cancel
  pending --> cancelled : Cancel (nothing received)
  pending --> partially_received : Receive part
  pending --> received : Receive all
  partially_received --> received : Receive rest
  received --> [*]
  cancelled --> [*]
```

| ID | Rule | Status |
| --- | --- | --- |
| BR-135 | A PO needs at least one line; quantity more than zero; unit cost a whole number of paise ≥ 0 | Verified |
| BR-136 | Only a draft can be edited; only a draft can be placed | Verified |
| BR-137 | Cancel only from Draft or Pending, and only if nothing has been received | Verified |
| BR-138 | A PO raised from a job card is linked to it and can't be deleted | Verified |
| BR-139 | POs above a set amount need Manager or Garage Admin approval before they are placed (new status *Awaiting Approval*) | **Proposed [Confirm]** amount |
| BR-140 | Send the placed PO to the supplier as PDF or WhatsApp | **Proposed** |

**Validations:** "Add at least one part." · "PO-0004 has been placed and can't be edited." · "Goods have been received against PO-0004, so it can't be cancelled." · "No default supplier is set. Choose a supplier."

### WF-24 Goods Receiving

| Field | Detail |
| --- | --- |
| Purpose | Put received parts into stock at the right branch |
| Trigger | Delivery from a supplier |
| Actors | *Inventory · Edit* (Store Keeper) |
| Preconditions | (a) PO Pending or Partially Received; (b) Part In: none |
| Approval | None |
| Success | Stock on hand increases; ledger row with reason *purchase receipt*; waiting job cards reserved |
| Failure | Quantity above what is outstanding; nothing entered |
| Related modules | Purchase Orders, Inventory (Part In), Job Cards |

**Steps (a: against a PO)**

1. Open the PO → Receive. Enter the quantity received (and unit cost) per line.
2. Save: each line goes into stock at the PO's branch; received quantity moves up; PO becomes Partially Received or Received.
3. In the same transaction, open job cards at that branch waiting for these parts get their pending lines reserved, oldest first, with a note on each visit's timeline.

**Steps (b: Part In without a PO)**

1. Inventory → Part In → Record Part In: parts, quantities, optional supplier and bill number.
2. Save: stock added at the active branch with one activity entry.

| ID | Rule | Status |
| --- | --- | --- |
| BR-141 | Received quantity can't exceed what is still outstanding on the line (database check backs it up) | Verified |
| BR-142 | At least one line must have a quantity; no line twice on one receipt; quantity ≥ 0 | Verified |
| BR-143 | Only placed orders (Pending, Partially Received) can be received | Verified |
| BR-144 | Every stock-in is listed on the Part In tab with source (PO or supplier and bill) and who recorded it | Verified |
| BR-145 | Short, damaged or wrong items recorded against the PO line with a return to supplier | **Proposed** |

**Validations:** "Only 4 of Brake pads — front is still to be received." · "Enter a quantity received for at least one part."

### WF-25 Stock Adjustments

| Field | Detail |
| --- | --- |
| Purpose | Correct stock for counts, damage and customer returns |
| Trigger | Stock count difference, damage, returned part |
| Actors | *Inventory · Edit* |
| Preconditions | Part exists at the branch |
| Approval | None today |
| Success | Ledger row with reason and note; level updated |
| Failure | Removal below reserved or below zero; reason not allowed for the direction |

| ID | Rule | Status |
| --- | --- | --- |
| BR-146 | Add reasons: correction, customer return. Remove reasons: damaged, correction | Verified |
| BR-147 | Quantity can't be zero; a removal can't take on hand below what is reserved for open job cards, or below zero | Verified |
| BR-148 | Note optional, up to 300 characters | Verified |
| BR-149 | Fitted parts taken back from a job are a separate "returned from service" movement | Verified (reason exists) |
| BR-150 | Note required on every removal | **Proposed [Confirm]** |
| BR-151 | Adjustments above a set quantity or value need Manager approval | **Proposed [Confirm]** (document 03, PERM-095) |
| BR-152 | Separate rights for receiving and adjusting | **Proposed** (document 03, PERM-123) |

**Validations:** "2 is reserved for open job cards; only 1 can be removed." · "Pick a reason that matches the adjustment."

---

## 7. History, reminders and reporting

### WF-26 Customer Service History

| Field | Detail |
| --- | --- |
| Purpose | Show what was done to a vehicle and for a customer, for the garage and the car owner |
| Trigger | Advisor opens a vehicle or customer; customer scans the windscreen QR |
| Actors | Staff with *Vehicles · View* / *Customers · View*; the public (QR page) |
| Preconditions | Vehicle exists |
| Success | Visits, job cards, invoices and recommendations shown in date order |
| Related modules | Vehicles, Customers, Completed Jobs, Invoices |

| ID | Rule | Status |
| --- | --- | --- |
| BR-153 | Each visit keeps its full timeline (stage changes, estimate versions, assignments, QC attempts, payments, gate release) | Verified (`job_event`) |
| BR-154 | Completed Jobs lists delivered visits | Verified |
| BR-155 | The public QR page shows registration, recent services and next service date; no prices or personal data; rate-limited | Verified |
| BR-156 | History follows the vehicle, not the owner; after an ownership change the new owner sees the vehicle's past services | Verified (history is per vehicle) **[Confirm]** this is intended |
| BR-157 | Service history PDF to share with a buyer or insurer | **Proposed** |

### WF-27 Service Reminders

| Field | Detail |
| --- | --- |
| Purpose | Bring customers back for services and renewals |
| Trigger | A vehicle date (next service, insurance, PUC, RC, warranty) approaching |
| Actors | Advisor; customer |
| Preconditions | Dates entered on the vehicle |
| Status | **Partial**: reminder status is shown; nothing is sent |

| ID | Rule | Status |
| --- | --- | --- |
| BR-158 | Each date shows Not Set, Expired, Due Today, Due in N days (within 30 days) or OK, by the date in India | Verified |
| BR-159 | Next service is also kept as a reading in km | Verified (stored) |
| BR-160 | Next service date set at delivery from the service done (interval per service) | **Proposed [Confirm]** intervals |
| BR-161 | Reminders sent by WhatsApp or SMS at set offsets (for example 7 days before and on the day), only with consent (BR-032) | **Proposed** (Release 2: `reminder`, `message_log`) |
| BR-162 | A reminders queue for advisors to call customers due this week | **Proposed** |

### WF-28 Reports and Analytics

| Field | Detail |
| --- | --- |
| Purpose | Let owners and managers see how the garage is doing |
| Trigger | Daily review, month end, tax filing |
| Actors | Holders of *Overview · View* and each module's *Export* |
| Status | **Partial**: Overview dashboard and per-list CSV exports exist; the Reports module is Release 2 |

| ID | Rule | Status |
| --- | --- | --- |
| BR-163 | Overview shows the active branch's workload and money due, including engineer performance | Verified |
| BR-164 | Each list exports its filtered rows as CSV with the module's Export right; 20 exports per 10 minutes per person | Verified |
| BR-165 | CSV cells starting with = + - @ are escaped so spreadsheets don't run them | Verified |
| BR-166 | RWR report by period and reason; Outstandings by ageing bucket | Verified |
| BR-167 | Reports module: sales, GST (GSTR-1 ready), parts consumption, technician productivity, scheduled email | **Proposed** (Release 2) |

---

## 8. Supporting workflows

These are outside the list requested but complete the journey that invoices and payments depend on.

### WF-29 Delivery and Gate Release

| Field | Detail |
| --- | --- |
| Purpose | Hand the vehicle back only when the work is done and the bill is settled |
| Trigger | Visit reaches Ready for Delivery |
| Actors | *Ready to Deliver · Edit* (checklist, gate), *Ready to Deliver · Create* (gate pass) |
| Preconditions | Invoice issued and paid, or Pay Later |
| Success | Gate pass verified; visit Delivered and closed |
| Failure | Checklist incomplete; bill not settled; wrong code |

```mermaid
stateDiagram-v2
  [*] --> ready : Visit Ready for Delivery, bill settled
  ready --> gate_pass_issued : Checklist complete, ID last 4, odometer out
  gate_pass_issued --> delivered : Scan or OTP matches
  gate_pass_issued --> ready : Job card reopened (passes revoked)
  delivered --> [*]
```

| ID | Rule | Status |
| --- | --- | --- |
| BR-168 | A visit waits under Payments until its invoice is issued and paid or Pay Later | Verified |
| BR-169 | Gate pass only with every handover check ticked (washed, belongings returned, old parts handed over, keys and documents) | Verified |
| BR-170 | Odometer out can't be less than at check-in; receiver's ID recorded as last 4 characters only | Verified |
| BR-171 | Release only on a matching scan token or OTP; 5 wrong OTPs lock the pass; pass expiry from Settings | Verified |
| BR-172 | The checklist locks once a gate pass is issued | Verified |

### WF-30 Return Without Repair (RWR)

| Field | Detail |
| --- | --- |
| Purpose | Close a visit where the customer takes the vehicle back unrepaired, and follow up |
| Trigger | Customer declines at check-in, inspection, estimate, job card or delivery |
| Actors | *RWR · Create* (mark), *RWR · Edit* (follow-up, hand back) |
| Success | RWR case with stage and reason; reservations released; follow-up tracked |

| ID | Rule | Status |
| --- | --- | --- |
| BR-173 | Reason required: cost too high, repair elsewhere, diagnosis only, parts unavailable, time too long, other | Verified |
| BR-174 | RWR at delivery only before the vehicle exits | Verified |
| BR-175 | Follow-up outcomes: not contacted, will return, not interested, returned; closed once the customer returns | Verified |
| BR-176 | A returning customer starts a new visit linked to the RWR visit | Verified |
| BR-177 | Diagnosis or inspection charge billed on RWR | **Proposed [Confirm]** |

---

## 9. Summary of proposed rules

| Rule | Proposal | Area |
| --- | --- | --- |
| BR-010 | Self sign-up with phone OTP, pending approval | Onboarding |
| BR-021 | Inter-branch stock transfer | Inventory |
| BR-027 | Email invites and resets | Staff |
| BR-032 | Messaging consent per customer | Customers |
| BR-038 | Odometer lower than last reading needs a reason | Vehicles |
| BR-043 | Merge duplicate customers | Customers |
| BR-064, BR-065 | Assignable engineers by role; workload warning | Assignment |
| BR-069 | My Job Cards view | Technicians |
| BR-073, BR-074 | Bay double-booking check; bay board | Bays |
| BR-083 | Discount approval | Estimates |
| BR-088 | Customer approval by link | Estimates |
| BR-096 | Direct job card additions above an amount need customer approval | Additional work |
| BR-107 – BR-109 | Credit notes, FY invoice series, e-Invoice | Invoices |
| BR-116 – BR-118 | Advances, refunds and bounced cheques, payment reminders | Payments |
| BR-119 – BR-121 | Expense module, supplier bills, approval threshold | Expenses |
| BR-130 | Stock valuation | Inventory |
| BR-134 | Supplier ledger | Suppliers |
| BR-139, BR-140 | PO approval threshold; send PO to supplier | Purchasing |
| BR-145 | Short and damaged receipts, returns to supplier | Receiving |
| BR-150 – BR-152 | Required adjustment note; adjustment approval; split rights | Stock |
| BR-157 | Service history PDF | History |
| BR-160 – BR-162 | Service intervals, sent reminders, reminder queue | Reminders |
| BR-167 | Reports module | Reports |
| BR-177 | Diagnosis charge on RWR | RWR |

## 10. Open items requiring confirmation

| # | Item | Rules |
| --- | --- | --- |
| W-1 | Approval thresholds: discount %, PO amount, stock adjustment quantity or value, expense amount | BR-083, BR-139, BR-151, BR-121 |
| W-2 | Whether an Expenses module and supplier bills are in scope, and for which release | BR-119, BR-120 |
| W-3 | Invoice numbering by financial year | BR-108 |
| W-4 | Bay double-booking: block or warn | BR-073 |
| W-5 | Amount above which mid-job additions need customer approval | BR-096 |
| W-6 | Service intervals for next-service dates, and reminder offsets | BR-160, BR-161 |
| W-7 | Whether a new owner should see the vehicle's previous service history | BR-156 |
| W-8 | Diagnosis charge on RWR | BR-177 |
| W-9 | Odometer rollback handling | BR-038 |
