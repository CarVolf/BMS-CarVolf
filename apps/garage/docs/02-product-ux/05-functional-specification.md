# CarVolf BOS: Functional Specification

| | |
| --- | --- |
| Document | 05 · Functional Specification (FSD) |
| Product | CarVolf BOS, built and deployed as **CarVolf Garage** |
| Version | 1.1 (draft for review): cross-referenced with documents 06–08 |
| Date | 23 Nov 2026 |
| Companions | [01 · Business Overview](../01-business/01-business-overview.md), [02 · Product Requirements](../01-business/02-product-requirements.md), [03 · User Roles and Permissions](../01-business/03-user-roles-permissions.md), [04 · Business Workflows](../01-business/04-business-workflows.md), [06 · UI/UX Specification](06-ui-ux-specification.md), [07 · Technical Architecture](../03-technical/07-technical-architecture.md), [08 · Database Design](../03-technical/08-database-design.md) |
| Source of truth | Zod schemas in `src/features/*/schemas.ts`, services in `src/features/*/service.ts`, `src/server/inventory/stock.ts`, `src/lib/validation.ts`, `src/lib/numbering.ts`, `src/config/checklists.ts`, `src/config/status.ts`, list pages under `src/app/(garage)/` |

## 0. How to read this document

### 0.1 Labels

| Label | Meaning |
| --- | --- |
| **Available** | Built and running today. Field rules and messages are copied from the code |
| **Partial** | Part built; the gap is stated next to it |
| **Planned** | In the PRD roadmap (Release 2 or 3); not built |
| **Proposed** | Recommended by this document or the earlier ones; not in the PRD roadmap yet; needs a decision |
| **[Confirm]** | A decision for the business owner; collected in section 22 |

- Functional requirement IDs run **FR-001** onwards, unique across the document. Each FR names the PRD requirement (PR-xxx) or workflow (WF-xx, BR-xxx) it implements where one exists.
- Rights are *Module · Right* (V view, C create, E edit, D delete, X export, S settings). Default holders per role are in document 03, section 20. Every page calls the access check on the server; the UI hides what a person can't do.
- Messages in quotation marks are the product's exact wording.
- Money is entered in rupees (up to 2 decimals) and stored in paise. Quantities allow up to 3 decimals. Dates and "today" are in India time (IST).

### 0.2 Where each required item is covered

Each module section uses the same seven headings. They cover the seventeen items requested as follows.

| Heading in each module | Items covered |
| --- | --- |
| *Overview and purpose* | 1 Module overview, 2 Purpose |
| *Features and user actions* | 3 Features, 4 User actions, 12 Permissions (right per action) |
| *Fields* | 5 Field definitions, 6 Required and optional, 7 Input validation, with examples |
| *Business logic and data* | 8 Business logic, 9 Data inputs and outputs |
| *Statuses* | 10 Status definitions, 11 Status transitions |
| *Messages* | 13 Error states, 14 Empty states, 15 Notifications |
| *Related modules and acceptance* | 16 Related modules, 17 Acceptance criteria |

### 0.3 Behaviour shared by every module

| ID | Requirement | Status |
| --- | --- | --- |
| FR-001 | Every list page has the same layout: top bar, primary tabs with the page's buttons (PageTabs), stat cards, a filters row with search at the far right, then the table | Available |
| FR-002 | The first tab of every page is the default | Available |
| FR-003 | Every list has a designed empty state for "nothing yet" and for "nothing matches these filters"; the wording depends on whether the person can create records | Available |
| FR-004 | A failed form save returns "Check the highlighted fields." with a message under each field | Available |
| FR-005 | Long forms warn before closing with unsaved changes | Available |
| FR-006 | Branch-scoped lists show the active branch only; the branch is switched from the header | Available |
| FR-007 | CSV exports apply the list's filters, need the module's Export right, are limited to 20 per 10 minutes per person, and escape cells starting with = + - @ | Available |
| FR-008 | Every change writes the activity log with who, when, before and after | Available |
| FR-009 | Every form posts with `method="post"` so field values never appear in the URL | Available |
| FR-010 | Document numbers are a prefix plus a 4-digit running number per garage (`INV-0052`); the Job ID is the garage code plus a running number (`CVG001_0142`); numbers never repeat | Available |

### 0.4 Shared field validators

Used by many modules below; referenced by name.

| Validator | Rule | Message | Example |
| --- | --- | --- | --- |
| Mobile | Strips +91, 0091 or 0; 10 digits starting 6–9; stored as +91… | "Enter a 10-digit mobile number starting with 6–9." | 98290 12345 → +919829012345 |
| Phone | Mobile, or landline with STD code (10 digits) | "Enter a 10-digit mobile or a landline with its STD code." | 0141 2345678 |
| GSTIN | 15 characters with checksum | "Enter a valid 15-character GSTIN." | 08AABCU9603R1ZV |
| PAN | 5 letters, 4 digits, 1 letter | "Enter a valid 10-character PAN." | AABCU9603R |
| PIN code | 6 digits, not starting 0 | "Enter a 6-digit PIN code." | 302017 |
| Email | Lower-cased | "Enter a valid email address." | service@shreeautos.in |
| Registration | Standard or Bharat series; shown with hyphens | "Enter a registration like RJ-14-CB-7781 or 22-BH-1234-AA." | rj14cb7781 → RJ-14-CB-7781 |
| Rupees | Up to 2 decimals | "Enter the price in rupees, e.g. 450 or 450.50." | 1,250.50 |
| Quantity | More than 0, up to 3 decimals | "Enter a quantity above 0 (up to 3 decimals)." | 3.5 |
| GST rate | 0, 5, 12, 18 or 28 % | "Choose a GST rate." | 18 % |
| Required text | Trimmed, 1 to N characters | "Enter {label}." / "Keep {label} under {N} characters." | |

### 0.5 Cross-references to the UI, technical and database documents

The IDs below come from [06 · UI/UX](06-ui-ux-specification.md) (UXR-), [07 · Technical Architecture](../03-technical/07-technical-architecture.md) (IMP-, TR-) and [08 · Database Design](../03-technical/08-database-design.md) (DB-, DBR-). They add how a requirement is built or hardened; they don't change its status here.

| FSD requirement | UI/UX (06) | Technical (07) | Database (08) |
| --- | --- | --- | --- |
| FR-001 list layout; FR-003 empty states | Sections 7, 20, 28; UXR-05, UXR-06 phone card lists and filter sheet | — | — |
| Opening records from any list (all modules) | UXR-07: make the first cell a real link (open in new tab, link semantics) | — | — |
| FR-005 unsaved changes; forms | Section 16 | — | — |
| FR-007 CSV exports | Section 17 | Section 21 (rate limit, CSV escaping) | — |
| FR-010 document numbers | — | Section 12 (allocated inside the transaction) | DB-069 `document_sequence`; D-4 financial-year series |
| FR-011 – FR-020 Dashboard ("Overview" page, "Dashboard" in the sidebar) | UXR-03 one name | — | — |
| FR-030 self sign-up | — | Section 9 (sign-up disabled in production) | — |
| FR-036 branch switch; multi-garage people | UXR-01 garage switcher | — | Section 6.4 |
| FR-037, FR-159 stock transfer | — | — | DB-108, DB-109 (proposed) |
| FR-042 duplicate mobile; FR-047 consent | Section 22 (duplicate pattern) | — | DB-111 `customer_consent`, DBR-13 |
| FR-058, FR-086, FR-183 photos and documents | — | IMP-07 private storage | DB-068 `attachment` |
| FR-062 one open visit per vehicle | Section 22 | — | DBR-04 partial unique index |
| FR-068, FR-069, FR-090, FR-098 tablet screens (delivery, gate, job card, QC) | UXR-04 48px actions on tablet; UXR-13 offline notice | — | — |
| FR-091 stock reservation | — | Section 12 (stock service) | DB-061, DB-062; DBR-05 stock checks |
| FR-101 bay double-booking | Section 30 | — | Section 12 (index would back it) |
| FR-113 – FR-117 invoices; one open invoice per job | Section 22 (void confirmation, UXR-08) | — | DB-053, DBR-04 |
| FR-120 credit notes and refunds | — | IMP-14 server PDF | DB-106, DB-107 (proposed) |
| FR-121, FR-189, FR-190 reports and GSTR-1 | Section 8.4 missing screens | — | — |
| FR-125 – FR-131 payments | — | — | DB-055, DB-056 |
| FR-135, FR-143 login links, email, OTP | — | Sections 9.2, 18; IMP-03 email provider; IMP-06 2FA for console | — |
| FR-157 low-stock alert; FR-195 – FR-203 notifications | Section 21 | Section 16; IMP-03, IMP-04 outbox and worker | DB-067; DB-103 – DB-105 (proposed) |
| FR-160 stock valuation; FR-186 search performance | — | Section 23; IMP-08 | DBR-12 trigram indexes |
| FR-180 – FR-185 expenses | Section 8.4 missing screens | — | DB-101, DB-102 (proposed) |
| FR-192 activity log viewer | Section 8.4 | IMP-15 | DB-066; DBR-09 `branch_id` |
| FR-199, FR-200, FR-208 alert channels | UXR-18 "Coming soon" | IMP-03, IMP-04; TR-10 | DB-104, DB-105 |
| FR-205 workflow switches | — | Section 12 (services read the switches on the server) | DB-025 `garage_setting` |
| FR-209 numbering | — | — | DB-069; section 17 migrations |

---

## 1. Dashboard (Overview)

### 1.1 Overview and purpose

The first page after sign-in for owners and managers (route `/overview`, module `dashboard`). It answers "how is the garage doing this period, and what needs me now" for one branch or all branches. PRD M1 (PR-001 – PR-008). **Available.**

### 1.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-011 | Choose the period: Today, Yesterday, Last 7 Days, This Month (default), Last Month, This Quarter, This Financial Year (quarters and year follow the Indian financial year from 1 April) | Overview · V | Available |
| FR-012 | Choose one branch or All Branches | Overview · V | Available |
| FR-013 | Show four stat cards: Total Revenue, Active Jobs, Vehicles in Workshop, Pending Payments (definitions in 1.4) | Overview · V | Available |
| FR-014 | Show Revenue Trend · Last 6 Months: invoiced against collected per month | Overview · V | Available |
| FR-015 | Show Workshop Status: Checked In, Waiting (inspection + estimate), In Progress (in service + QC), Ready for Delivery | Overview · V | Available |
| FR-016 | Show the top 5 pending payments (earliest due first) with a Collect link | Overview · V | Available |
| FR-017 | Show the last 10 activity entries, only to people who can see every branch | Overview · V | Available |
| FR-018 | Quick Operations: New Check-In, Add Customer & Vehicle, Create Estimate, Record Payment, Stock Entry; each shown only with its right | Each target module's C | Available |
| FR-019 | Engineer Performance tab: Engineer, Jobs Completed, Active, Avg. Turnaround, Rework Rate; sortable | Overview · V | Available |
| FR-020 | Export the figures as CSV (Metric/Value block, then Month/Invoiced/Collected) | Overview · X | Available |
| FR-021 | Compare branches side by side | Overview · V | Planned (PR-007) |
| FR-022 | Profit card (revenue less expenses and parts cost) | Overview · V | Proposed (needs section 17) |

### 1.3 Fields

The dashboard has no form. Filters: Period (one of the seven options above), Branch (a branch the person can see, or All Branches). Invalid values in the URL fall back to the defaults.

### 1.4 Business logic and data

| Output | Calculation |
| --- | --- |
| Total Revenue | Sum of issued invoice totals with issue date in the period. Hint: "{n} invoices issued {period}" |
| Active Jobs | Job cards now in Received, In Progress, Awaiting Parts, Paused or Awaiting QC. Hint: "{n} awaiting parts" |
| Vehicles in Workshop | Visits now at any open stage up to Ready for Delivery. Hint: "{n} ready for delivery" |
| Pending Payments | Balance on issued invoices now. Hint: "{n} invoices · {n} overdue" (due date before today) |
| Collected (trend) | Payments with status Received per IST month |
| Rework Rate | Failed QC attempts ÷ all QC attempts in the period |

Inputs: invoices, payments, jobs, job cards, QC checks, activity log. Output: screen and CSV `overview-{branchCode}.csv`.

### 1.5 Statuses

None of its own; it reads visit stages and job card statuses (sections 6 and 8).

### 1.6 Messages

| Case | Text |
| --- | --- |
| No invoices in trend | "No invoices in the last six months" / "Invoiced and collected amounts appear here once invoices are issued." |
| Workshop empty | "No vehicles in the workshop" |
| Nothing due | "No payments due" / "Every issued invoice is paid in full." |
| Activity hidden | "Activity covers every branch" / "Recent activity is shown to people who can see all branches of the garage." |
| No activity | "No activity yet" / "Check-ins, job cards, invoices and payments are recorded here as they happen." |
| No engineer data | "No engineer activity in this period" / "Rows appear once job cards have an engineer assigned." |

Notifications: none sent. The header bell's Alerts tab (section 19) covers the business alerts in PR-006.

### 1.7 Related modules and acceptance

Related: Invoices, Payments, Job Cards, Service Orders, QC, Staff.

- **AC-1.1** Given This Month and Main Branch, when three invoices totalling ₹38,450.00 were issued this month at Main Branch, then Total Revenue shows ₹38,450.00 and "3 invoices issued this month". (FR-013)
- **AC-1.2** Given a person assigned to one of two branches, when they open the dashboard, then Recent Activity shows "Activity covers every branch". (FR-017)
- **AC-1.3** Given a Service Advisor without Payments · C, then Record Payment does not appear in Quick Operations. (FR-018)

---

## 2. Garage Management

### 2.1 Overview and purpose

Two parts. **Garage Profile** (`/garage`, module `garage_profile`) is how the garage presents itself and its account summary. **Garage administration by CarVolf** (platform console) creates, approves and changes garages (document 04, WF-01, WF-02). PRD M2 (PR-011 – PR-013), M18 (PR-172 – PR-175). **Available.**

### 2.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-023 | View the profile: icon and cover, account (Status, Garage Code, Plan, Valid Till), At a Glance (Branches, Active Staff, Customers), Registered Details (GSTIN, address) | Garage Profile · V | Available |
| FR-024 | Edit tagline, description, phone, email, website, established year, services offered, business hours, social links and preferences | Garage Profile · E | Available |
| FR-025 | Change the garage name: saved as a request to CarVolf; the current name stays until approved | Garage Profile · E | Available (PR-012) |
| FR-026 | Upload or remove the garage icon and cover; the icon prints on documents; without them CarVolf's defaults show | Garage Profile · E | Available (PR-013) |
| FR-027 | Onboard a garage in a four-step wizard (basic info, people, plan, preferences) | Console `garages` | Available (WF-01) |
| FR-028 | Approve a pending garage; change status (Active, Inactive, Suspended) with a reason; change plan; extend trial; resend owner invite | Console `garages` | Available (WF-02) |
| FR-029 | Archive, restore or erase a garage with its code typed to confirm | Super Admin | Available |
| FR-030 | Self-service garage sign-up | Public | Proposed (BR-010) |

### 2.3 Fields

**Garage Profile**

| Field | Label | Type | Req. | Validation and message | Example |
| --- | --- | --- | --- | --- | --- |
| name | Garage Name | Text ≤ 120 | Yes | Required text; change goes to approval | Shree Auto Care |
| tagline | Tagline | Text ≤ 120 | No | | Multi-brand car service since 2012 |
| description | Description | Text ≤ 500 | No | Counter "x/500 characters" | |
| phone | Phone | Phone | No | Phone validator | 0141 2345678 |
| email | Email | Email | No | Email validator | service@shreeautos.in |
| website | Website | URL ≤ 200 | No | "Enter a valid website, e.g. www.example.in" (https:// added) | www.shreeautos.in |
| establishedYear | Established | Year | No | "Enter a year, e.g. 2012." / "Enter a year after 1900." / "The year can't be in the future." | 2012 |
| services | Services Offered | Multi-select | No | One of: General Service, Mechanical Repair, Body Shop & Paint, Car Detailing, Electrical Work, AC Service, Scanning & Diagnostics, Wheel Alignment, Tyres & Batteries, Insurance Claims, Pick & Drop, Denting | General Service, AC Service |
| hours | Business Hours | Per day: open, from, to | No | "Use 24-hour time, e.g. 09:00." / "Closing time must be after opening time." Default Mon–Sat 09:00–19:00, Sunday closed | |
| social | Facebook, Instagram, YouTube, Google Maps | URL | No | Website validator | |
| preferences | Public Listing, Online Bookings, WhatsApp Updates, Pick & Drop | Switches | — | Defaults on, off, on, off | |

**Onboarding wizard** (console)

| Field | Req. | Validation and message | Example |
| --- | --- | --- | --- |
| Garage code | No | 3–16 of A–Z, 0–9, "-": "Use 3–16 capital letters, digits or hyphens." Default CVG + number | CVG014 |
| Garage type, state | Yes | "Choose a state." | Multi-brand, Rajasthan |
| Owner name, email | Yes | "Enter the owner's email. It becomes their sign-in ID." | Rakesh Sharma, rakesh@shreeautos.in |
| Members | No | Up to 20: "Add up to 20 people here; add the rest from Staff later."; unique emails: "This email is already used above." | |
| Plan, cycle, trial | Yes | "Choose a plan." | Growth, monthly, 14-day trial |
| Requires approval | — | Switch | On |

### 2.4 Business logic and data

- The garage name is a legal identity: the edit creates a change request (WF-02). A second request for the same field is refused while one is pending: "A Garage Name change is already waiting for CarVolf approval."
- Status Pending, Inactive and Suspended close the garage app to its staff (document 03, PERM-145).
- Outputs: profile record, images (public URLs), change requests, activity log.

### 2.5 Statuses

Garage status: **Pending Approval → Trial / Active ⇄ Inactive / Suspended**, plus **Archived** (hidden, restorable). Diagram in document 04, WF-01. Change request: Pending → Approved / Rejected.

### 2.6 Messages

| Case | Text |
| --- | --- |
| Garage removed | "This garage no longer exists." |
| Bad image kind | "Unknown image." |
| Request pending | "A {label} change is already waiting for CarVolf approval." |
| Status without reason | "Enter a reason. The garage team sees it in the activity log." |

Notifications: none to garage staff. Proposed: notify the Garage Admin in the bell when CarVolf approves or rejects a change request.

### 2.7 Related modules and acceptance

Related: Branches, Subscription, Settings → Company, platform console.

- **AC-2.1** Given a Garage Admin, when they change the name from "Shree Auto Care" to "Shree Auto Care & Detailing", then the profile still shows the old name and Pending Approvals in the console shows the request. (FR-025)
- **AC-2.2** Given closing time 09:00 and opening 19:00 for Monday, when saved, then "Closing time must be after opening time." appears under Monday. (FR-024)

---

## 3. Branch Management

### 3.1 Overview and purpose

A garage's locations (`/branches`, module `branches`). Each branch has its own address, GSTIN, UPI ID, bank details, hours, facilities and bays. Job cards, stock, invoices and payments belong to a branch. PRD M2 (PR-014 – PR-018), WF-03, WF-13. **Available.**

### 3.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-031 | List branches as cards: name, code, Primary badge, status, city, phone, type, active bays; header "{used} of {max} branches · {Plan} plan" | Branches · V | Available |
| FR-032 | Add a branch within the plan's allowance | Branches · C | Available (PR-014) |
| FR-033 | Edit branch details; GSTIN and the primary branch's address go to CarVolf approval | Branches · E | Available |
| FR-034 | Set business hours and facilities | Branches · E | Available (PR-015) |
| FR-035 | Add, edit, order, deactivate and delete bays | Branches · E | Available |
| FR-036 | Switch the active branch from the header | Any signed-in person | Available (PR-016) |
| FR-037 | Transfer stock between branches | Inventory · E | Planned (PR-017) |
| FR-038 | Consolidated multi-branch figures beyond the dashboard's All Branches | Overview · V | Planned (PR-018) |

### 3.3 Fields

| Field | Label | Type | Req. | Validation and message | Example |
| --- | --- | --- | --- | --- | --- |
| name | Branch Name | Text ≤ 120 | Yes | Required text | Tonk Road |
| code | Code | Text | Yes | 2–12 of A–Z, 0–9, "-": "Use 2 to 12 of A–Z, 0–9 and -." | TONK |
| type | Type | Choice | No | Workshop, Body Shop, Detailing Studio, Service Point | Workshop |
| addressLine1, 2 | Address | Text ≤ 200 | No | | 22, Tonk Road |
| stateId, cityId | State, City | Lists | No | From the location master | Rajasthan, Jaipur |
| pincode | PIN Code | PIN | No | PIN validator | 302018 |
| phone, email | Phone, Email | | No | Shared validators | |
| gstin | GSTIN | GSTIN | No | GSTIN validator; approval | 08AABCU9603R1ZV |
| upiId | UPI ID | Text | No | "Enter a UPI ID like garage@okhdfcbank." | shreeautos@okhdfcbank |
| bank.holder, bankName | Account Holder, Bank | Text ≤ 120 | No | | |
| bank.accountNumber | Account Number | Digits | No | "Account number is 9 to 18 digits."; shown masked "•••• 1234" | |
| bank.ifsc | IFSC | Text | No | "Enter an 11-character IFSC, e.g. HDFC0001234." | HDFC0001234 |

**Bay**

| Field | Req. | Validation and message | Example |
| --- | --- | --- | --- |
| Name ≤ 40 | Yes | Unique in the branch: "This branch already has a bay with this name." | Lift 2 |
| Type | Yes | Flat, Hydraulic Lift, Detailing, EV | Hydraulic Lift |
| Active | — | Switch | On |
| Order | No | 0–999: "Enter a number." / "Use a whole number." / "0 or more." / "999 or less." | 2 |

Facilities: Service Bays, Waiting Lounge, Customer Parking, AC Workshop, Wheel Alignment, Diagnostic Tools, Car Wash, Pick & Drop.

### 3.4 Business logic and data

- Allowance from the live plan; no live subscription = 1 branch (BR-018).
- The branch's GSTIN state decides CGST+SGST or IGST on its invoices; its UPI ID prints the Scan to Pay QR.
- A bay used on job cards can't be deleted; mark it inactive (BR-071).

### 3.5 Statuses

Branch: Active, Inactive. Bay: Active, Inactive.

### 3.6 Messages

| Case | Text |
| --- | --- |
| Plan limit | "Your plan allows {n} branch(es). Upgrade to add more." |
| Bay in use | "This bay is on work orders. Mark it inactive instead." |
| No branches | "No branches yet" / "CarVolf sets up the primary branch when the garage is approved." |
| No bays | "No bays yet" / "Add the lifts and flat bays in this branch so job cards can be assigned to them." |

Notifications: the bell's Alerts tab shows "branch limit" when the plan's allowance is reached (section 19).

### 3.7 Related modules and acceptance

Related: Garage Profile, Staff (branch assignment), Job Cards (bays), Invoices (GSTIN, UPI), Subscription.

- **AC-3.1** Given a plan allowing 1 branch and 1 branch in use, when Add Branch is saved, then "Your plan allows 1 branch. Upgrade to add more." (FR-032)
- **AC-3.2** Given bay Lift 2 is on JC-0062, when Delete is chosen, then the bay stays and "This bay is on work orders. Mark it inactive instead." shows. (FR-035)

---

## 4. Customer Management

### 4.1 Overview and purpose

Customers are garage-wide records shared by all branches. The Vehicles & Customers page (`/vehicles`; `/customers` redirects there) shows customers with their vehicles in expandable rows. PRD M3 (PR-021 – PR-029), WF-05, WF-07. **Available.**

### 4.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-039 | List customers with stat cards Total Customers, In Workshop, Vehicles, Multi-Vehicle; search name, mobile or registration; filter Type | Customers · V | Available (PR-025) |
| FR-040 | Add a customer | Customers · C | Available (PR-021) |
| FR-041 | Add a customer with their first vehicle in one form | Customers · C + Vehicles · C | Available (PR-023) |
| FR-042 | Warn when the mobile already belongs to another customer; save only after the user confirms | Customers · C | Available (PR-022) |
| FR-043 | Customer page: tabs Overview, Vehicles (n), Service History, Invoices; stats Total Jobs, Vehicles, Total Spent, Last Visit | Customers · V | Available (PR-024) |
| FR-044 | Edit a customer | Customers · E | Available |
| FR-045 | Archive a customer (refused while a vehicle is in the workshop) | Customers · D | Available |
| FR-046 | Export customers as CSV | Customers · X | Available (PR-026) |
| FR-047 | Record messaging consent per channel | Customers · E | Proposed (BR-032) |
| FR-048 | Merge duplicate customers | Customers · E | Proposed (BR-043) |

### 4.3 Fields

| Field | Label | Type | Req. | Validation and message | Example |
| --- | --- | --- | --- | --- | --- |
| type | Customer Type | Choice | Yes | Individual, Business, Fleet (Add Customer & Vehicle offers Individual and Business) | Individual |
| name | Name | Text ≤ 120 | Yes | Required text | Rakesh Sharma |
| companyName | Company Name | Text ≤ 160 | Business, Fleet | "Enter the company name for business and fleet customers." | Pink City Cabs Pvt Ltd |
| phone | Mobile | Mobile | Yes | Mobile validator | 98290 12345 |
| whatsapp | WhatsApp | Mobile | No | "Enter the WhatsApp number, or tick Same as phone." (Add Customer & Vehicle) | Same as phone |
| email | Email | Email | No | | rakesh.sharma@gmail.com |
| gstin | GSTIN | GSTIN | No | GSTIN validator | 08AAFCP1234K1Z5 |
| dateOfBirth | Date of Birth | Date | No | "Enter a valid date." | 14 Aug 1984 |
| gender | Gender | Choice | No | Male, Female, Other, Prefer not to say | |
| addressLine1, 2 | Address | Text ≤ 200 | No | | B-14, Malviya Nagar |
| stateId, cityId, pincode | State, City, PIN | | No (Yes in Add Customer & Vehicle) | "Choose a state." / "Choose a city." / "Enter the 6-digit PIN code." | Rajasthan, Jaipur, 302017 |
| preferredChannel | Preferred Channel | Choice | Yes | WhatsApp, Phone, Email, SMS: "Choose how to reach them." | WhatsApp |
| tags | Tags | Comma list | No | Up to 10 | fleet, VIP |
| notes | Notes | Text ≤ 1000 | No | | Prefers Saturday pick-up |

### 4.4 Business logic and data

- A customer code is allocated on save (`CU-0086`).
- Duplicate mobiles are a warning, not a block (shared family numbers).
- Lifetime Spend = issued invoice totals for the customer.
- Output: CSV `customers-{garageCode}` with Code, Customer, Company, Type, Mobile, City, Vehicles, Last Visit, Lifetime Spend.

### 4.5 Statuses

Active or Archived. "In Workshop" is derived from an open visit on any of their vehicles.

### 4.6 Messages

| Case | Text |
| --- | --- |
| Archive blocked | "This customer has a vehicle in the workshop. Close the job first." |
| Record gone | "This customer no longer exists." |
| Saved | "{name} added as {code}." / "{name} archived." |
| Empty | "No customers or vehicles yet" / "Add a customer with their vehicle, or during check-in." (without create: "Customers and their vehicles appear here once the front desk adds them.") |
| No match | "No customers or vehicles match" / "Try a name, mobile number, customer code or registration." |
| Customer invoices tab empty | "No invoices yet" / "Invoices appear here once billing starts in phase 5." — **wording outdated; billing is live.** Proposed text: "No invoices yet" / "Invoices for this customer appear here once they are issued." |

Notifications: none.

### 4.7 Related modules and acceptance

Related: Vehicles, Service Orders, Invoices, Payments.

- **AC-4.1** Given customer Rakesh Sharma with mobile +919829012345, when a new customer is added with 98290 12345, then the matching customer is shown and the save waits for confirmation. (FR-042)
- **AC-4.2** Given type Business and no company name, then "Enter the company name for business and fleet customers." (FR-040)
- **AC-4.3** Given RJ-14-CB-7781 of this customer is checked in, when Archive is chosen, then it is refused. (FR-045)

---

## 5. Vehicle Management

### 5.1 Overview and purpose

Vehicles belong to the garage and to one owner at a time. The vehicle page keeps its service history, reminders and QR sticker. PRD M4 (PR-031 – PR-037), WF-06, WF-07, WF-26, WF-27. **Available.**

### 5.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-049 | Add a vehicle against the Vehicle Master (make, model, variant) or typed | Vehicles · C | Available (PR-031) |
| FR-050 | Check a registration before adding ("This registration is already in your garage.") | Vehicles · V | Available |
| FR-051 | Vehicle page: tabs Overview, Service History, Reminders, Documents & Photos, Notes; stats Odometer, Total Jobs, Last Service | Vehicles · V | Available |
| FR-052 | Edit vehicle details and document dates | Vehicles · E | Available (PR-032) |
| FR-053 | Change owner, keeping history | Vehicles · E | Available (PR-034) |
| FR-054 | Mark Active or Inactive; archive (refused while in the workshop) | Vehicles · E / D | Available (PR-036) |
| FR-055 | Print the QR sticker; the public page shows registration, recent services and next service date, no prices or personal data | Vehicles · V | Available (PR-035) |
| FR-056 | Vehicles-only list for people without Customers · V: stats Total Vehicles, In Workshop, Insurance Due, PUC Due; filters Fuel, Status | Vehicles · V | Available |
| FR-057 | Export vehicles as CSV | Vehicles · X | Available |
| FR-058 | Upload RC, insurance and photos | Vehicles · E | Planned (PR-037) |
| FR-059 | Scan VIN with the camera | Vehicles · C | Available (VIN scanner) |

### 5.3 Fields

| Field | Label | Type | Req. | Validation and message | Example |
| --- | --- | --- | --- | --- | --- |
| registrationNo | Registration Number | Registration | Yes | Registration validator; unique in the garage | RJ-14-CB-7781 |
| customerId | Owner | Customer | Yes (create) | "Choose the owner, or add a new customer." | Rakesh Sharma |
| make | Make | Text ≤ 60 | Yes | Required text | Maruti Suzuki |
| model | Model | Text ≤ 80 | Yes | Required text | Swift |
| variant | Variant | Text ≤ 120 | No | From the master or typed | VXi |
| year | Year | Year | No | "Enter a year between 1950 and {next year}." | 2021 |
| fuel | Fuel | Choice | No (Yes in Add Customer & Vehicle) | Petrol, Diesel, CNG, LPG, Electric, Hybrid; "Choose the fuel type." | Petrol |
| transmission | Transmission | Choice | No | Manual, Automatic, AMT, CVT, DCT, iMT | Manual |
| colour | Colour | Text ≤ 40 | No | | Pearl Arctic White |
| vin | VIN | Text | No | 11–17 characters, no I, O, Q: "Enter the 17-character VIN (chassis number)." | MA3EWDE1S00123456 |
| engineNo | Engine Number | Text ≤ 30 | No | Upper-cased | K12MN1234567 |
| odometerKm | Odometer (km) | Integer | No (Yes in Add Customer & Vehicle) | 0–2,000,000: "Enter the odometer reading in km." | 45,210 |
| insuranceProvider, insurancePolicyNo | Insurer, Policy No. | Text ≤ 80 / 60 | No | | ICICI Lombard, 3001/1234567 |
| insuranceExpiry, pucExpiry, rcExpiry, warrantyExpiry | Dates | Date | No | "Enter a valid date." | 12 Jan 2027 |
| nextServiceDue | Next Service Date | Date | No | | 20 Feb 2027 |
| nextServiceKm | Next Service (km) | Integer | No | "Enter the next service reading in km." | 50,000 |
| notes | Notes | Text ≤ 2000 | No | | |

### 5.4 Business logic and data

- Each check-in updates the odometer (BR-037).
- Reminder status per date: Not Set, Expired, Due Today, Due in N days (≤ 30), OK (BR-158).
- Output: CSV with Registration, Make, Model, Variant, Year, Fuel, Owner, Owner Mobile, Last Service, Status; QR sticker; public history page.

### 5.5 Statuses

**In Workshop** (open visit, derived), **Active**, **Inactive**; Archived hidden. Reminder statuses as in 5.4.

### 5.6 Messages

| Case | Text |
| --- | --- |
| Duplicate | "This registration is already in your garage." |
| Archive blocked | "This vehicle is in the workshop. Close the job first." |
| Same owner | "{owner} already owns this vehicle." |
| Owner changed | "{reg} now belongs to {owner}." |
| Empty | "No vehicles yet"; filtered: "No vehicles match" / "Try a registration, make, model, owner name or mobile number." |
| Documents tab | "No documents or photos" / "RC, insurance and inspection photo uploads arrive with file storage." |

Notifications: none sent. Reminders are shown, not sent (section 19, FR-203).

### 5.7 Related modules and acceptance

Related: Customers, Service Orders, Vehicle Master (console), Reminders.

- **AC-5.1** Given RJ-14-CB-7781 exists, when "rj 14 cb 7781" is added, then "This registration is already in your garage." (FR-050)
- **AC-5.2** Given insurance expiry is 10 days away, then Reminders shows "Due in 10 days" and the vehicle counts in Insurance Due. (FR-051, FR-056)

---

## 6. Service Orders

### 6.1 Overview and purpose

A service order is one **visit** of a vehicle, identified by a **Job ID** (`CVG001_0142`) from arrival to exit. It is opened at **Check-In** (`/check-in`) or, in garages without Check-In, by **Create Job Card**. The visit then moves through inspection, estimate, job card, QC, delivery and gate (section 1 of document 04). This section covers opening the visit, Ready to Deliver (`/delivery`), Return Without Repair (`/rwr`) and Completed Jobs (`/completed`). PRD M5 (PR-041 – PR-050), WF-09, WF-29, WF-30. **Available.**

New garages start with Check-In, Inspections and QC switched **off** (Settings → Workflow); CarVolf turns on the steps a garage uses, in support mode (FR-205).

### 6.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-060 | Check-In list: tabs All, Checked In, Inspection, Estimate, RWR; stat cards Awaiting Decision, Estimates Sent, Checked In Today, RWR (Today) | Check-In · V | Available |
| FR-061 | Check in a vehicle: find it (or add it), record odometer, source, complaint and advisor; allocate the Job ID | Check-In · C | Available (PR-041) |
| FR-062 | Warn when the vehicle already has an open visit; open a second only after the user confirms | Check-In · C | Available (BR-049) |
| FR-063 | Link a check-in to the vehicle's earlier RWR visit and close its follow-up as Returned | Check-In · C | Available (BR-176) |
| FR-064 | From a checked-in visit: Send to Inspection, Send to Estimate, Return Without Repair | Check-In · E | Available |
| FR-065 | Create Job Card: open the visit and its job card in one page, straight into In Service | Job Cards · C | Available (PR-041) |
| FR-066 | Ready to Deliver list: tabs Ready for Delivery, Gate Pass Issued, All; Bill column (Paid, Partial, Unpaid, Pay Later, Not Issued) | Delivery · V | Available |
| FR-067 | Hold the vehicle under Job Cards → Payments until the invoice is issued and paid or Pay Later; stats Vehicles Held, Amount Due, Invoices Not Issued | Delivery · V | Available (PR-047) |
| FR-068 | Tick the handover checklist; issue a gate pass with receiver details and odometer out | Delivery · E / C | Available |
| FR-069 | Verify at the gate by scanning the pass QR or entering its 6-digit OTP; release closes the visit | Delivery · E | Available (PR-048) |
| FR-070 | Mark Return Without Repair from any open stage with a reason | RWR · C | Available (PR-050) |
| FR-071 | RWR list: tabs Awaiting Handover, Handed Back, All; filters Period, Reason; stats Total RWR, Awaiting Handover, Rejected Estimates, Top Reason; printable RWR report | RWR · V | Available |
| FR-072 | Record RWR follow-up (outcome, date, notes) and hand-back | RWR · E | Available |
| FR-073 | Completed Jobs list: filters Year (default current), Technician, Payment (Paid, Partial, Unpaid, Overdue, Not Invoiced); stats Completed, Revenue, Top Visiting Customer, Top Spending Customer | Completed · V | Available (PR-049) |
| FR-074 | Export deliveries, RWR cases and completed jobs as CSV | Delivery / RWR / Completed · X | Available |
| FR-075 | Block check-in above 110 % of the plan's monthly vehicle limit (warn above 100 %) | Check-In · C | Partial (PR-179: usage shown, not enforced) |
| FR-076 | Appointments converted to check-ins | Appointments · C | Planned (PR-191) |
| FR-077 | Check-in photos and belongings list | Check-In · C | Planned |

### 6.3 Fields

**Check-In**

| Field | Label | Type | Req. | Validation and message | Example |
| --- | --- | --- | --- | --- | --- |
| vehicleId | Find Vehicle | Vehicle | Yes | "Find the vehicle, or add a new one." | RJ-14-CB-7781 |
| odometerIn | Odometer (km) | Integer ≤ 7 digits | Yes | "Enter the odometer reading in km." | 45,210 |
| source | Source | Choice | Yes | Walk-in, Appointment, Pick-Up, Tow-In | Walk-in |
| complaint | Complaint | Text ≤ 1000 | Yes | "Enter the customer's complaint." / "Keep the complaint under 1000 characters." | Brake noise from front left; AC not cooling |
| advisorStaffId | Service Advisor | Staff | No | Active staff | Priya Meena |

**Create Job Card** adds: Work Requested (replaces Complaint; "Enter the work the customer wants done."), Assigned Engineer, Expected Delivery (date, "Pick a date."), Notes (≤ 2000), and optional service, part and charge lines (section 9.3).

**Return Without Repair**

| Field | Req. | Validation and message | Example |
| --- | --- | --- | --- |
| Reason | Yes | Cost too high, Repairing elsewhere, Diagnosis only, Parts unavailable, Takes too long, Other: "Choose a reason." | Cost too high |
| Note | When Other | ≤ 500: "Add a note for the reason." | |

**Gate pass**

| Field | Label | Req. | Validation and message | Example |
| --- | --- | --- | --- | --- |
| receiverName | Receiver Name | Yes | 2–80: "Enter the receiver's name." | Rakesh Sharma |
| receiverPhone | Receiver Mobile | Yes | Mobile validator | 98290 12345 |
| relation | Relation to Owner | Yes | Owner, Family, Driver, Company Representative, Other: "Choose the receiver's relation to the owner." | Owner |
| idProofType | ID Shown | Yes | Driving Licence, Aadhaar, PAN, Voter ID, Passport, Company ID, Other: "Choose the ID shown." | Driving Licence |
| idProofLast4 | ID Last 4 Characters | Yes | "Enter only the last 4 letters or digits of the ID." | 7781 |
| odometerOut | Odometer Out (km) | Yes | Not below odometer in | 45,236 |
| remarks | Remarks | No | ≤ 300 | |
| OTP (at gate) | OTP | Yes (if not scanned) | "Enter the 6-digit OTP." | 482913 |

**Handover checklist:** Vehicle washed and cleaned; Customer belongings returned; Old parts handed over; Keys and service documents handed over.

**RWR follow-up:** Outcome (Not Contacted, Will Return, Not Interested; "Returned" is set by the system), Follow-up Date, Notes (≤ 1000).

### 6.4 Business logic and data

- Stage moves follow document 04, BR-001 – BR-004. The Job ID never resets (BR-052).
- Delivery: gate pass only with every check ticked, the invoice issued and paid or Pay Later, and the visit Ready for Delivery (BR-168 – BR-172). OTP valid for the garage's set minutes (default 30); 5 wrong OTPs lock the pass.
- RWR releases job card reservations; fitted parts stay issued (BR-059).
- Outputs: job and timeline, delivery record, gate pass (`GP-0043`) with QR and OTP, RWR case, CSVs (deliveries: Job ID, Job Card No., Customer, Vehicle, Registration, Bill, Balance, Status, Gate Pass No., Ready Since, Delivered; RWR and Completed columns as listed on their pages).

### 6.5 Statuses

| Object | Values |
| --- | --- |
| Visit stage | Checked In, Inspection, Estimate, In Service, Quality Check, Ready for Delivery, Delivered, RWR, Cancelled (diagram: document 04 §1.1) |
| Delivery | Ready for Delivery → Gate Pass Issued → Delivered (Gate Pass Issued → Ready when the job card is reopened) |
| RWR case | Awaiting Handover → Handed Back; follow-up Not Contacted, Will Return, Not Interested, Returned |

### 6.6 Messages

| Case | Text |
| --- | --- |
| Second open visit | "{reg} already has an open job, {jobNumber}." |
| Moved on | "{job} has already moved on from check-in." |
| Checked in | "Checked in as {n}." (+ "Linked to the earlier RWR visit {x}.") |
| Gate checks | "Finish the handover checklist first: {items}." / "Issue the invoice before the gate pass." / "{inv} isn't paid. Record the payment or allow Pay Later first." |
| Odometer | "Odometer out can't be less than at check-in ({km} km)." |
| OTP | "Wrong OTP. {n} attempts left." / "Too many wrong OTPs for {gp}. The service desk must issue a new gate pass." / "The OTP for {gp} has expired. Scan the printed QR or issue a new gate pass." |
| Check-In empty | "No vehicles checked in" / "Check in the next vehicle to start its Job ID." |
| Delivery empty | "No vehicles waiting for delivery" / "A vehicle appears here once its Job Card is completed and its bill is paid or allowed Pay Later." |
| RWR empty | "No vehicles returned without repair" / "Cases appear here when a job is marked RWR from Check-In, an inspection, an estimate or a job card." |
| Completed empty | "No completed jobs yet" / "Jobs appear here once the vehicle is delivered to the customer." |

**Notifications (in-app):** Vehicle checked in ("{reg} checked in", to Check-In viewers); Returned without repair ("{job} returned without repair", warning, always on, to RWR viewers); Vehicle ready ("{job} ready for delivery", to Delivery viewers). Customer messages (check-in confirmation, vehicle ready) are **Planned** (PR-151).

### 6.7 Related modules and acceptance

Related: Vehicles, Customers, Inspections, Estimates, Job Cards, Invoices, Payments.

- **AC-6.1** Given RJ-14-CB-7781 has open visit CVG001_0142, when it is checked in again without confirming, then "RJ-14-CB-7781 already has an open job, CVG001_0142." (FR-062)
- **AC-6.2** Given CVG001_0142 is Ready for Delivery with invoice INV-0052 unpaid, when Issue Gate Pass is chosen, then "INV-0052 isn't paid. Record the payment or allow Pay Later first." (FR-068)
- **AC-6.3** Given a gate pass, when 5 wrong OTPs are entered, then the pass locks and only a new pass can release the vehicle. (FR-069)
- **AC-6.4** Given odometer in 45,210 km, when odometer out 45,100 is entered, then it is refused. (FR-068)

---

## 7. Vehicle Inspections

### 7.1 Overview and purpose

A component-by-component check of the vehicle (`/inspections`, module `inspections`), whose findings become job card tasks and parts. PRD M6 (PR-051 – PR-055), WF-08. **Available** when the garage has Inspections switched on.

### 7.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-078 | List inspections: filter Status (In Progress, Completed); stats Pending, Completed Today, Issues Flagged | Inspections · V | Available |
| FR-079 | Start an inspection from Check-In with type, priority and inspector | Check-In · E | Available |
| FR-080 | Fill the default checklist: result, condition, action, part, remarks per row; add custom rows under Other | Inspections · E | Available (PR-051) |
| FR-081 | Choosing a condition presets result and action (Worn → Attention, Replace) | Inspections · E | Available |
| FR-082 | Finish: every row needs a result; actioned rows become job card tasks, Replace rows with a part become part lines | Inspections · E | Available (PR-052) |
| FR-083 | Mark RWR from the inspection | RWR · C | Available |
| FR-084 | Print an A4 inspection report | Inspections · V | Available (PR-053) |
| FR-085 | Garage-defined checklists | Settings · S | Planned (PR-054) |
| FR-086 | Photos per row | Inspections · E | Planned (PR-055) |

### 7.3 Fields

| Field | Label | Type | Req. | Validation and message | Example |
| --- | --- | --- | --- | --- | --- |
| type | Type | Choice | Yes | Pre-Service, Insurance Survey, Pre-Delivery, Diagnostics, Full | Pre-Service |
| priority | Priority | Choice | Yes | Low, Medium, High | Medium |
| inspectorStaffId | Inspector | Staff | No | Active staff: "Inspector not found." | Arjun Singh |
| item.component | Component | Text ≤ 120 | Yes | "Enter the component name." | Front Brake Pads |
| item.result | Result | Choice | Yes to finish | OK, Attention, Issue | Attention |
| item.condition | Condition | Choice | No | Good, Scratched, Dent, Worn, Cracked, Leaking, Loose, Damaged, Corroded, Low | Worn |
| item.action | Action | Choice | No | No Action, Polish/Repair, Replace, Dent Repair, Repair, Tighten, Clean/Treat, Top Up, Adjust, Monitor | Replace |
| item.partId | Part | Part | No | Must be in the catalogue | Brake pads — front (BP-SWF-F) |
| item.remarks | Remarks | Text ≤ 500 | No | | 2 mm left |
| items | — | 1–200 rows | Yes | "Add at least one item." / "Keep the checklist under 200 items." | |

**Default checklist:** Exterior (6), Interior (5), Engine & Fluids (6), Brakes (4), Tyres & Wheels (4), Suspension & Steering (4), Electrical & Lights (5), AC & HVAC (4), Other (custom). Full list in `src/config/checklists.ts`.

### 7.4 Business logic and data

- One inspection in progress per visit; completed inspections are read-only (BR-044 – BR-047).
- No Action and Monitor create no task; every other action creates a task "{Action} · {Component}".
- Output: inspection (`INS-0003`), job card with tasks and reserved part lines, visit In Service; A4 report.

### 7.5 Statuses

In Progress (stored *draft*) → Completed. Row result: OK, Attention, Issue.

### 7.6 Messages

| Case | Text |
| --- | --- |
| Missing results | "{k} items have no result. Mark each one OK, Attention or Issue." |
| Already running | "{job} already has inspection {n} in progress." |
| Locked | "{n} is completed and can't be changed." |
| Part removed | "A part on the checklist is no longer in the catalogue. Pick it again." |
| Empty | "No inspections yet" / "Inspections start from Check-In with Send to Inspection." |
| No match | "No inspections match" / "Try an inspection number, Job ID, customer or registration, or another status." |

Notifications: none.

### 7.7 Related modules and acceptance

Related: Check-In, Job Cards, Estimates, Inventory.

- **AC-7.1** Given 38 rows with 2 left blank, when Finish is chosen, then "2 items have no result. Mark each one OK, Attention or Issue." (FR-082)
- **AC-7.2** Given Front Brake Pads = Worn, Replace, part BP-SWF-F with 4 in stock, when finished, then the job card has task "Replace · Front Brake Pads" and a reserved part line. (FR-082)

---

## 8. Job Cards

### 8.1 Overview and purpose

The workshop's plan and record of work for a visit (`/job-sheets`, module `job_sheets`): tasks, services, parts, charges, engineer, bay and timings. Quality Control (`/qc`, module `qc`) is the check before delivery and is included here. PRD M5 (PR-042 – PR-046), WF-10 – WF-12, WF-16, WF-17. **Available.**

### 8.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-087 | List job cards: tabs In Progress, Pending for Parts, Awaiting QC (when QC is on), All; filters Engineer (incl. My Jobs), Opened; stats Active, Completed Today, Overdue, Awaiting Parts | Job Cards · V | Available |
| FR-088 | Open a job card from an inspection, an approved estimate or Create Job Card; one per visit | Job Cards · C | Available |
| FR-089 | Assign engineer, bay, expected delivery date and time | Job Cards · E | Available (WF-11) |
| FR-090 | Start; move tasks Pending → In Progress → Done or Skipped; pause with a reason; resume | Job Cards · E | Available (WF-12) |
| FR-091 | Add service, part, labour and other lines; part lines reserve stock; remove unfitted lines | Job Cards · E | Available (PR-044) |
| FR-092 | Retry pending parts; every stocked part line goes on the job card's draft PO automatically (Create PO when it was skipped); In Stock / Out of Stock tag per part line | Job Cards · E (automatic PO), Inventory · C (Create PO) | Available |
| FR-093 | Work Complete: issue reserved parts; send to QC, or complete directly when QC is off | Job Cards · E | Available (WF-16) |
| FR-094 | Reopen a completed job card with a reason | Job Cards · S | Available |
| FR-095 | Workshop instructions and recommendations for future work (due km, due date, priority) | Job Cards · E | Available |
| FR-096 | Print an A4 job card | Job Cards · V | Available (PR-045) |
| FR-097 | QC queue (Job Card No., Vehicle, Engineer, Bay, Waiting Since, Attempt) and history (Result, Score, Failed Items, Inspector); stats Pending QC, 7-Day Pass Rate, Ready for Delivery, Common Failure Points | QC · V | Available |
| FR-098 | Submit QC: mark every checklist item pass or fail with remarks | QC · C | Available (PR-046) |
| FR-099 | Export job cards and QC history as CSV | Job Cards · X, QC · X | Available |
| FR-100 | Live bay board | Workshop · V | Planned (PR-193) |
| FR-101 | Block double-booking of a bay | Job Cards · E | Proposed [Confirm] (BR-073) |

### 8.3 Fields

**Assignment**

| Field | Label | Req. | Validation and message | Example |
| --- | --- | --- | --- | --- |
| engineerStaffId | Engineer | No | Active staff: "Engineer not found." | Mohit Kumar |
| bayId | Bay | No | Active, at the job's branch: "Bay not found at this branch." | Lift 2 |
| expectedDate, expectedTime | Expected Delivery, Time | No | "Pick a date." / "Pick a time." (HH:MM) | 24 Nov 2026, 17:30 |

**Line** (also used by Create Job Card)

| Kind | Fields and rules | Example |
| --- | --- | --- |
| Service | Service from the branch catalogue: "Choose a service." | General Service — Petrol, ₹1,800.00, GST 18 % |
| Part | Part from inventory: "Choose a part."; quantity (Quantity validator) | Engine oil 5W-30, 3.5 litre |
| Labour | Description 2–160: "Describe the labour."; GST rate | Brake caliper overhaul, ₹650.00 |
| All | Unit price (Rupees); discount "Enter rupees, e.g. 100." | |

**Other forms:** Reason (pause, reopen) 3–500: "Give a reason."; Instructions ≤ 4000; Recommended Work 3–300 ("Describe the recommended work."), Priority, Due at (km) ("Enter km as a whole number."), Due by.

**QC submission:** Inspector ("Choose the inspector."), Notes ≤ 1000, each item Passed yes/no ("Mark each item pass or fail.") with Remarks ≤ 300. QC checklist: Engine & Mechanical (5), Brakes & Suspension (4), Electrical & Lights (3), Road Test (3), Finish & Handover (3).

### 8.4 Business logic and data

- Part lines reserve stock at the job's branch; short lines are Pending and the job card is Awaiting Parts; PO receipts fill waiting lines oldest first (BR-054, BR-055).
- Work Complete needs no pending parts and every task Done or Skipped (BR-089). Whether QC applies is read from the garage's settings on the server (BR-090).
- QC pass: Completed and locked, visit Ready for Delivery, draft invoice created. QC fail: back to In Progress with a rework task per failed item. Score = share of items passed.
- A completed job card is locked; reopening needs Job Cards · S, a reason and no issued invoice (BR-057, BR-058).
- Outputs: job card (`JC-0062`), tasks, priced lines, stock reservations and issues, QC checks, draft invoice, CSV (Job Card No., Job ID, Customer, Vehicle, Registration, Engineer, Bay, Started, Expected, Overdue, Status, Est. Total).

### 8.5 Statuses

| Status | Meaning |
| --- | --- |
| Received | Opened, work not started |
| In Progress | Work started |
| Awaiting Parts | At least one part line short (set automatically) |
| Paused | Stopped with a reason |
| Awaiting QC | Work complete, waiting for QC |
| Completed | QC passed, or QC off; locked |
| Delivered | Vehicle released at the gate |
| RWR, Cancelled | Closed without completing |

Transitions: diagram in document 04, WF-10. Task: Pending, In Progress, Done, Skipped. Part line: Available, Reserved, Pending, Issued. QC result: Passed, Failed.

### 8.6 Messages

| Case | Text |
| --- | --- |
| Pending parts | "Waiting for {n} parts: {names}." |
| Not started / paused | "Work on {wo} hasn't started." / "{wo} is paused. Resume it first." |
| Locked | "{wo} is completed and locked. Reopen it to make changes." |
| Fitted line | "{line} has been fitted and can't be removed." |
| Reopen | "Reopening a completed job card needs the Job Cards settings right." / "Invoice {n} has been issued for this visit. Void it before reopening." |
| PO shortages | "Every pending part is already on an open purchase order for this job card." |
| Empty | "No Job Cards here" / "Use Create Job Card for a vehicle in the workshop. Completed inspections and approved estimates open one too." |
| QC queue empty | "Nothing waiting for QC" / "Job cards appear here when the technician marks work complete." |

**Notifications (in-app):** "{wo} ready for QC" to QC viewers on Work Complete; "{job} ready for delivery" to Delivery viewers on QC pass or completion without QC.

### 8.7 Related modules and acceptance

Related: Service Orders, Inspections, Estimates, Inventory, Purchase Orders, QC, Invoices, Branches (bays), Staff.

- **AC-8.1** Given a line for 4 brake pads with 1 available, when added, then 1 is reserved, the line is Pending and the job card is Awaiting Parts. (FR-091)
- **AC-8.2** Given JC-0062 with one task still In Progress, when Work Complete is chosen, then it is refused. (FR-093)
- **AC-8.3** Given QC on, when QC fails on "Brake pedal feel", then JC-0062 returns to In Progress with a rework task for that item and the visit to In Service. (FR-098)
- **AC-8.4** Given INV-0052 issued for the visit, when Reopen is chosen, then it is refused until the invoice is voided. (FR-094)

---

## 9. Estimates

### 9.1 Overview and purpose

The priced quote the customer approves before work starts, and again for extra work (`/estimates`, module `estimates`). PRD M7 (PR-061 – PR-066), WF-14, WF-15, WF-17. **Available.**

### 9.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-102 | List estimates: filter Status (Draft, Sent, Expired, Approved, Rejected); stats Open, Awaiting Approval, Approved (30 Days), Avg. Value | Estimates · V | Available |
| FR-103 | Create an estimate for a visit with services, parts and charges, discount by amount or percent, notes | Estimates · C | Available (PR-061) |
| FR-104 | Save as Draft, or Save & Send; Send sets valid-until from the garage's validity days | Estimates · C / E | Available (PR-062) |
| FR-105 | Edit: a draft changes in place; a sent, approved or rejected estimate becomes a new draft version with the same number | Estimates · E | Available (PR-063) |
| FR-106 | Record approval (opens or updates the job card) or rejection with a reason | Estimates · E | Available (PR-064, PR-065) |
| FR-107 | Show Expired for sent estimates past valid-until; refuse approval until revised | Estimates · V | Available |
| FR-108 | Print and share the estimate | Estimates · V | Available |
| FR-109 | Export estimates as CSV | Estimates · X | Available |
| FR-110 | Send by WhatsApp or SMS with an approval link | Estimates · E | Planned (PR-066) |
| FR-111 | Manager approval for discounts above a set percentage | Estimates · E | Proposed [Confirm] (BR-083) |

### 9.3 Fields

| Field | Label | Type | Req. | Validation and message | Example |
| --- | --- | --- | --- | --- | --- |
| jobId | Job | Visit | Yes | Open visit without an estimate: "{job} already has estimate {n}. Open it to make changes." | CVG001_0142 |
| service.garageServiceId | Service | Catalogue | Yes (unless custom) | "Choose a service." | Brake Service |
| service.description | Name | Text ≤ 200 | Yes | "Enter the service name." | Brake Service — Front |
| service.minutes | Minutes | Integer ≤ 4 digits | No | "Enter whole minutes." | 60 |
| part.partId / name | Part | Part or typed name | Yes | "Choose a part, or type its name." | Brake pads — front |
| part.quantity | Qty | Quantity | Yes | Quantity validator | 1 |
| charge.kind | Type | Choice | Yes | Labour, Other | Other |
| charge.description | Description | Text | Yes | "Describe the charge, e.g. Towing or Diagnosis." | Diagnosis |
| unitPrice | Price | Rupees | Yes | Rupees validator | 2,450.00 |
| taxRate | GST | Rate | Yes | GST validator | 18 % |
| discountMode, discount | Discount | Amount or % | No | "Enter a percentage up to 100, e.g. 10 or 7.5." / "Enter the discount in rupees, e.g. 500." / "The discount is more than the estimate before tax." | 10 % |
| notes | Notes | Text ≤ 2000 | No | | Valid for parts in stock today |
| Limits | — | — | — | 100 services, 100 parts, 50 charges; at least one line: "Add at least one service, part or charge." | |
| Duplicates | — | — | — | "This service is already on the estimate." / "This part is already on the estimate. Change that line's quantity instead." | |

**Reject:** Reason (RWR reasons) required; Note ≤ 500, required for Other.

### 9.4 Business logic and data

- The first save moves a checked-in visit to Estimate. Validity default 15 days (Settings → Documents, 1–90).
- Tax per line: taxable = qty × price − discount; CGST+SGST within the branch's state, IGST otherwise (BR-079).
- Approval opens the job card with reserved parts, or syncs an existing job card to the new version (BR-094). Rejection before work = RWR at estimate stage; mid-job = recorded, work continues.
- No stock moves on an estimate (BR-082). Maximum 99 versions.
- Outputs: estimate `EST-0012` (version n), CSV (Estimate No., Version, Job ID, Customer, Vehicle, Registration, Labour, Parts, Total, Status, Valid Until).

### 9.5 Statuses

Draft → Awaiting Approval (stored *sent*) → Approved / Rejected; **Expired** derived from Awaiting Approval past valid-until. Any decided version edits into a new Draft version. Diagram: document 04, WF-14.

### 9.6 Messages

| Case | Text |
| --- | --- |
| Expired | "{label} expired on {date}. Revise it to confirm prices, then send it again." |
| Revised | "{e} has been revised. Open the current version." |
| Not sent | "Send {e} before recording the customer's decision." |
| Versions | "{n} has reached 99 versions. Start a new visit for further changes." |
| No send right | "You don't have permission to send estimates. Save it as a draft." |
| Empty | "No estimates yet" / "Create one for a checked-in vehicle, or use Send to Estimate on the check-in." |

**Notification (in-app):** "Estimate {label} sent for approval" with "{job} · ₹{total}" to Estimates viewers.

### 9.7 Related modules and acceptance

Related: Service Orders, Inspections, Job Cards, Inventory (catalogue), Settings (validity, GST).

- **AC-9.1** Given EST-0012 sent on 1 Nov with 15 days' validity, when approval is recorded on 20 Nov, then it is refused with the expiry message. (FR-107)
- **AC-9.2** Given EST-0012 v1 approved and the job card open, when a ₹3,200.00 clutch line is added and v2 approved, then the job card gains the line and its tasks. (FR-105, FR-106)
- **AC-9.3** Given a 12 % discount on a ₹10,000.00 estimate, then the discount is ₹1,200.00 spread across the lines before tax. (FR-103)

---

## 10. Invoices

### 10.1 Overview and purpose

GST tax invoices and payment memos for jobs and counter sales (`/invoices`, module `invoices`). PRD M8 (PR-071 – PR-082), WF-18. **Available.**

### 10.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-112 | List invoices: stats Issued This Month, Collected This Month, Outstanding, Overdue; filters Status (Draft, Unpaid, Partial, Paid, Overdue, Void), Kind, date range | Invoices · V | Available |
| FR-113 | Draft the job invoice automatically from the job card on QC pass or completion | System | Available (PR-071) |
| FR-114 | Create a counter sale (no job) for a customer, optional vehicle | Invoices · C | Available (PR-073) |
| FR-115 | Edit a draft: customer, vehicle, place of supply, GST on or off, lines, due date, notes, terms | Invoices · C | Available |
| FR-116 | Issue: number allocated, due date set | Invoices · E | Available |
| FR-117 | Void an issued invoice with a reason; reissue a job invoice as a new draft | Invoices · D / C | Available (PR-077) |
| FR-118 | Print the invoice with a UPI Scan to Pay QR when the branch has a UPI ID | Invoices · V | Available (PR-076) |
| FR-119 | Export invoices as CSV | Invoices · X | Available |
| FR-120 | Credit notes and refunds | Invoices · D | Planned (PR-080) |
| FR-121 | GSTR-1 export | Reports · X | Available (Reports → GST: tables 4A, 5, 7, 8, 12, 13 as offline-tool CSVs; 9B waits for credit notes) |
| FR-122 | Tax summary by GST rate on the printed invoice | Invoices · V | Proposed (calculation exists, not printed) |
| FR-123 | Invoice numbering by financial year | Settings | Proposed [Confirm] (BR-108) |

### 10.3 Fields

| Field | Label | Type | Req. | Validation and message | Example |
| --- | --- | --- | --- | --- | --- |
| customerId | Customer | Customer | Yes (counter sale) | "Choose the customer." | Rakesh Sharma |
| vehicleId | Vehicle | Vehicle | No | Must be the customer's: "Choose one of the customer's vehicles." | RJ-14-CB-7781 |
| customerGstin | Customer GSTIN | GSTIN | No | GSTIN validator | 08AAFCP1234K1Z5 |
| placeOfSupplyStateId | Place of Supply | State | Yes | "Choose the place of supply." | Rajasthan (08) |
| withGst | With GST | Switch | — | Off = Payment Memo, all lines 0 % | On |
| dueDate | Due Date | Date | No | Not in the past; blank = due on issue | 30 Nov 2026 |
| notes, terms | Notes, Terms | Text ≤ 2000 | No | Terms default from Settings → Documents | |
| lines | Items | 1–150 rows | Yes | "Add at least one service or part." | |
| line.description | Item | Text ≤ 200 | Yes | "Describe the item." | Engine oil 5W-30 |
| line.hsnSac | HSN/SAC | 4, 6 or 8 digits | No | "HSN/SAC is 4, 6 or 8 digits." | 2710 |
| line.quantity, unit | Qty | Quantity, unit ≤ 20 | Yes | Quantity validator | 3.5 litre |
| line.unitPrice | Rate (₹) | Rupees | Yes | | 620.00 |
| line.discount | Discount (₹) | Rupees | No | "The discount is more than the line amount." | 100.00 |
| line.taxRate | GST | Rate | Yes | Default 18 % | 18 % |
| line.partId | Part | Part | Counter sale parts | "{desc}: choose the part from inventory so stock can be updated." | |
| Void reason | Reason | Text 3–300 | Yes | "Give a reason for voiding, e.g. Wrong customer." | Wrong customer |

### 10.4 Business logic and data

- Rules BR-097 – BR-106: issue only after the job card is completed; issued invoices never change; void then reissue; gap-free numbers allocated at issue; void blocked while paid; one open invoice per visit; counter sales take stock at issue and restore it on void; overdue derived.
- Totals: taxable, CGST/SGST (odd paisa to SGST) or IGST, round-off to the rupee, total, amount in words.
- **Printed document:** Tax Invoice or Payment Memo; seller (icon, garage, branch, address, phone, email, website, GSTIN); invoice no., date, due date, Job ID, place of supply; customer (name, mobile, GSTIN for business, address); vehicle (registration, make and model, colour and year, odometer); lines (#, description with part no., HSN/SAC, qty, rate, discount, taxable, GST, amount); totals; paid and balance due; terms and notes; signatures; UPI QR "Scan to Pay · ₹{balance}" when issued with a balance; footer line. Drafts are marked "Draft, not a tax invoice"; voids show "Void: {reason}".
- Outputs: invoice `INV-0052` or memo `PM-0003`, CSV (Invoice No., Kind, Job ID, Date, Due Date, Customer, Vehicle, Registration, Amount, Paid, Balance, Status, Overdue, Pay Later).

### 10.5 Statuses

Document: **Draft → Issued → Void**. Payment (while issued): **Unpaid → Partial → Paid**, with **Overdue** (derived) and **Pay Later** (flag). Diagram: document 04, WF-18.

### 10.6 Messages

| Case | Text |
| --- | --- |
| Too early | "{job} isn't completed yet. Invoice it once its Job Card is completed." |
| Zero | "The invoice total must be more than zero." |
| Past due date | "The due date can't be in the past." |
| Void blocked | "{number} has ₹{x} paid against it; it can't be voided." |
| Issued edit | "{number} is issued; it can't change. Void it and reissue to correct it." |
| Already billed | "This job is already billed on {number}." |
| No issue right | "You don't have permission to issue invoices. Save it as a draft." |
| Empty | "No invoices yet" / "A draft appears here when a Job Card is completed. Create a counter sale for parts sold over the counter." |

**Notification (in-app):** "Invoice {number} issued" to Invoices viewers — **off by default** (Settings → Alerts: Invoice Raised has Push off). Email and WhatsApp to the customer are **Planned** (PR-151).

### 10.7 Related modules and acceptance

Related: Job Cards, Payments, Delivery, Customers, Inventory (counter sale), Settings (Tax, Documents, Numbering), Branches (GSTIN, UPI).

- **AC-10.1** Given a Jaipur branch (state 08) and place of supply Rajasthan, when a ₹1,000.00 line at 18 % is issued, then CGST ₹90.00 and SGST ₹90.00 print. Given place of supply Haryana, IGST ₹180.00 prints. (FR-116)
- **AC-10.2** Given INV-0052 with ₹500.00 paid, when Void is chosen, then it is refused. (FR-117)
- **AC-10.3** Given a counter sale of 2 wiper blades with 1 in stock, when issued, then it is refused and no number is used. (FR-114)
- **AC-10.4** Given GST off, then the document prints as Payment Memo `PM-…` with "No GST is charged on this payment memo; it is not a tax invoice." (FR-115)

---

## 11. Payments

### 11.1 Overview and purpose

Money received against issued invoices, receipts, Pay Later and outstanding dues (`/payments`, `/payments/outstanding`, module `payments`). PRD M8 (PR-074 – PR-078), WF-19. **Available.**

### 11.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-124 | Payments page: period (This Month, Last Month, This Financial Year); stats Total Collected, Today, Collection Rate, Pending Dues; Collected by Month; By Method; Recent Transactions | Payments · V | Available |
| FR-125 | Record a Full or Partial payment against one or more invoices of the same customer, with a receipt | Payments · C | Available (PR-074) |
| FR-126 | Allow Pay Later with a due date | Payments · E | Available (PR-075) |
| FR-127 | Outstandings: stats 0–30, 31–60, 61–90, 90+ Days; filter Ageing; actions Collect, Remind | Payments · V | Available (PR-078) |
| FR-128 | Export outstanding dues as CSV | Payments · X | Available |
| FR-129 | Send a payment reminder (Remind button) | Payments · E | Planned (button disabled: "WhatsApp reminders arrive in a later release.") |
| FR-130 | Export received payments as CSV | Payments · X | Proposed |
| FR-131 | Advances, refunds, bounced cheques | Payments · E | Proposed (BR-116, BR-117) |
| FR-132 | Online payment link | Payments · C | Proposed (PR-081) |

### 11.3 Fields

| Field | Label | Type | Req. | Validation and message | Example |
| --- | --- | --- | --- | --- | --- |
| mode | Payment Type | Choice | Yes | Full, Partial, Pay Later; "A full payment must clear the balance. Choose Partial for less." | Partial |
| invoiceIds | Invoices | List | Yes | "Choose at least one invoice." | INV-0052, INV-0049 |
| method | Method | Choice | Yes (not Pay Later) | UPI, Cash, Card, Bank Transfer, Cheque, Net Banking, Wallet: "Choose how the customer paid." | UPI |
| amount | Amount (₹) | Rupees | Yes (not Pay Later) | "Enter an amount, e.g. 2500 or 2500.50." | 4,500.00 |
| reference | Reference | Text ≤ 60 | Cheque, Bank Transfer, Net Banking | "Enter the cheque number." / "Enter the transaction reference (UTR)." | 432198765012 |
| receivedOn | Received On | Date | Yes | Not in the future: "The payment date can't be in the future." | 23 Nov 2026 |
| note | Note | Text ≤ 300 | No | | Paid by son |
| dueDate | Balance Due By | Date | Pay Later | "Choose when the balance is due." / "Choose a due date from today onwards." | 7 Dec 2026 |

### 11.4 Business logic and data

- The amount is allocated oldest-due first; allocations must equal the amount; never above an invoice's balance (BR-110, BR-111).
- Only issued, non-void invoices; payments update each invoice's paid amount and status in the same transaction.
- Ageing uses the due date; the 0–30 bucket includes not-yet-due.
- Outputs: payment and allocations, receipt `RCT-0048`, invoice statuses, CSV `outstanding-{branchCode}` (Invoice No., Customer, Mobile, Vehicle, Registration, Due Date, Days Overdue, Ageing, Invoice Total, Paid, Amount Due, Pay Later).

### 11.5 Statuses

Payment record: Received (stored); Refunded and Bounced exist in the data model without a workflow (Proposed). Invoice payment status as in 10.5.

### 11.6 Messages

| Case | Text |
| --- | --- |
| Mismatch | "The amounts against invoices (₹{x}) must add up to ₹{y}." |
| Over balance | "{number} has only ₹{x} due." |
| Other customer | "{number} belongs to another customer." |
| Not issued | "Issue the invoice before recording a payment." / "{number} is void." |
| Already paid | "{number} is already paid." |
| Empty | "No payments yet" / "Payments recorded against invoices appear here with their receipt numbers." |
| Nothing due | "Nothing outstanding" / "Every issued invoice at this branch is paid." |

**Notification (in-app):** "₹{amount} received from {customer}" with "{receipt} · {method} · {invoices}" to Payments viewers — **off by default** (Push off for Payment Received). Overdue invoices over 30 days appear in the bell's Alerts tab. Customer receipts by message: Planned.

### 11.7 Related modules and acceptance

Related: Invoices, Delivery, Customers, Dashboard.

- **AC-11.1** Given INV-0049 (₹1,200.00 due) and INV-0052 (₹3,800.00 due), when ₹4,500.00 is recorded, then INV-0049 is Paid and INV-0052 is Partial with ₹500.00 due. (FR-125)
- **AC-11.2** Given method Bank Transfer without reference, then "Enter the transaction reference (UTR)." (FR-125)
- **AC-11.3** Given a Service Advisor (Payments · C, no E), then Pay Later is not offered. (FR-126)

---

## 12. Staff Management

### 12.1 Overview and purpose

The garage's people, their roles, branches, logins and permissions (`/staff`, module `staff`). Rules in document 03. PRD M9 (PR-091 – PR-098), WF-04. **Available.**

### 12.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-133 | Staff Directory: header "{active} / {max} staff · {Plan} plan"; filters Role, Status, Login (Active, Pending, None) | Staff · V | Available |
| FR-134 | Add staff with role, branches and home branch; optionally give login access | Staff · C (+ S for login) | Available (PR-091) |
| FR-135 | Give Login Access or Reset Access: one-time set-password link valid 72 hours, copied and shared by the admin | Staff · S | Available (PR-092) |
| FR-136 | Edit, deactivate, reactivate and delete (soft) staff from the list or profile | Staff · E / D | Available (PR-095) |
| FR-137 | Roles & Permissions tab: create, duplicate, edit, reset and delete roles with six rights per module | Staff · S | Available (PR-093) |
| FR-138 | Per-person View/Edit/Delete overrides per module; Reset to Role | Staff · S | Available (PR-094) |
| FR-139 | Limit staff to branches with one home branch | Staff · E | Available (PR-096) |
| FR-140 | See and edit salary | Staff · S | Available |
| FR-141 | Export staff as CSV | Staff · X | Available |
| FR-142 | Attendance and leave | Staff · E | Planned (PR-097) |
| FR-143 | Phone OTP sign-in; email invites | — | Planned (PR-098), Proposed (BR-027) |

### 12.3 Fields

| Field | Label | Type | Req. | Validation and message | Example |
| --- | --- | --- | --- | --- | --- |
| name | Name | Text ≤ 120 | Yes | Required text | Mohit Kumar |
| phone | Mobile | Mobile | Yes | Mobile validator | 94140 55678 |
| email | Email | Email | With login | "Enter an email to give login access. It becomes their sign-in ID." | mohit@shreeautos.in |
| roleId | Role | Role | Yes | "Choose a role." | Technician |
| branchIds | Branches | Multi | Yes | "Choose at least one branch." | Main, Tonk Road |
| homeBranchId | Home Branch | Branch | Yes | "The home branch must be one of the selected branches." | Main |
| designation, department | Designation, Department | Text ≤ 80 | No | | Senior Technician, Mechanical |
| joiningDate | Joining Date | Date | No | | 1 Apr 2024 |
| employmentType | Employment Type | Choice | No | Full Time, Part Time, Contract, Intern | Full Time |
| shift | Shift | Text ≤ 60 | No | | 09:00–18:00 |
| reportingToId | Reports To | Staff | No | | Priya Meena |
| skills | Skills | Comma list ≤ 20 | No | | AC, Electrical |
| isDriver | Driver | Switch | — | | Off |
| emergencyName, Phone, Relation | Emergency Contact | Text / Mobile | No | | Sunita Kumar, spouse |
| salary | Monthly Salary (₹) | Rupees | No | "Enter the monthly salary in rupees, e.g. 25000." Needs Staff · S | 28,000 |
| status | Status | Choice | — | Active, Disabled | Active |
| Role name | Role Name | Text ≤ 60 | Yes | Description ≤ 200 | Senior Technician |
| Password (set-password page) | Password | Text 8–128 | Yes | "Use at least 8 characters." / "The passwords don't match." | |

### 12.4 Business logic and data

- Plan staff limit, last working Garage Admin, no self-deactivation, managing only within one's own rights, soft delete (BR-022 – BR-026; document 03 §11).
- Employee code allocated on save (`EMP-0002`).
- Outputs: staff record, role, branch assignments, invite link, CSV (Employee Code, Name, Designation, Department, Role, Mobile, Branches, Login, Driver, Status).

### 12.5 Statuses

Staff: Active, Disabled; deleted is hidden. Login: Can Sign In, Invite Pending, No Login. Role: System, Custom. Lifecycle diagram: document 04, WF-04.

### 12.6 Messages

| Case | Text |
| --- | --- |
| Plan limit | "Your {plan} plan allows {n} active staff. Upgrade the plan or deactivate someone first." |
| Self | "You can't deactivate yourself." / "You can't delete yourself." |
| Above own rights | "This person's role has rights you don't have, so you can't edit them." |
| Email taken | "This email already signs in as {name} in this garage." |
| System role | "System roles can't be deleted. Edit or reset them instead." |
| Admin rights | "Garage Admins always have every right, so their permissions can't be changed." |
| Invite | "Send this link to them on WhatsApp. It works once and expires in 72 hours." |
| Empty | "No staff yet"; "No roles yet" / "Create a role, then assign it to staff." |

Notifications: none in-app. The bell's Alerts tab shows "staff limit" when the plan limit is reached.

### 12.7 Related modules and acceptance

Related: Branches, Job Cards (engineer), QC (inspector), Subscription, document 03.

- **AC-12.1** Given a plan of 5 staff with 5 active, when a sixth is added as Active, then the plan message shows. (FR-134)
- **AC-12.2** Given the only Garage Admin with a login, when their role is changed to Manager, then it is refused. (FR-136)
- **AC-12.3** Given Give Login Access, then a link valid for 72 hours is shown once and Login shows Invite Pending until the password is set. (FR-135)

---

## 13. Suppliers

### 13.1 Overview and purpose

Vendors the garage buys parts from (`/inventory/suppliers`, a tab of Inventory beside Parts Catalogue, module `inventory`). PRD M11 (PR-108 – PR-110), WF-22. **Available.**

### 13.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-144 | List suppliers: filter Status; columns Supplier, Contact, Phone, GSTIN, Terms, Open POs; row actions Create PO, Edit, Delete (each with its right) | Inventory · V | Available |
| FR-145 | Add and edit suppliers; one default supplier | Inventory · C / E | Available (PR-108) |
| FR-146 | Supplier page with its purchase orders and credit limit | Inventory · V | Available (PR-109) |
| FR-147 | Mark inactive; delete from the list or the supplier page (refused with open purchase orders; a supplier with past POs or Part In entries leaves every list but stays on those records) | Inventory · E / D | Available |
| FR-148 | Mask bank account numbers for people without Inventory · S | Inventory · V | Available |
| FR-149 | Export suppliers as CSV | Inventory · X | Available |
| FR-150 | Supplier payables and ledger | Inventory · V | Proposed (PR-110, BR-120) |

### 13.3 Fields

| Field | Label | Type | Req. | Validation and message | Example |
| --- | --- | --- | --- | --- | --- |
| name | Supplier Name | Text ≤ 160 | Yes | Unique ignoring case: "A supplier with this name already exists. Search for it instead." | Rajasthan Auto Spares |
| type | Type | Choice | No | Auto Parts Distributor, Manufacturer, Wholesaler, Retailer, Service Provider | Auto Parts Distributor |
| gstin, pan | GSTIN, PAN | | No | Shared validators | 08AAACR4849R1ZV |
| contactPerson | Contact Person | Text ≤ 120 | No | | Vikas Jain |
| phone | Phone | Phone | Yes | Phone validator | 0141 2367890 |
| email | Email | Email | No | | orders@rajautospares.in |
| address | Address | Text ≤ 500 | No | | Mishra Rajaji ka Rasta, Jaipur |
| paymentTermsDays | Payment Terms | 0–365 days | No | Due on Receipt, Net 15, 30, 45: "Payment terms can't exceed 365 days." | Net 30 |
| creditLimit | Credit Limit (₹) | Rupees | No | Blank = no limit | 2,00,000 |
| bankAccountNumber | Account Number | 9–18 digits | No | "Enter a 9 to 18-digit account number." | |
| bankIfsc | IFSC | Text | No | "Enter an 11-character IFSC, e.g. HDFC0001234." | |
| isDefault | Default Supplier | Switch | — | Only one | On |
| isActive | Active | Switch | — | Inactive can't be chosen on new POs | On |

### 13.4 Business logic and data

Default supplier is preselected on new POs and used for POs raised from job card shortages (BR-133). Output CSV `suppliers-{garageCode}` (Supplier, Type, Contact, Phone, GSTIN, Payment Terms (Days), Open POs, Default, Status).

### 13.5 Statuses

Active, Inactive; archived hidden.

### 13.6 Messages

| Case | Text |
| --- | --- |
| Open POs | "This supplier has open purchase orders. Receive or cancel them first." |
| Empty | "No suppliers yet" / "Add the distributors you buy parts from." |
| No match | "No suppliers match" / "Try a name, contact person, phone or GSTIN." |

Notifications: none.

### 13.7 Related modules and acceptance

Related: Purchase Orders, Part In, Inventory.

- **AC-13.1** Given "Rajasthan Auto Spares" exists, when "rajasthan auto spares" is added, then it is refused. (FR-145)
- **AC-13.2** Given a Store Keeper without Inventory · S, then the account number shows "•••• 1234". (FR-148)

---

## 14. Inventory

### 14.1 Overview and purpose

Stock of each part at each branch, and every movement in and out (`/inventory`, module `inventory`). Tabs: Parts Catalogue (section 15), Suppliers. Part In is a tab of Purchase Orders (`/inventory/part-in`). PRD M10 (PR-102 – PR-105), WF-21, WF-24, WF-25. **Available.**

### 14.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-151 | Show on hand, reserved and available per part at the active branch, with rack and shelf | Inventory · V | Available |
| FR-152 | Part In (a tab of Purchase Orders): stats Received This Month, Value This Month, From Purchase Orders, Recorded Without PO; filters Period, Source; columns Date, Part, Qty, Unit Cost, Value, Source, By | Inventory · V | Available (PR-104) |
| FR-153 | Record Part In without a PO: up to 50 parts, optional supplier and bill number | Inventory · E | Available (PR-105) |
| FR-154 | Adjust stock (add or remove) with a reason and note | Inventory · E | Available (PR-102) |
| FR-155 | Part movement history on the part page | Inventory · V | Available |
| FR-156 | Reserve, release and issue stock from job cards; take and restore stock on counter sales | System | Available |
| FR-157 | Low-stock alert when available reaches the reorder level | System | Available (PR-103) |
| FR-158 | Reorder suggestion: up to max level, else twice the reorder level, minimum 1 | Inventory · C | Available |
| FR-159 | Inter-branch transfer | Inventory · E | Planned (PR-017) |
| FR-160 | Stock valuation report | Reports · V | Proposed (BR-130) |
| FR-161 | Separate rights for receive and adjust; approval for large adjustments | Inventory | Proposed [Confirm] (BR-151, BR-152) |

### 14.3 Fields

**Record Part In**

| Field | Label | Req. | Validation and message | Example |
| --- | --- | --- | --- | --- |
| supplierId | Supplier | No | "Choose a supplier from the list." | Rajasthan Auto Spares |
| billNo | Bill No. | No | ≤ 40 | RAS/2311/0412 |
| note | Note | No | ≤ 200 | Cash purchase |
| lines | Parts | 1–50 | "Add at least one part." / "Record up to 50 parts at a time." | |
| line.partId | Part | Yes | "Choose a part." | Engine oil 5W-30 |
| line.quantity | Quantity | Yes | Quantity validator | 20 |
| line.unitCost | Unit Cost (₹) | No | Rupees validator | 540.00 |

**Adjust Stock**

| Field | Req. | Validation and message | Example |
| --- | --- | --- | --- |
| Direction | Yes | Add, Remove | Remove |
| Quantity | Yes | "Quantity must be more than zero." | 2 |
| Reason | Yes | Add: Correction, Customer Return; Remove: Damaged, Correction: "Pick a reason that matches the adjustment." | Damaged |
| Note | No | ≤ 300 | Cracked in transit |

### 14.4 Business logic and data

- Stock changes only through the stock service with a ledger row; on hand ≥ 0, reserved ≤ on hand (BR-122 – BR-127).
- Removals can't go below reserved: "{r} is reserved for open job cards; only {n} can be removed."
- Low stock fires once on crossing to at or below the reorder level; critical when out of stock.
- Movement reasons: Opening, Purchase Receipt, Customer Return, Correction, Damaged, Used in Service, Returned from Service, Transfer In, Transfer Out, Counter Sale.
- Outputs: stock levels, ledger, Part In list.

### 14.5 Statuses

Stock: **In Stock**, **Low Stock** (available ≤ reorder level), **Out of Stock** (available 0).

### 14.6 Messages

| Case | Text |
| --- | --- |
| Not enough | "Only {n} in stock." |
| Zero | "Quantity can't be zero." |
| Saved | "Part added to stock." / "{n} parts added to stock." |
| Part In empty | "No parts received yet" / "Receiving a purchase order or recording a part in adds a row here." |
| No stock | "No stock recorded" / "Stock appears here after an opening entry, a receipt or an adjustment." |

**Notification (in-app):** "Low stock: {part}" (warning) or "Out of stock: {part}" (critical) to Inventory viewers of the branch.

### 14.7 Related modules and acceptance

Related: Spare Parts, Job Cards, Invoices (counter sale), Purchase Orders, Suppliers.

- **AC-14.1** Given 5 on hand and 4 reserved, when 2 are removed as Damaged, then "4 is reserved for open job cards; only 1 can be removed." (FR-154)
- **AC-14.2** Given reorder level 5 and available 6, when 2 are fitted, then one low-stock notification is sent; a further issue to 3 sends none. (FR-157)
- **AC-14.3** Given Record Part In of 20 litres at ₹540.00, then Part In lists it with Value ₹10,800.00 and source "Recorded Without PO". (FR-153)

---

## 15. Spare Parts

### 15.1 Overview and purpose

The garage's parts catalogue (`/inventory/parts`): what each part is, how it is priced and taxed, and which cars it fits. Categories and brands come from CarVolf's shared list or the garage's own. PRD M10 (PR-101, PR-106, PR-107). **Available.**

### 15.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-162 | List parts: search name, part number or brand; filters Category, Brand, Car (make/model), Stock; columns Part, Category, Brand, Part No., Price, Available, Status | Inventory · V | Available |
| FR-163 | Add a part with opening stock | Inventory · C | Available (PR-101) |
| FR-164 | Edit a part; set compatible models or universal | Inventory · E | Available |
| FR-165 | Delete parts, one or many: parts with history are archived and can be restored, parts that never moved are deleted for good; the confirm names which is which (refused while still to be issued on an open job card) | Inventory · D | Available |
| FR-166 | Reorder a low-stock part into a draft PO | Inventory · C | Available |
| FR-167 | Export parts as CSV | Inventory · X | Available |
| FR-168 | Import the catalogue from a file | Inventory · C | Planned (PR-106) |
| FR-169 | Part images | Inventory · E | Planned (PR-107) |

### 15.3 Fields

| Field | Label | Type | Req. | Validation and message | Example |
| --- | --- | --- | --- | --- | --- |
| name | Part Name | Text ≤ 160 | Yes | Required text | Brake pads — front |
| partNumber | Part No. | Text 1–60 | Yes | Letters, numbers, - _ / . : "Use letters, numbers, - _ / or . only."; unique: "Part number already exists. Search for it instead, or use another number." | BP-SWF-F |
| type | Type | Choice | Yes | Part, Consumable, Tool, Other | Part |
| categoryId | Category | List | No | Shared or garage category | Brakes |
| brandId / brandCustom | Brand | List or text ≤ 80 | No | "Enter the brand name." | Bosch |
| isUniversal / modelIds | Universal / Compatible Models | Switch / ≤ 100 models | One of them | "Pick the models this part fits, or mark it universal." | Maruti Swift, Dzire |
| unit | Unit | Choice | Yes | nos, litre, kg, set, pair | set |
| hsnCode | HSN | 4–8 digits | No | "HSN is 4 to 8 digits." | 8708 |
| taxRate | GST Rate | Rate | Yes | "Pick a GST rate." | 28 % |
| purchasePrice | Purchase Price | Rupees | No | | 1,250.00 |
| sellingPrice | Selling Price | Rupees | Yes | "Enter the selling price." / "Selling price can't be more than MRP." | 1,850.00 |
| mrp | MRP | Rupees | No | | 2,100.00 |
| reorderLevel | Reorder Level | Quantity | No | "Shown as low stock at or below this." | 4 |
| maxLevel | Max Level | Quantity | No | "Max level must be at least the reorder level." | 12 |
| rack, shelf | Rack, Shelf | Text ≤ 20 | No | | R2, S3 |
| openingStock | Opening Stock | Quantity | No | Writes an Opening movement | 8 |
| description | Description | Text ≤ 1000 | No | | |

### 15.4 Business logic and data

Part numbers are upper-cased and unique among live parts. Selling price defaults the price on estimates, job cards and invoices; purchase price defaults the cost on POs. Output CSV `parts-{garageCode}` (Part No., Name, Category, Brand, Fits, Unit, HSN, GST %, Purchase Price, Selling Price, On Hand, Reserved, Available, Reorder Level, Status).

### 15.5 Statuses

Stock status as in 14.5; parts are live or archived.

### 15.6 Messages

| Case | Text |
| --- | --- |
| Reserved | "Stock of this part is reserved for open job cards. Issue or release it first." |
| Empty | "No parts yet" / "Add your first part with its opening stock." |
| No match | "No parts match these filters" / "Try another name, part number or brand, or clear a filter." |

Notifications: low stock (section 14).

### 15.7 Related modules and acceptance

Related: Inventory, Estimates, Job Cards, Invoices, Purchase Orders, Parts Master (console).

- **AC-15.1** Given selling price ₹2,200.00 and MRP ₹2,100.00, then "Selling price can't be more than MRP." (FR-163)
- **AC-15.2** Given opening stock 8, then the part shows 8 available and a movement "Opening". (FR-163)

---

## 16. Purchase Orders

### 16.1 Overview and purpose

Orders to suppliers for a branch, received in full or in parts (`/inventory/purchase-orders`, its own sidebar item; suppliers are a tab of Inventory, module `inventory`). PRD M12 (PR-111 – PR-115), WF-23, WF-24. **Available.**

### 16.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-170 | List POs: stats Open POs, Awaiting Receipt (₹), Received This Month, Cancelled; filters Status, Supplier | Inventory · V | Available |
| FR-171 | Create a PO: supplier, branch, parts, quantities, costs; Save as Draft or Place Order | Inventory · C (+ E to place) | Available (PR-111) |
| FR-172 | Raise a draft PO from a job card's shortages or a low-stock part | Inventory · C | Available |
| FR-173 | Edit a draft; place it | Inventory · E | Available |
| FR-174 | Receive goods in full or in parts | Inventory · E | Available (PR-112, PR-113) |
| FR-175 | Cancel a draft or placed PO with nothing received | Inventory · D | Available |
| FR-176 | Print an A4 PO | Inventory · V | Available (PR-114) |
| FR-177 | Export POs as CSV | Inventory · X | Available |
| FR-178 | Approval above a set amount before placing | Inventory · S | Proposed [Confirm] (BR-139) |
| FR-179 | Attach the supplier's bill; send PO to supplier | Inventory · E | Planned (PR-115), Proposed (BR-140) |

### 16.3 Fields

| Field | Label | Type | Req. | Validation and message | Example |
| --- | --- | --- | --- | --- | --- |
| supplierId | Supplier | Supplier | Yes | "Choose a supplier."; active | Rajasthan Auto Spares |
| branchId | Deliver To | Branch | Yes | "Choose the branch to deliver to." | Main |
| expectedDate | Expected Date | Date | No | "Enter a valid date." | 26 Nov 2026 |
| paymentTermsDays | Payment Terms | 0–365 | No | From the supplier | 30 |
| notes | Notes | Text ≤ 1000 | No | Printed on the PO | Deliver before 11 am |
| lines | Parts | 1–200 | Yes | "Add at least one part." / "Keep a purchase order under 200 lines."; "This part is already on the order. Change that line's quantity instead." | |
| line.partId | Part | Part | Yes | "Choose a part." | Brake pads — front |
| line.quantity | Qty | Quantity | Yes | Quantity validator | 6 |
| line.unitCost | Unit Cost | Rupees | No | Blank = part's purchase price | 1,250.00 |
| line.taxRate | GST | Rate | Yes | | 28 % |
| Receive: quantity per line | Received | Quantity ≥ 0 | At least one | "Enter a quantity received for at least one part." / "Only {n} of {part} is still to be received." | 4 of 6 |

### 16.4 Business logic and data

- Rules BR-135 – BR-138, BR-141 – BR-143. Placing makes the PO Pending and read-only.
- Tax: IGST when supplier and branch GSTIN states differ; CGST+SGST otherwise or when either is unknown.
- Receiving adds stock at the PO's branch at the receipt cost, then reserves pending lines on waiting job cards oldest first.
- Outputs: PO `PO-0004`, receipts in Part In, stock movements, A4 print, CSV (PO No., Date, Supplier, Items, Total, Status, Expected).

### 16.5 Statuses

**Draft → Pending → Partially Received → Received**; **Cancelled** from Draft or Pending with nothing received. Diagram: document 04, WF-23.

### 16.6 Messages

| Case | Text |
| --- | --- |
| No supplier | "No default supplier is set. Choose a supplier." |
| Inactive | "{name} is inactive. Choose another supplier." |
| Placed | "{number} has been placed and can't be edited." |
| Not receivable | "{number} is {status}; only placed orders can be received." |
| Cancel blocked | "Goods have been received against {number}, so it can't be cancelled." |
| No place right | "You don't have permission to place orders. Save it as a draft." |
| Empty | "No purchase orders yet" / "Create one, or use Reorder on a low-stock part." |

Notifications: none of its own; receiving can clear low stock.

### 16.7 Related modules and acceptance

Related: Suppliers, Inventory, Spare Parts, Job Cards.

- **AC-16.1** Given PO-0004 for 6 brake pads, when 4 are received, then status is Partially Received, stock +4, and JC-0062 waiting for 3 gets them reserved. (FR-174)
- **AC-16.2** Given 2 more received, then Received; a further 1 is refused. (FR-174)
- **AC-16.3** Given PO-0004 Partially Received, when Cancel is chosen, then it is refused. (FR-175)

---

## 17. Expenses

### 17.1 Overview and purpose

**Not available.** The product has no expense records. PRD M13 marks the module Proposed (PR-131 – PR-134); document 04, WF-20 sketches the workflow; document 08 designs the tables (DB-101 `expense_category`, DB-102 `expense`, section 19.1). Everything in this section is **Proposed** and needs decisions W-1 and W-2 (document 04) and D-5 (document 08).

### 17.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-180 | Record an expense with date, category, amount, GST, payment method, branch and note | Expenses · C | Proposed (PR-131) |
| FR-181 | Maintain expense categories per garage (seed: Rent, Salaries, Electricity, Water, Internet & Phone, Consumables, Repairs & Maintenance, Marketing, Other) | Expenses · S | Proposed (PR-132) |
| FR-182 | List and export expenses by period, branch and category | Expenses · V / X | Proposed (PR-133) |
| FR-183 | Attach a bill photo | Expenses · E | Proposed (PR-134; needs file storage) |
| FR-184 | Approval above a threshold | Expenses · S | Proposed [Confirm] (BR-121) |
| FR-185 | Feed the dashboard profit card | — | Proposed (FR-022) |

### 17.3 Fields (proposed)

| Field | Label | Column (DB-102) | Type | Req. | Validation | Example |
| --- | --- | --- | --- | --- | --- | --- |
| spentOn | Date | `spent_on date` | Date | Yes | Not in the future | 5 Nov 2026 |
| branchId | Branch | `branch_id` (same-garage FK) | Branch | Yes | Branch the person can see | Main |
| categoryId | Category | `category_id` → DB-101 | List | Yes | Active category of this garage | Electricity |
| amount | Amount (₹) | `amount bigint` paise, incl. GST | Rupees | Yes | More than 0 | 18,640.00 |
| gstAmount | GST (₹) | `gst_amount bigint` | Rupees | No | 0 ≤ GST ≤ amount | 2,843.39 |
| method | Paid By | `method payment_method` | Payment method | Yes | As Payments | Bank Transfer |
| reference | Reference | `reference text` | Text ≤ 60 | Cheque, bank transfer, net banking | As Payments | UTR 432198765012 |
| paidTo | Paid To | `paid_to text` | Text ≤ 120 | No | | JVVNL |
| note | Note | `note text` | Text ≤ 300 | No | | October bill |

Category (DB-101): name, unique per garage ignoring case; active flag.

### 17.4 Business logic and data (proposed)

Expense numbers from a new `document_sequence` series (`EXP-0001`), allocated in the transaction; branch-scoped; soft-deleted (`deleted_at`) rather than removed; activity-logged; included in a profit report (revenue − parts cost − expenses). Bill photos use `attachment` with `owner_type = 'expense'` once private storage exists (document 07, IMP-07).

### 17.5 Statuses (proposed)

Stored as `expense_status`: without approval an expense is saved directly as **Paid** (the default); with approval on: Draft → Submitted → Approved / Rejected → Paid (document 04, WF-20; document 08, DB-102).

### 17.6 Messages (proposed)

Empty: "No expenses yet" / "Record rent, salaries and bills to see profit by month." Notification: "Expense {n} waiting for approval" to approvers when approval is on.

### 17.7 Related modules and acceptance (proposed)

Related: Dashboard, Reports, Branches, Suppliers.

- **AC-17.1** Given an expense of ₹18,640.00 for Electricity at Main on 5 Nov, then the November expense total for Main includes it and the CSV lists it. (FR-180, FR-182)

---

## 18. Reports

### 18.1 Overview and purpose

Today reporting is the Dashboard (section 1), stat cards on each list, RWR report, Outstandings ageing, and CSV exports of each list. The Reports module (module `reports`) is **Planned** for Release 2. PRD M14 (PR-141 – PR-145), WF-28. **Partial.**

### 18.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-186 | CSV exports: Dashboard, Customers, Vehicles, Job Cards, Estimates, QC History, Deliveries, RWR, Completed Jobs, Invoices, Outstandings, Parts, Suppliers, Purchase Orders, Staff | Module · X | Available (PR-141) |
| FR-187 | Stat cards on list pages for the current period | Module · V | Available (PR-142) |
| FR-188 | Printable RWR report for a period | RWR · V | Available |
| FR-189 | Standard reports: sales, collections, GST summary, stock valuation, job turnaround | Reports · V / X | Planned (PR-143) |
| FR-190 | GSTR-1 ready export | Reports · X | Available |
| FR-191 | Document library of issued documents | Documents · V | Planned (PR-144) |
| FR-192 | Activity log viewer | Activity Logs · V | Planned (PR-145) |
| FR-193 | Scheduled email of reports | Reports · S | Proposed |
| FR-194 | Exports of received payments, Part In and Check-In | Module · X | Proposed (not built) |

### 18.3 Fields (planned report filters)

Period (as the Dashboard), Branch (one or all permitted), and per report: payment method, category, engineer, GST rate. Output CSV and A4 PDF.

### 18.4 Business logic and data

Reports read the same records as the lists; money totals use issued invoices and received payments; every report respects the person's branches; financial reports also need Invoices · V (document 03, PERM-127).

### 18.5 Statuses

None.

### 18.6 Messages

Planned empty state per report: "No {report} data for {period}". Export limit: 20 per 10 minutes per person.

### 18.7 Related modules and acceptance

Related: every module.

- **AC-18.1** Given an Invoices list filtered to Overdue, when Export CSV is chosen, then the file contains only overdue invoices of the active branch. (FR-186)
- **AC-18.2** Given 21 exports in 10 minutes, then the 21st is refused with a retry time. (FR-186)

---

## 19. Notifications

### 19.1 Overview and purpose

In-app notifications in the header bell for staff, and business alerts computed live. Messages to customers (WhatsApp, SMS, email) are **Planned**. PRD M15 (PR-146 – PR-151). **Partial.**

### 19.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-195 | Bell with unread count (capped "99+"), refreshed every 60 seconds while the tab is visible | Signed in | Available (PR-148) |
| FR-196 | Activity tab: last 30 stored notifications; opening one marks it read; Mark All Read | Signed in | Available |
| FR-197 | Alerts tab (live, not stored, active branch): low stock, invoices overdue over 30 days (critical over 90), job cards awaiting parts, branch limit, staff limit | Signed in | Available (PR-006) |
| FR-198 | Send each notification only to active staff with a login who can view the module and the branch, never to the person who acted | System | Available (PR-146) |
| FR-199 | Switch each event's channels per garage (Settings → Alerts); in-app delivery follows the Push switch | Settings · S | Available (PR-147) |
| FR-200 | Email, WhatsApp and SMS delivery for the same events; quiet hours | Settings · S | **Planned** (PR-151): settings are saved but nothing is sent. Design: outbox written in the business transaction and drained by a scheduled worker (document 07, IMP-03, IMP-04; document 08, DB-104, DB-105) |
| FR-201 | Payment Due and Daily Summary events | System | **Planned**: in settings, never sent |
| FR-202 | Notifications page with full history | Signed in | Planned (PR-149) |
| FR-203 | Customer messages: check-in, estimate link, vehicle ready, invoice, receipt, service and document reminders | — | Planned (PR-027, PR-066, PR-151). Needs per-channel consent first (DB-111) and reminder scheduling (DB-103) |

### 19.3 Fields

Per event (Settings → Alerts): Email, WhatsApp, SMS, Push switches. Quiet hours: On/off, From, To (default off, 22:00–07:00).

### 19.4 Business logic and data

| Event | Trigger | Recipients view | Title | Push default |
| --- | --- | --- | --- | --- |
| Vehicle Checked In | Check-in saved | Check-In | "{reg} checked in" | On |
| Return Without Repair | RWR marked | RWR | "{job} returned without repair" | Always on |
| Estimate Sent | Estimate sent | Estimates | "Estimate {n} sent for approval" | On |
| Sent to QC | Work Complete (QC on) | QC | "{wo} ready for QC" | On |
| Vehicle Ready | QC pass, or complete without QC | Delivery | "{job} ready for delivery" | On |
| Invoice Raised | Invoice issued | Invoices | "Invoice {n} issued" | **Off** |
| Payment Received | Payment recorded | Payments | "₹{x} received from {customer}" | **Off** |
| Low Stock | Available crosses the reorder level | Inventory | "Low stock: {part}" / "Out of stock: {part}" | On |
| Payment Due, Daily Summary | — | — | Not emitted | Off |

Garage Admins and staff without branch assignments receive notifications for every branch.

### 19.5 Statuses

Unread, Read. Alert severity: Info, Warning, Critical.

### 19.6 Messages

| Case | Text |
| --- | --- |
| Activity empty | "No notifications yet" / "Check-ins, QC, invoices, payments and stock alerts for your screens appear here." |
| Alerts empty | "Nothing needs attention at this branch" / "Low stock, overdue invoices, parts waits and plan limits show here." |
| Load failed | "Couldn't load notifications. Check your connection." |

### 19.7 Related modules and acceptance

Related: every operational module; Settings → Alerts.

- **AC-19.1** Given a Technician (no Check-In · V), when a vehicle is checked in, then they receive nothing; a Receptionist at the same branch receives "RJ-14-CB-7781 checked in". (FR-198)
- **AC-19.2** Given Push off for Invoice Raised (default), when INV-0052 is issued, then no notification is stored. (FR-199)
- **AC-19.3** Given the person who checked the vehicle in, then they don't receive their own notification. (FR-198)

**Recommendation:** the Alerts settings screen offers Email, WhatsApp, SMS and quiet hours that do nothing yet. Label them "Coming soon" or hide them until PR-151 ships (document 06, UXR-18). **[Confirm]**

---

## 20. Settings

### 20.1 Overview and purpose

Garage-wide configuration (`/settings`, module `settings`). Tabs: Company, Tax, Documents, Alerts; Workflow and Numbering are shown only in CarVolf support mode. PRD M16 (PR-161 – PR-165). **Available.**

### 20.2 Features and user actions

| ID | Requirement | Right | Status |
| --- | --- | --- | --- |
| FR-204 | Company: legal name, PAN, phone, email, website; GSTIN through CarVolf approval | Settings · E | Available (PR-161) |
| FR-205 | Workflow: switch Check-In, Inspections and QC on or off (only those in the plan). Set by CarVolf in support mode; garage admins don't see the tab | CarVolf support mode | Available (PR-162) |
| FR-206 | Tax: GST categories with HSN/SAC, rate and a default | Settings · S | Available (PR-163) |
| FR-207 | Documents: estimate validity, invoice and estimate terms, footer line, gate pass OTP minutes | Settings · S | Available (PR-164) |
| FR-208 | Alerts: channels per event and quiet hours (section 19) | Settings · S | Partial |
| FR-209 | Numbering: prefix and next number per series | Super Admin in support mode | Available (PR-165) |
| FR-210 | Garage's own part categories and brands beside CarVolf's shared lists | Settings · S | Partial: stored per garage and used by parts; Settings has no Parts Master tab yet |
| FR-211 | Garage-defined inspection and QC checklists | Settings · S | Planned (PR-054) |

### 20.3 Fields

| Setting | Field | Req. | Validation and message | Default | Example |
| --- | --- | --- | --- | --- | --- |
| Company | Legal Name | No | ≤ 160 | — | Shree Auto Care Pvt Ltd |
| Company | PAN, Phone, Email, Website | No | Shared validators | — | |
| Company | GSTIN | No | GSTIN validator; approval | — | 08AABCS1234F1Z2 |
| Workflow | Check-In, Inspections, QC | — | "{Step} isn't in your plan." ("… aren't in your plan." for two) | All off | QC on |
| Tax | Category | Yes | "Enter a category, e.g. Spare Parts." | — | Spare Parts |
| Tax | HSN/SAC | No | "HSN/SAC is 4 to 8 digits." | — | 8708 |
| Tax | Rate | Yes | GST validator | — | 28 % |
| Tax | Default | — | One default | — | |
| Documents | Estimate Validity (days) | Yes | 1–90: "At least 1 day." / "At most 90 days." | 15 | 15 |
| Documents | Invoice Terms, Estimate Terms | No | ≤ 2000 | Empty | Goods once sold will not be taken back. |
| Documents | Footer Line | No | ≤ 160 | Empty | Thank you for choosing Shree Auto Care |
| Documents | Gate Pass OTP (minutes) | Yes | 5–240 | 30 | 30 |
| Numbering | Prefix per series | Yes | "Use 1–6 capital letters or digits, e.g. INV."; unique across series | INS, EST, JC, INV, PM, RCT, GP, PO, CU, EMP | INV |
| Numbering | Next number | Yes | 1–99,999,999; above every number used: "{head}{n} is already used. Start at {n+1} or higher, or use a new prefix." | — | 101 |

### 20.4 Business logic and data

- Workflow switches take effect on the next action: Work Complete reads QC from settings on the server; a job card waiting for QC after QC is switched off can be completed without it (BR-093).
- Numbering changes apply to the next document; the Job ID series is not editable.
- Settings are stored per garage; every change is activity-logged.

### 20.5 Statuses

None.

### 20.6 Messages

| Case | Text |
| --- | --- |
| Numbering | "Only a CarVolf Super Admin can change numbering." / "{PFX} is already the prefix for another series." |
| Tax empty | "No tax rates yet" / "Add categories such as Labour and Spare Parts so estimates pick the right GST." |

Notifications: none.

### 20.7 Related modules and acceptance

Related: every module (workflow, tax, documents, numbering), Subscription (plan-gated switches), Garage Profile.

- **AC-20.1** Given a plan without QC, when QC is switched on, then the save is refused with "{Step} isn't in your plan." naming QC. (FR-205)
- **AC-20.2** Given INV-0100 already used, when the next invoice number is set to 90, then it is refused. (FR-209)
- **AC-20.3** Given validity 7 days, when EST-0012 is sent on 1 Dec, then Valid Until is 8 Dec. (FR-207)

---

## 21. Summary of proposed and planned functionality

| Area | Proposed (needs a decision) | Planned (PRD roadmap) |
| --- | --- | --- |
| Dashboard | Profit card (FR-022) | Branch comparison (FR-021) |
| Garage | Self sign-up (FR-030); bell notice on approval decisions | — |
| Branches | — | Stock transfer (FR-037), consolidated figures (FR-038) |
| Customers | Consent (FR-047), merge (FR-048); fix outdated empty-state text | Reminders, campaigns, leads |
| Vehicles | — | Documents and photos (FR-058) |
| Service orders | — | Vehicle-limit block (FR-075), appointments (FR-076), check-in photos (FR-077) |
| Inspections | — | Custom checklists (FR-085), row photos (FR-086) |
| Job cards | Bay double-booking check (FR-101) | Bay board (FR-100) |
| Estimates | Discount approval (FR-111) | WhatsApp approval link (FR-110) |
| Invoices | Tax summary by rate (FR-122), FY numbering (FR-123) | Credit notes (FR-120), GSTR-1 (FR-121) |
| Payments | Payments CSV (FR-130), advances and refunds (FR-131), online link (FR-132) | Reminders (FR-129) |
| Staff | Email invites | Attendance (FR-142), OTP sign-in (FR-143) |
| Suppliers | Payables (FR-150) | — |
| Inventory | Valuation (FR-160), split rights and approval (FR-161) | Transfers (FR-159) |
| Spare parts | — | Import (FR-168), images (FR-169) |
| Purchase orders | Approval (FR-178), send to supplier (FR-179) | Bill attachment (FR-179) |
| Expenses | Whole module (FR-180 – FR-185); tables DB-101, DB-102 | — |
| Reports | Scheduled email (FR-193), more exports (FR-194) | Reports module (FR-189 – FR-192) |
| Notifications | Label unused channels "Coming soon" (UXR-18); outbox and worker (IMP-03, IMP-04, DB-104, DB-105) | Channels (FR-200), events (FR-201), history (FR-202), customer messages (FR-203) |
| Settings | — | Custom checklists (FR-211) |

## 22. Open items requiring confirmation

| # | Item | Section |
| --- | --- | --- |
| F-1 | Scope and release of Expenses, and its approval threshold (same as document 08, D-5) | 17 |
| F-2 | Approval thresholds for discounts and purchase orders | 9, 16 |
| F-3 | Bay double-booking: block or warn (document 04, W-4) | 8 |
| F-4 | Whether to hide or label the Email, WhatsApp, SMS and quiet-hours settings until messaging ships (document 06, UXR-18) | 19, 20 |
| F-5 | Whether Invoice Raised and Payment Received should notify in-app by default | 19 |
| F-6 | Invoice numbering by financial year (document 08, D-4) | 10, 20 |
| F-7 | Whether new garages should start with Check-In and QC on (today all workflow steps start off) | 6, 20 |
