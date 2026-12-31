# Screen plan

One section per screen for Release 1, in build order. Every screen follows [the design system](../design/design-system.md): page header with actions on the right (primary last), stat cards only where the product document asks for them, DataTable for lists, side sheet for quick detail, full page for documents, and loading / empty / no-results / error / no-permission states.

**Spec format.** *Route · module key · who uses it* → purpose → layout → table → forms → rules → data → prototype notes → done when.

Module keys are the ones in `packages/config/src/modules.ts` (phase 1). "Rights" are view / create / edit / delete / export / settings.

---

## 1. Navigation and routes

Garage staff are the main audience, so the garage app uses root-level routes. The platform console lives under `/admin`. The baseline's `/dashboard/*` and `/portal/*` routes and `/register` are removed in phase 1.

### Garage app sidebar

| Group | Item | Route | R1 |
| --- | --- | --- | --- |
| Overview | Overview | `/overview` | ✓ |
| | Notifications | `/notifications` | R2 (bell in header in R1) |
| Service Operations | Check-In | `/check-in` | ✓ |
| | Inspections | `/inspections` | ✓ |
| | Estimates | `/estimates` | ✓ |
| | Job Cards | `/job-sheets` | ✓ |
| | Quality Control | `/qc` | ✓ |
| | Ready to Deliver | `/delivery` | ✓ |
| | RWR | `/rwr` | ✓ |
| | Completed Jobs | `/completed` | ✓ |
| | Pick & Drop · Appointments · Workshop Monitor | `/pick-drop` · `/appointments` · `/workshop` | R2 · R2 · R3 |
| Vehicles & Customers | Vehicles | `/vehicles` | ✓ |
| | Customers | `/customers` | ✓ |
| | Leads | `/leads` | R2 |
| Finance | Invoices | `/invoices` | ✓ |
| | Payments & Outstanding | `/payments` | ✓ |
| Inventory | Inventory (Parts · Purchase Orders · Suppliers) | `/inventory` | ✓ |
| | Reports · Documents | `/reports` · `/documents` | R2 |
| Engagement | Campaigns · Feedback · Membership | | R2 |
| Administration | Garage Profile | `/garage` | ✓ |
| | Staff | `/staff` | ✓ |
| | Branches | `/branches` | ✓ (single branch + bays) |
| | Settings | `/settings` | ✓ |
| | Subscription | `/subscription` | ✓ |

Header: page title area, branch switcher (when the user has more than one branch), global search (Job ID, registration, phone, invoice no.), notifications bell, profile menu (My Account, Sign Out).

**Global search** (since 21 Dec 2026; `GlobalSearch`, query in `packages/core/src/features/search`): a search button beside the profile (in the dark bar on phones) and Cmd/Ctrl+K open one box. Codes are compared on letters and digits only, so `mh 12 ab`, `CVG001 0142` and `0418` all match. It finds vehicles by registration, jobs by Job ID, invoices by number (drafts have none), and, when the query has no letters and at least 4 digits, customers by mobile plus the vehicles they own. Every query filters by `garageId`; a group shows only with the view right on the page it opens (Vehicles, Customers, Invoices; a job opens on its stage's page: Check-In, Job Card, QC, Ready to Deliver or Completed Jobs, falling back to the job card, and is left out when none is open). Up to 5 results a group; picking one opens the record in the same tab.

### Platform console sidebar (`/admin`)

Garages (Registered, Pending Approvals) · Plans (Catalogue, Plan Access) · Garage Features · Master Data (Vehicles, Locations, Facilities, Parts) · Admin Users · Branding.

### Public pages (no login)

`/v/[qrToken]`: vehicle service history from the windscreen sticker (registration, last services, next service date; no prices or personal data unless the garage enables it).

---

## 2. Prototype → new screen map

| Prototype file | New screen | Notes |
| --- | --- | --- |
| `login.dc.html` | `/login`, `/forgot-password`, `/reset-password` | Real reset by email; 2FA for platform admins in phase 8 |
| `index.dc.html` (shell) | App shell | Groups from module registry; role switching removed |
| `dashboard.dc.html` | `/overview` | Payments tab moves to `/payments` |
| `intake.dc.html` | `/check-in` | Was hidden; becomes the first step (D9) |
| `check-in.dc.html` | `/pick-drop` (R2) | Renamed (D9) |
| `inspections.dc.html` | `/inspections` | Persisted; priority kept |
| `estimates.dc.html` | `/estimates` | Persisted; real versions; search added |
| `work-orders.dc.html` | `/job-sheets` | One number scheme; parts reserve stock |
| `qc.dc.html` | `/qc` | Handover tab removed (D6); repair approvals become estimate versions |
| `delivery.dc.html` | `/delivery` | One invoice creator; OTP hashed |
| `rwr.dc.html` | `/rwr` | Stage split covers all five stages |
| `job-history.dc.html` | `/completed` | Real paid/balance from allocations |
| `vehicles.dc.html` | `/vehicles` | Quick actions wired; expiry fields are dates |
| `customers.dc.html` | `/customers` | Membership badge in R2 |
| `billing.dc.html` | `/invoices` | IGST, saved GSTIN/place of supply, drafts |
| `payments.dc.html` | `/payments` | Ageing from due date |
| `inventory.dc.html` | `/inventory` | Dashboard tab reachable; partial receipts; IDs not names |
| `staff.dc.html` | `/staff` | One role system; attendance in R2 |
| `branches.dc.html` | `/branches` | R1: one branch + bays + hours + bank/UPI |
| `settings.dc.html` | `/settings` | Users & Roles moves to `/staff` |
| `garage-profile.dc.html` | `/garage` | Business-detail changes → approval |
| `subscription.dc.html` | `/subscription` | Plan switch via request; no gateway in R1 |
| `super-admin.dc.html` | `/admin/garages`, `/admin/approvals`, `/admin/plans` | One garage list |
| `garage-features.dc.html` | `/admin/features` | Overrides can switch on or off |
| `admin-users.dc.html` | `/admin/users` | Invites by email; no default passwords |
| `vehicle-master.dc.html` | `/admin/master/vehicles` | Model edit bug fixed; transmission on variants |
| `service-master.dc.html` | Settings → Services (garage) | Each garage manages its own services since 24 Dec 2026; the console page was removed |
| `location-master.dc.html` | `/admin/master/locations` | GST state codes added |
| `Document-CVG.dc.html` | `src/components/documents/*` | Server-rendered A4; PDF generation |
| `QRSticker-CVG.dc.html` | Vehicle → Print QR Sticker | Token URL, not plate URL |
| R2/R3: `leads`, `crm`, `feedback`, `membership`, `notifications`, `reports*`, `documents`, `workshop-monitor`, `ai`, `audit` | Later releases | Prototype data for these is mock only |

---

## 3. Phase 2 · Records

### 3.1 Vehicles & Customers
*`/vehicles` (Vehicles tab), `/customers` (Customers tab), `/customers/[id]`, `/vehicles/new`, `/vehicles/[id]` · `vehicles`, `customers` · front desk, advisors, owner*

Vehicle first (since 17 Dec 2026). Garage roles see one list, **Vehicles** (`/vehicles`; the menu item reads "Vehicles"), and reach a customer only through a vehicle's owner link: customers exist to own vehicles. CarVolf **Super Admins** also get the **Customers** tab (`/customers`; the menu reads "Vehicles & Customers"); for anyone else `/customers` redirects to `/vehicles` and its export is refused. A customer can own several vehicles; each vehicle has one current owner (`vehicle.customerId`, history in `vehicle_ownership`).

- **Vehicles tab:** one row per vehicle (registration, vehicle, year, fuel, owner, status), Export CSV (vehicles) and **Add Vehicle**; stats Total Vehicles · In Workshop · Insurance Due · PUC Due; filters fuel and status; search registration, make, model, owner or mobile. Owner columns link to the customer only with `customers` view.
- **Customers tab** (Super Admin only; no Add button: customers are added only with a vehicle):
- **Header:** "Vehicles & Customers" · actions: Export CSV (customers, icon button), Add Customer (secondary, for a customer with no vehicle yet, e.g. a counter sale), **Add Vehicle & Owner** (primary).
- **Stats:** Total Customers · In Workshop · Vehicles · Multi-Vehicle.
- **Table** (card titled "Customers", search on the right): one row per customer: expand chevron · Customer (initials, name, email or code) · Mobile · Vehicles ("2 vehicles" + the first two registrations) · Type · Lifetime Spend (right-aligned) · ⋮ menu (Open Customer, Add Vehicle). The chevron opens the row to show each vehicle as a card (make model variant; registration · year · fuel; links to the vehicle) and an Add Vehicle card that opens Add Vehicle & Owner with this owner. The rest of the row opens the customer.
- **Filters:** search (name, mobile, code, registration; mobile is matched only when the search has no letters) · type.
- **Add Vehicle** (`/vehicles/new`, `?customer=` prefills the owner; since 17 Dec 2026 the vehicle section comes first and the owner is a separate section after it; saving opens the vehicle): Registration* (auto-formatted, duplicate check with "Use Existing"), Make/Model/Variant from Vehicle Master (custom allowed), Year, Fuel, Transmission, Colour, VIN, Engine No., Odometer, Insurance provider/policy/expiry, PUC expiry, RC expiry, Warranty expiry, Notes.
- **Add Customer / Edit Customer** (sheet): Full Name*, Phone* (+91, 10 digits), WhatsApp (same-as-phone), Email, Type (Individual/Business/Fleet), Company + GSTIN (Business/Fleet), DOB, Gender, Address, City, State, PIN, Preferred Channel, Referred By, Tags, Notes. Duplicate phone shows the matching customer with "Use Existing" / "Create Anyway".
- **Add Customer & Vehicle** (`/vehicles/new`; the same form opens as a side sheet from Check-In, Create Job Card and the Invoice customer picker): there is no customer-only add. Customer Details (Individual / Business toggle; Customer Name searches existing customers and picking one adds only the vehicle; Phone and WhatsApp with +91, WhatsApp "same as phone" by default; Email, Date of Birth, Gender, Preferred Communication, Address; State*, City*, PIN Code*; Business adds Company Name* and GSTIN). Vehicle Information (VIN, typed or scanned with the camera, fills brand and year from the WMI and year code; Select Vehicle searches the master and fills brand, model, variant, fuel and transmission; or manually: Registration*, Brand*, Model*, Variant, Fuel*, Engine No., Transmission, Colour, Year, Odometer* km). One transaction creates customer, vehicle, ownership and both log entries; a shared mobile asks to confirm, a known registration is refused.
- **Customer profile:** header (name, code, type, preferred channel, city; WhatsApp, Edit, Add Vehicle); stat row: Vehicles · Total Jobs · Total Spent · Next Service. Tabs: Overview (recent activity) · Vehicles (cards with live status + nearest paperwork deadline, Job Card / QR Sticker) · Service History · Invoices · Notes.
- **Vehicle profile:** header with registration, owner, status; quick actions **Create Job Card** (→ Create Job Card with the vehicle and its owner picked; needs Job Cards C), **Create Invoice** (counter sale), **Print QR Sticker**, **Change Owner**, **Mark Inactive**. Tabs: Overview (summary, last service, recommendations) · Service History & Invoices · Documents & Photos · Reminders (insurance, PUC, next service) · Notes.
- **Rules:** archive customers only (never delete) once they have jobs or invoices; phone stored E.164; registration unique per garage; owner change writes `vehicle_ownership`; QR token regenerable.
- **Data:** `customer`, `vehicle`, `vehicle_ownership`, `vehicle_variant`, `job`, `invoice`, `work_order_recommendation`, `attachment`.
- **Done when:** find a customer by name, mobile or registration and see all their vehicles; add a vehicle for a new or existing owner; the vehicle quick actions all work; sticker prints at 600×300 and opens `/v/[token]`.

### 3.3 Staff and Roles
*`/staff`, `/staff/[id]` · `staff` · owner, manager. Roles: `/settings?tab=roles`, `/settings/roles/[id]` (old `/staff/roles` links redirect)*

- **Tabs:** Directory (Performance in R2; attendance is its own module, §3.3a). Roles live in Settings → Roles.
- **Directory table:** Name (+ employee code) · Role · Phone · Branches · Login (Yes / Invite pending / No) · Status · actions (Edit, Send Invite, Reset Access, Deactivate).
- **Header line:** "12 / 15 staff · Professional plan" with an upgrade prompt at the limit.
- **Add/Edit:** Full Name*, Phone*, Email (needed for login), Employee Code (auto `EMP-0012`), Role*, Designation, Branches*, Joining Date, Employment Type, Shift, Reporting Manager, Skills, Mark as Driver, Emergency Contact, Salary (needs staff settings right). "Give login access" sends an email invite; no passwords are typed by admins.
- **Roles (Settings → Roles, needs the staff settings right):** list of roles (system + custom) → permission matrix: modules × six rights, row toggle, Reset to Template, Save; Assigned Staff tab; Duplicate role. At least one Garage Admin must remain. A person's access is exactly their role's: there are no per-person changes, and departments are gone (roles carry them). Older `staff.department` and `staff.permission_overrides` values stay stored but unused.
- **Data:** `staff`, `staff_branch`, `role`, `user` (invite).
- **Done when:** a new Technician signs in from an invite and sees only job cards, vehicles and inventory (view).

### 3.3a Attendance
*`/attendance` (Today), `/attendance/register`, `/attendance/calendar`, `/attendance/leave`, `/attendance/settings`, `/attendance/qr` · `attendance` · owner, manager (accountant: view and export). `/attendance/me` (My Attendance) is open to everyone in a garage that has the module. In no plan by default; CarVolf chooses the plans.*

- **Today:** stat cards (Checked In, Late, Not Checked In, Absent, On Leave, Checked Out) and one row per active staff member: Shift · In · Out · Worked · Source · Status, with Check In / Check Out and Mark Attendance (create; changing a recorded day needs edit, Clear Record needs delete). Garage QR (settings right) opens the poster.
- **Monthly Register:** one code per day per person (P, L, OT, HD, A, LV, WO, H) and the month's totals; Export CSV. A name opens the Staff Calendar.
- **Staff Calendar:** one person's month; a day opens Mark Attendance. Side panel: month summary and the year's leave balance.
- **Leave Requests:** Pending / Approved / Rejected / All; Approve, Reject (confirm) and Cancel. Approving writes leave days to the register, skipping days the person worked; cancelling takes them off. Deciding on your own leave needs the attendance settings right.
- **Settings:** garage QR code (print, replace), weekly off, default shift, late grace, half-day and overtime thresholds, self check-in checks (QR, location with radius), yearly quota per leave type, holidays.
- **My Attendance:** check in and out with the garage code (the poster's QR opens this page with it filled in) and, when the garage asks, the phone's location (only the distance is stored); own month, leave balance and requests; Apply Leave; cancel a pending request or an approved one that hasn't started.
- **Rules:** a person's Shift on their staff record wins over the default shift. Days with no record are derived: week off, holiday, absent once a working day has passed. Late counts from the shift start once past the grace; a day shorter than the half-day threshold is a half day; overtime is time beyond the shift once past the threshold.
- **Data:** `staff_attendance`, `leave_request`, `holiday`, `garage_setting` key `attendance`.
- **Not yet:** Payroll (payable days, loss of pay, late cuts, overtime pay).

### 3.4 Branch and Bays
*`/branches/[id]` · `branches` · owner*

- **R1 scope:** the primary branch only (multi-branch in R2). Tabs: Overview (address, phone, email, GSTIN with change request, UPI ID, bank details masked) · Bays (name, type Flat/Hydraulic Lift/Detailing/EV, active, order) · Hours (per day) · Facilities.
- **Rules:** GSTIN changes create a `garage_change_request`; UPI ID drives the invoice QR.
- **Data:** `branch`, `bay`, `garage_change_request`.

### 3.5 Settings
*`/settings` · `settings` · owner, admin*

- **Tabs:**
  - **Company:** display/legal name, business type, GSTIN, PAN, logo for documents.
  - **Roles:** the garage's roles and what each can open and change (see 3.3); shown to people with the staff settings right.
  - **Services** (since 24 Dec 2026; only while a CarVolf Super Admin has Services on for the garage, console → Garage Features): the garage's own services under their categories, with SAC, time, price before GST, GST rate and an on/off switch; search by name, category or SAC. Add Service, edit, delete, and rename or delete a category (its services move to Other Services). A service can carry parts from the inventory with quantities: picking it on a job card or estimate brings them in, and any of them can be left out or removed there. Off keeps a service in the list but out of the pickers on job cards, estimates and invoices. Deleting one that a document uses hides it and keeps the document as it is. Garage Admin edits; people who only view Settings, and CarVolf support mode, see the list read-only.
  - **Tax:** category rows with HSN/SAC and rate; place of supply defaults; reverse charge.
  - **Numbering:** read-only formats + next numbers.
  - **Documents:** invoice terms, estimate validity (default 15 days), footer line, signature.
  - **Alerts:** event × channel toggles, quiet hours (stored now, sent in R2).
- **Data:** `garage`, `garage_setting`, `garage_service`, `tax_rate`, `document_sequence`.

### 3.6 Garage Profile
*`/garage` · `garage_profile` · owner*

- **Sections:** Basic Information · Services Offered (chips) · Gallery (logo, cover, up to 10 photos) · Business Hours · Social & Links · Preferences (public listing, online bookings, service prices, WhatsApp, pick & drop).
- **Side panel:** status, plan and validity, quick stats.
- **Rules:** name, address, city/state and GSTIN changes go to CarVolf approval; other fields save directly.
- **Data:** `garage`, `garage_change_request`, `attachment`.

---

## 4. Phase 3 · Inventory

### 4.1 Inventory
*`/inventory/parts` (tabs; `/inventory` redirects there) · `inventory` · store keeper, owner, manager*

- **Tabs:** Parts Catalogue · Purchase Orders · Suppliers. (No separate overview: low stock is the parts list's Low Stock filter and the low-stock alert opens it.)
- **Parts:** browse by Car (make → model) / Category / Brand. Table: Part (name + compatible models) · Category · Brand · Part No. (mono) · Price · Available (right) · Status (In Stock/Low/Out) · actions (Edit, Adjust Stock, Stock Card). Header: Import (CSV), Export, Adjust Stock, Add Part.
- **Add/Edit Part:** Name*, Part No.* (auto suggestion, unique), Type (Part/Consumable/Tool/Other), Category*, Brand, Compatible models (multi) or Universal, Unit, HSN, Tax rate, Purchase / Selling* / MRP, Opening stock + rack/shelf (per branch), Reorder level, Max level, Description, Images.
- **Adjust Stock** (dialog): part, Add/Remove, quantity (can't go below zero available), reason (New Purchase / Customer Return / Correction / Damaged / Other), note. Writes a ledger row.
- **Stock Card** (sheet): every movement with reference links (PO, job card).
- **Purchase Orders:** table PO No. · Date · Supplier · Items · Total · Status · Expected · Received; Create PO (supplier, deliver-to branch, expected date, terms, lines, GST toggle, notes, attachments); detail with Receive (per-line quantities → partial/received), Cancel, Print (prices blank for supplier); "Create from job card shortages".
- **Suppliers:** table Supplier · Contact · Phone · GSTIN · Terms · POs; form: name*, type, GSTIN (validated), PAN, contact, phone*, email, address, payment terms, credit limit, bank details (masked), categories, default, active.
- **Data:** `part`, `part_compatibility`, `stock_level`, `stock_movement`, `supplier`, `purchase_order`, `purchase_order_line`.
- **Done when:** ledger and levels always agree; PO partial receipt and cancel work.

---

## 5. Phase 4 · Service journey

### 5.0 Job Cards section and workflow switches

One sidebar entry, **Job Cards**, with tabs in flow order: Check-In* · Inspections* · **Job Cards** · Quality Control* · Payments · Ready to Deliver · Completed Jobs (follows the reference prototype at carvolfgarage.vercel.app). Tabs marked * are optional steps a garage turns on in **Settings → Workflow** (stored in `garage_setting` key `workflow`; off by default; only steps the plan includes can be turned on). A step that is off is removed from the garage's modules for the session (`garageModules` in `packages/authorization/src/access.ts`), so its tab, pages, actions and notifications all disappear together. **Payments** (`/job-sheets/payments`, `payments` module) is a step of this section, not a link to Finance: it holds completed vehicles until their bill is cleared. Finance → Payments keeps Collections and Outstanding.

- **Default flow (all optional steps off):** Create Job Card → add services and parts → Start Work → Work Complete (completes, locks, drafts the invoice; visit Ready for Delivery) → Payments → Ready to Deliver → Completed Jobs.
- **Payment hold:** a completed vehicle waits under Job Cards → Payments (Job ID · Customer & Vehicle · Job Card · Completed · Bill · Balance · Issue Invoice / Record Payment) until its invoice is issued and paid in full or allowed Pay Later. Only then does it appear in the Ready to Deliver queue and counts; ticking the handover checklist is refused until then (`billClearedSql` in `src/features/delivery/queries.ts`, `setChecklistItem`).
- **With Check-In / Inspections / QC on:** the full journey below.

### 5.1 Check-In
*`/check-in` · `check_in` · service advisor, front desk · optional (Settings → Workflow)*

- **Purpose:** first stop for every vehicle; the customer decides inspection, estimate or return.
- **Layout:** list on the left, selected job panel on the right (sheet on tablet/phone).
- **Stats:** Awaiting Decision · Estimates Sent · Checked In Today · RWR (today).
- **Tabs:** All · Checked In · Inspection · Estimate · RWR.
- **Table:** Job ID (mono) · Customer & Vehicle · Complaint · Source · Checked In (relative time) · Status.
- **New Check-In** (sheet): find vehicle by registration or customer phone (or create both inline) → Odometer*, Fuel (Empty/¼/½/¾/Full), Source (Walk-in/Appointment/Pick-Up/Tow-In), Complaint*, Service Advisor, photos. Creates the Job ID.
- **Decision panel:** exactly three ways forward: **Send to Inspection** · **Send to Estimate** · **Return Without Repair** (reason + note).
- **Rules:** one open job per vehicle (warn if one exists); returning RWR customers reopen with history.
- **Data:** `job`, `job_event`, `customer`, `vehicle`, `rwr_case`.

### 5.1a Appointments
*`/appointments`, `/appointments/registrations` · `appointments` · front desk · on trial, turned on per garage in Garage Features*

- **Purpose:** visits booked ahead, and car owners who chose the garage in the CarVolf app.
- **Appointments:** stats To Confirm · Today · Next 7 Days · No-Shows (30 days). Tabs Upcoming · Requests · Past. List with a detail panel.
- **New Appointment** (sheet): name*, mobile*, registration, vehicle, work needed*, day*, time*, notes. Confirmed at once. A closed day or a holiday warns but doesn't refuse.
- **Steps:** a request is confirmed (at its time or another) or declined with a reason. A confirmed one can be moved, cancelled with a reason, marked no-show once its time has passed, or opened as a visit with Check In Vehicle or Create Job Card, whichever the garage uses.
- **Registrations:** New · Accepted. Accept as a new customer, link to an existing one, or decline. The same email (first) or mobile number is only a hint; the email itself isn't shown, and the number is marked Not verified.
- **Data:** `appointment`, `customer_link`, `customer_account`, `customer_account_vehicle`, `job`.

### 5.2 Inspections
*`/inspections`, `/inspections/[id]` · `inspections` · inspector, service advisor*

- **List stats:** Pending · Completed Today · Issues Flagged.
- **Table:** Inspection No. · Job ID · Vehicle · Customer · Inspector · Type · Priority · Issues · Status.
- **Checklist page:**
  - Header strip: job, vehicle, odometer, fuel. Actions: Save as Draft, Print, Mark RWR, Complete Inspection (primary).
  - Section rail with progress (Exterior · Interior · Engine & Fluids · Brakes · Tyres & Wheels · Suspension & Steering · Electrical & Lights · AC & HVAC · custom).
  - One row per component: Result (OK / Attention / Issue, segmented), Condition (picking a condition preselects the action: Worn → Replace), Action, Part (from inventory when Replace), Photo, Remarks. Add item.
  - Live side panel: **"Will create job card: 2 tasks · 1 part"** with the list.
- **Type:** Pre-Service / Insurance Survey / Pre-Delivery / Diagnostics / Full. **Priority:** Low / Medium / High.
- **Complete:** creates the job card (tasks from actioned items, parts from Replace) and reserves stock; job → in_service. While the visit has a draft or sent estimate it creates none: job → estimate, and approving the estimate opens the job card.
- **Tablet-first:** 40px controls, large segmented results, camera capture.
- **Data:** `inspection`, `inspection_item`, `attachment`, `work_order*`.

### 5.3 Estimates
*`/estimates`, `/estimates/new`, `/estimates/[id]` · `estimates` · service advisor*

- **List stats:** Open · Awaiting Approval · Approved (30 days) · Avg. Value.
- **Tabs:** Open (default: draft, awaiting approval and expired, on open visits) · Draft · Awaiting Approval · Expired · Approved · Rejected · All. An estimate stays under Open until the customer decides; approval moves the work to its job card and the estimate to Approved.
- **Table:** Estimate No. (+ version) · Job ID · Customer & Vehicle · Labour · Parts · Total · Status · Valid Until; search.
- **Create Estimate** (`/estimates/new`, `estimates` create), vehicle first like Create Job Card (since 31 Dec 2026): Find Vehicle or Register New Vehicle, then the customer and who brought it, the visit (odometer*, source, work requested, service advisor), then the builder. Saves the visit (Job ID, at Estimate) and the estimate in one transaction; approval opens the job card. A vehicle already on an open visit links to that visit's estimate first; a second job needs the tick. **Choose an Open Job** (`?visits=1`) lists open visits, and `?job=<id>` opens the builder for one.
- **Builder:**
  - Customer & vehicle block.
  - Services table: from catalogue or custom (category, time, price).
  - Parts table: from inventory with live availability, or custom (qty, price).
  - Other charges, discount (₹/%), With/Without GST switch, notes.
  - Sticky Summary: Labour, Parts, Other, Discount, GST (CGST/SGST or IGST), Grand Total.
  - Actions: Save as Draft, Save & Send.
- **Detail:** document view + Customer Decision (Approve / Reject with reason) + Send (WhatsApp/email link in R2; R1 prints/PDF) + Edit (creates revision).
- **Rules:** valid 15 days (setting); editing sent/approved → new version, status back to Draft; approve creates or updates the job card; reject → RWR (stage estimate).
- **Data:** `estimate`, `estimate_line`, `work_order*`, `rwr_case`.

### 5.4 Job Cards (job cards)
*`/job-sheets`, `/job-sheets/[id]` · `job_sheets` · advisors, engineers, manager*

- **Create Job Card** (`/job-sheets/new`, `job_sheets` create), vehicle first (since 17 Dec 2026). Until a vehicle is chosen the page is **Find Vehicle** (registration, VIN, owner mobile or name; a mobile lists every vehicle that customer owns) and, below it, the **Register New Vehicle** form (Add Customer & Vehicle with the vehicle section first and the customer as its owner; Register Vehicle saves both and moves on). Then: the vehicle and current owner; one line for the customer for this visit (the owner unless **Different Customer**: search by mobile or name, customers sharing a number listed separately, or New Customer); a small toggle (owner picked → Owner brought it / Someone else brought it with name, mobile, relationship, authorised by owner; anyone else → Sold to them, needs Vehicles E and a confirm tick, history kept / Brought by them, with relationship); Visit (Odometer*, Source, Work Requested, Service Advisor, Assigned Engineer, Expected Delivery) and Notes; **Create Job Card**. Saves the visit (Job ID) and the Job Card (source `manual`) in one transaction and opens it. Services, parts, charges and inspection points are added on the Job Card (no lines on this page since 17 Dec 2026).
- **List tabs:** In Progress · Awaiting Parts · Awaiting QC (only with QC on) · All. **Filters:** date, engineer, status. **Stats:** Active · Completed Today · Overdue · Awaiting Parts.
- **Table:** WO No. · Job ID · Customer & Vehicle · Engineer · Bay · Started · Expected · Status · Est. Total.
- **Detail page:**
  - Progress bar: Received › In Progress › Quality Check (only with QC on) › Ready for Delivery › Completed.
  - Strip: elapsed time · est. remaining · checklist n/m · bay · engineer.
  - Repair Time (right column): Job Card to Completed, and Ready for Delivery to Delivered, each with its start and end; a span still open shows the time so far.
  - Layout as in the reference, no tabs. Left: Tasks (done toggles) · Services · Parts Used (In Stock / Out of Stock tag, availability Reserved/Issued/Pending, PO badge) · Service & Other Charges · Payment Summary (totals and billing status) · Timeline. Right: Assign To (engineer, bay, expected delivery) · Quick Actions (Add Service, Add Part, Add Labour; services and parts are read when the sheet opens, not with the page) · Inspection · Recommendations · Notes (work requested and workshop instructions).
  - Header: Job Card number with its status badge, vehicle and customer.
  - Header actions: Print, PDF, RWR, Pause/Resume, **Work Complete** (primary).
- **Rules:** every stocked part gets a purchase order, in stock or not: the job card keeps one draft PO (default supplier, job card's branch) that follows its part lines until it is placed, and is cancelled when no part is left to order (parts removed, RWR, cancel). Receiving it restocks the shelf and fills any pending line. Without a default supplier the job card still saves, the timeline says so, and "Create PO" raises it later. A part out of stock → Pending (Out of Stock), enables "Pending for Parts"; Work Complete → awaiting QC, or with QC off → completed, locked, invoice drafted, visit Ready for Delivery (job event `work_completed` with `qcSkipped`); a sheet left awaiting QC after QC is switched off gets **Mark Completed**; completed sheets lock; Reopen (reason, manager right) unlocks services and parts.
- **Tablet view for engineers:** "My Jobs" filter default for Technicians, large task toggles.
- **Data:** `work_order`, `work_order_task`, `work_order_line`, `work_order_recommendation`, `stock_level`, `stock_movement`, `purchase_order`, `job_event`.

### 5.5 Quality Control
*`/qc` · `qc` · QC inspector · optional (Settings → Workflow)*

- **Tabs:** Queue · Checklist (opened from the queue) · History.
- **Stats:** Pending QC · 7-day pass rate · Ready for Delivery · Common Failure Points (top 5).
- **Queue table:** WO No. · Vehicle · Engineer · Bay · Waiting Since · Attempt.
- **Checklist:** sections (Engine & Mechanical, Brakes & Suspension, … configurable per garage) with Pass/Fail and remarks per item; score; Pass All shortcut; **Submit** → pass: job card Completed + invoice draft created; fail: back to In Progress with rework tasks for failed items.
- **Data:** `qc_check`, `qc_check_item`, `work_order`, `invoice` (draft).

---

## 6. Phase 5 · Billing and delivery

### 6.1 Invoices
*`/invoices`, `/invoices/new`, `/invoices/[id]` · `invoices` · billing desk, accountant, owner*

- **Stats:** Issued This Month · Collected This Month · Outstanding · Overdue.
- **Table:** Invoice No. · Job ID · Customer & Vehicle · Date · Amount · Paid · Status (Paid/Partial/Unpaid + Overdue tag) · actions; filters: status, date, kind.
- **Create** (counter sale or from a job): customer, vehicle, place of supply (default branch state; IGST when different), customer GSTIN (validated), services and parts lines (HSN/SAC, qty, discount, GST slab 0/5/12/18/28), notes and terms, GST on/off (off → Payment Memo). Save Draft / Issue.
- **Detail:** A4 document (logo, GSTIN, customer and vehicle blocks, lines, CGST/SGST or IGST, amount in words, UPI "Scan to Pay" QR with the exact amount, signature), actions: Print, PDF, Record Payment, Void (reason, accountant/owner).
- **Rules:** invoices from jobs only after QC pass; number assigned at issue; issued invoices immutable; void keeps the number.
- **Data:** `invoice`, `invoice_line`, `document_sequence`, `payment_allocation`.

### 6.2 Payments & Outstanding
*`/payments` · `payments` · accountant, owner*

- **Tabs:**
  - **Collections:** stats Total Collected · Today · Collection Rate · Pending Dues; monthly trend; method split; recent transactions.
  - **Outstanding:** ageing cards 0–30 / 31–60 / 61–90 / 90+ by due date; table Customer & Vehicle · Invoice · Due · Days Overdue · Amount Due · actions Collect / Remind (R2 sends WhatsApp) / Export.
- **Record Payment** (dialog, also from invoice, delivery, completed): Full / Partial / Pay Later; method UPI / Cash / Card / Bank Transfer / Cheque / Net Banking / Wallet; reference/UTR; date; allocates to one or more invoices; prints receipt.
- **Data:** `payment`, `payment_allocation`, `invoice`.

### 6.3 Ready to Deliver
*`/delivery` · `delivery` · service advisor, gate*

- **Tabs:** Ready for Delivery · Gate Pass Issued · Delivered · All. **Search:** WO, customer, vehicle, gate pass.
- **Detail:** four panels read left to right:
  1. **Settle the bill:** breakdown, paid, balance, Record Payment, Pay Later (needs right).
  2. **Handover checklist:** payment cleared (auto), QC passed (auto), washed, belongings returned, old parts handed over, keys and documents.
  3. **Gate pass:** receiver name, phone, relation, ID type + last 4, odometer out, fuel out, remarks → Issue Gate Pass. The system generates a 6-digit OTP and shows it once on screen for the desk to give the receiver (nothing is sent to the phone; only its hash is stored, so a lost OTP means issuing a new pass). Prints 4×6 with QR.
  4. **Verify at gate:** Scan or Enter OTP → Mark Delivered. On mismatch: "Do not release the vehicle."
- **Rules:** gate pass only when every check is ticked and the bill is paid or Pay Later; OTP expires (30 min, setting), 5 attempts; RWR allowed until exit; Reopen Job Card (reason) resets delivery.
- **Gate view:** tablet layout with only scan / OTP and the vehicle photo strip.
- **Data:** `delivery`, `gate_pass`, `invoice`, `payment`, `job`.

### 6.4 RWR (Return Without Repair)
*`/rwr` · `rwr` · service advisor, manager*

- **Period chips:** 7 / 30 / 90 days / all.
- **Stats:** Total RWR · Awaiting Handover · Rejected Estimates · Top Reason.
- **Charts:** reasons (click to filter) · where customers walk away (all five stages) · follow-up outcomes.
- **Tabs:** Awaiting Handover · Handed Back · All. **Table:** Job ID · Customer & Vehicle · Reason · Stage · Raised · Follow-up · Status.
- **Panel:** follow-up outcome + notes, Mark Handed Back, **Customer Returned · Reopen in Check-In**. Download report (CSV/PDF).
- **Data:** `rwr_case`, `job`.

### 6.5 Completed Jobs
*`/completed`, `/completed/[jobId]` · `completed` · advisor, owner, accountant*

- **Stats:** Completed (period) · Revenue · Top Visiting Customer · Top Spending Customer.
- **Filters:** year, service, technician, payment status; Download Report.
- **Table:** Job ID · Completed · Customer · Vehicle · Technician · Total · Paid · Balance.
- **Detail:** services, parts, documents (inspection, job card, invoice; print/PDF), Record Late Payment, Copy to New Inspection.
- **Data:** `job`, `work_order*`, `invoice`, `payment_allocation`.

### 6.6 Documents (shared components)

Server-rendered A4 layouts in `src/components/documents/`: Inspection Report, Estimate, Job Card, Tax Invoice, Payment Memo, Receipt, Purchase Order, RWR Report; plus Gate Pass (4×6 in) and QR Sticker. Common header (garage logo, name, address, GSTIN, contact), customer and vehicle blocks, item tables, summary, Indian amount in words, signatory and a thank-you line; the same Job ID on all. PDF via a headless renderer (evaluate `@react-pdf/renderer` vs Playwright PDF in phase 4).

---

## 7. Phase 6 · Overview

### 7.1 Overview
*`/overview` · `dashboard` · owner, manager*

- **Filters:** date range (Today … This Year), branch, Export.
- **Tabs:** by product line at the active branch. Garage only: Overview · Engineer Performance. Garage and Inventory Management: Garage · Engineer Performance · Inventory. Inventory only: no tabs, the Inventory view is the page. Garage and Detailing Studio: a Detailing tab beside Garage with the same figures for detailing jobs. Detailing only: as Garage only. The Inventory tab needs `inventory` view (Branch Performance in R2).
- **Garage** (named Overview when it is the only line): Total Revenue · Active Jobs (n awaiting parts) · Vehicles in Workshop (n ready) · Pending Payments (n invoices); 6-month revenue bars; Workshop Status (total / in workshop / ready); Quick Operations (New Check-In, Add Customer, Add Vehicle, Create Estimate, Record Payment, Stock Entry); Pending Payments queue; Recent Activity.
- **Engineers:** Engineer · Jobs Completed · Active · Avg. Turnaround · Rework Rate (QC fails).
- **Inventory:** the active branch, as it stands now (no period or branch filter: stock and access are per branch). Stock Value (needs Stock Valuation rights, else Parts in Catalogue) · Low Stock · Out of Stock · Open POs; Quick Operations (Stock Entry, Create PO); Parts to Reorder (only parts with a reorder level); Orders to Receive. A garage that doesn't count stock sees Parts in Catalogue · Out of Stock · Open POs · Awaiting Receipt.
- **Data:** aggregates over `job`, `work_order`, `invoice`, `payment`, `qc_check`, `job_event` (materialised views if slow).

### 7.2 Notifications (header bell)

Feed of staff events (checked in, sent to QC, invoice raised, payment received, RWR, low stock) with read/unread and Mark All Read; business alerts (low stock, overdue 30+, awaiting parts, plan limit) with severity and resolve.

---

## 8. Phase 7 · Platform console

### 8.1 Garages
*`/admin/garages`, `/admin/garages/new`, `/admin/garages/[id]` · area `garages`*

- **Stats:** Total · Active · Pending Approval · Inactive.
- **Table:** Garage (name + code) · Owner · Location · Plan · Status · Vehicles · Joined; filters status (plus **Archived**) / plan / city; Export CSV.
- **Row menu:** View, Change Plan, Approve, Activate/Deactivate, Features, **Archive** (Super Admin).
- **Edit Details** (Overview → Profile): name, legal name, type, GSTIN (checked against the state), PAN, phone, email, website, and the primary branch address. Saved directly, no approval request, logged in the garage's history. The garage code can't change: it prefixes every Job ID.
- **Archive / Restore / Erase** (Super Admin only; each confirmed by typing the garage code):
  - *Archive* (with a reason) sets `garage.deleted_at`. The garage leaves the lists and its team can't sign in (the session lookup skips archived garages). Data, plan and team are untouched.
  - *Restore* (Garages → Archived) clears `deleted_at`; status and plan are as they were.
  - *Erase Permanently* (archived garages only) deletes the garage and everything it owns in one transaction, plus logins used only at that garage. A platform-level activity entry records it. Only a database backup can undo it.
- **Wizard** (5 steps):
  1. Basic info: name, type, GSTIN, email, phone, address, logo.
  2. Owner & team: owner + members with roles; invites by email.
  3. Plan & cycle, with a trial where the plan has one. New garages start with no services.
  4. Preferences: require approval, welcome email, WhatsApp, custom memberships.
  5. Review & create.
- **Detail tabs:** Overview · Subscription · Usage (vehicles, customers, job cards, branches, staff vs limits) · Services (read-only: the garage's own list) · Team.
- **Open Garage** (Super Admin, header button): support mode. The `cv_support` cookie (session-length, re-checked against the live admin row on every request) makes the session resolve that garage with its own Garage Admin role and no staff record (`SUPPORT_STAFF_ID`; `actingStaffId()` stores null for "done by" columns). Works for any non-archived garage, including suspended or pending ones. Every page of the garage app is then usable and editable, actions are logged as "<name> (CarVolf Support)", a banner offers Exit Support Mode, and entering and leaving are logged too.
- **Direct edits in the console:** Edit Details (profile and primary address), Team tab row edit (name, mobile, email, which is also the sign-in email when they have a login, role and active status; Super Admin only; one working Garage Admin must remain and the plan's staff limit applies), and Overview → Branches row edit (name, phone, email, GSTIN, address).
- **Owner login (Team tab):** *New Owner Link* (one-time set-password link, while the owner has no password) and, for a Super Admin, *Set Temporary Password*. The temporary password is generated (three groups of four, no look-alike characters) and shown once. It replaces the owner's password, signs them out everywhere and voids unused links, and sets `user.must_change_password`. Until they choose their own password at `/change-password` (retyping the temporary one), every page guard redirects there and every action refuses. Refused for an owner who is also a CarVolf admin.
- **Data:** `garage`, `branch`, `staff`, `role`, `garage_subscription`, `garage_service`.

### 8.2 Pending Approvals
*`/admin/approvals`*

- **Filters:** Pending / Approved / Rejected chips.
- **Cards:** garage (· branch), type, requested by and when, Field / Current / Requested table, reason; Approve / Reject (note).
- **Data:** `garage_change_request`.

### 8.3 Plans and Plan Access
*`/admin/plans`*

- **Catalogue:** plan, monthly, yearly, limits, popular, visibility; edit dialog. A new plan is sold monthly or yearly, or is Infinite for internal use (Billing Cycle), shown as ∞ and always listed last; a cycle can't be dropped while a garage is on it or has asked for it.
- **Plan Access:** module × plan matrix.
- **Subscriptions:** garage, plan, MRR, renewal, seats used, status.
- **Add-ons:** catalogue.
- **Data:** `plan`, `plan_module`, `addon`, `plan_addon`, `garage_subscription`.

### 8.4 Garage Features
*`/admin/features`*

- **Layout:** garage list (with "All Garages") on the left; module toggles grouped Service Operations / Business / Customer on the right, showing the plan default and the override.
- **Rule:** an override can turn a module on or off; a reason is required. **Services** (`job_services`, under Job Cards) is off by default and only a Super Admin changes it: on gives the garage Settings → Services and the Services section on job cards; off hides both and keeps the garage's list.
- **Data:** `garage_module_override`.

### 8.5 Master Data
*`/admin/master/*`*

- **Vehicles:** Manufacturers · Models · Variants tabs; segment, country, body type, fuel, transmission, status (Active/Inactive/Upcoming); counts.
- **Locations:** states (code, GST code) and cities.
- **Parts:** shared categories (HSN, default rate) and brands (OEM flag).
- **Data:** `vehicle_make/model/variant`, `facility_master`, `state`, `city`, `part_category_master`, `part_brand_master`.

### 8.6 Admin Users and Branding
*`/admin/users`, `/admin/settings/branding` (Settings → Platform Branding; `/admin/branding` redirects)*

- **Admin users:** stats (Total, Super Admins, Admins, Pending Invites); table with role, areas, status, added; invite by email (no default passwords); Super Admin can't remove themself or the last Super Admin; Admins can't manage admins.
- **Branding:** Powered-by seal upload with preview.
- **Data:** `platform_admin`, `platform_setting`.

### 8.7 Subscription (garage side)
*`/subscription` · owner*

Current plan, usage vs limits, monthly/yearly toggle (save 17%), plan cards with features, Switch Plan (creates a request or immediate change for downgrade within limits), add-ons list. While an upgrade request waits, Pay Now opens the payment page for it (8.8).

### 8.8 Payments to CarVolf
*`/admin/payments`, `/admin/payments/receiving-account` · Super Admin; `/pay/[token]` · public*

- **Receiving Account:** account holder name, UPI ID, bank name, account number, IFSC. UPI, bank or both; clearing every field stops payments everywhere.
- **Who pays:** a garage for its plan request (Plan Details → Pay Now), a car owner for the full service history (sticker page → Buy Full History), anyone through a link (Payments → Request Payment).
- **Payment page:** amount, UPI QR with the amount and payment code filled in, bank details, and a form for the reference number (UTR). Shows the result when opened again; nothing is sent to the payer.
- **Payments:** To Confirm, Not Paid Yet, Confirmed, Rejected, Cancelled. A Super Admin checks the reference in the bank statement, then confirms or rejects with a reason. A reference confirms one payment only.
- **Rules:** plan prices include GST, so a garage pays the listed price; no GST invoice is made. Money goes straight to the account; no payment provider is connected, so nothing is confirmed automatically. Confirming a plan payment doesn't change the plan: Pending Approvals shows the payment and stays the place that approves it.
- **Data:** `platform_payment`, `platform_setting` (`receiving_account`).

---

## 9. Shared behaviour checklist (every screen)

- [ ] Route guarded by module gate + role right; actions re-check on the server.
- [ ] Page header with primary action last; actions hidden when the right is missing.
- [ ] Loading skeleton, empty state with one next action, no-results-for-filter, error with retry.
- [ ] Lists: server pagination, sort, filters in the URL, CSV export where the right allows.
- [ ] Forms: labels above fields, inline errors, Zod schema shared with the server action, unsaved-changes guard.
- [ ] Money via `formatINR`, dates via `formatDate`, codes in mono.
- [ ] Every create / update / delete / approve / void / export writes `activity_log`.
- [ ] Works at 375, 768 and 1280; tablet screens use 40px controls.
- [ ] Playwright happy path + one permission-denied test.
