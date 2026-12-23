# Stage 3: Body Shop plan

- **Status:** approved, 23 Dec 2026. Step 3.0 is built (branch `Sufiyan/body-shop`): nothing creates an insurer invoice yet, and CarVolf-API doesn't have it. Step 3.1 is built: the insurers list, the claim rules and the Insurance Claims screens. Step 3.2a, the insurer's decision, is built; 3.2b, split invoices, waits for the accountant (section 7). An accountant's answers (section 12) are still needed.
- **Part of:** [product-lines-plan.md](product-lines-plan.md), section 7. Checked against `Sufiyan/stock-counts` at `a272b993`.
- **Covers:** the "Body Shop plan" in the product lines handoff: billing two payers, insurers, claims, insurer approval, split invoices, insurer dues and settlements, damage photos, bay board.

## 1. Outcome

A body shop takes an accident job from claim to delivery in one place. The insurer and the customer each get a correct invoice, the car leaves only when the customer's part is dealt with, and the business can see what each insurer owes and for how long.

A job the customer pays for alone works exactly like a Garage job today.

## 2. What the code changes about the handoff

| # | Fact in the code | Effect on this plan |
| --- | --- | --- |
| 1 | One open invoice per job, enforced in `createDraftInvoiceFromWorkOrder` and `reissueInvoice` by a lock and a check, not by the database | It becomes one per job **and payer**, with a unique index this time |
| 2 | `billClearedSql` clears the car when **any** issued invoice is paid. `jobInvoiceForUpdate` and three screens pick **one** invoice for the job | The insurer paying would release a car whose owner still owes the excess. This is fixed before an insurer invoice can exist |
| 3 | Every invoice and payment has a required customer. `recordPayment` checks only that the invoice's customer matches | An insurer invoice kept on the same customer would show in that customer's dues and could be settled with their money. Payer has to be checked everywhere dues are read or paid |
| 4 | Issuing an invoice emails it to the customer (`emailInvoice`) | An insurer invoice must not go to the car owner |
| 5 | An invoice stores the buyer's name, GSTIN and place of supply as it was at issue, and the GST report reads those | The GST report works for insurer invoices as long as the insurer's details are the ones stored |
| 6 | Finishing a job card creates the invoice from the **job card's** lines, not the estimate's | What the insurer approved per line has to be carried onto the job card, and survive changes to it |
| 7 | Approving an estimate opens the job card and moves the visit into service in one step. Create Job Card skips estimates altogether | A claim needs its own gate: no repair on the insurer's account before the insurer decides |
| 8 | Check-In, Inspections and QC are workflow steps that are off by default | A claim starts from its own screen and holds the survey itself. It never depends on those steps |
| 9 | Uploaded images go to public storage under addresses nobody can guess. Files that must stay private are kept in the database (`change_request_file`) | Car photos can follow today's inspection photos. Policy papers, RC and ID copies can't |
| 10 | A credit note doesn't exist, and an invoice with money on it can't be voided | An insurer paying less than its invoice has no clean way to be recorded. See section 8 |
| 11 | CarVolf-API has its own copy of the billing and delivery rules, and phones show dues, take payments and list deliveries | No insurer invoice may exist until the API has 3.0 (section 11) |
| 12 | A Bodyshop Technician already exists in businesses with no Body Shop | "Sees only body jobs" may apply only where the business has the line, or those people lose their job cards |

## 3. Order of work

| Step | Delivers | Size | Users see |
| --- | --- | --- | --- |
| 3.0 | Billing with two payers | Large | Nothing. Garage bills, dues and deliveries stay the same |
| 3.1 | Insurers list, and claims | Large | Hidden until release |
| 3.2 | Insurer approval per line, and split invoices | Large | Hidden |
| 3.3 | Insurer dues and settlements | Medium | Hidden. **Body Shop can be released after this** |
| 3.4 | Damage photos and claim papers | Medium | Photos per panel, private papers |
| 3.5 | Bay board, claim ageing, reports, technicians' lists | Medium | The rest |

This differs from the handoff, which puts settlements after photos. Once insurer invoices exist, a business needs to record the money, or its dues only ever grow. Photos matter to insurers, but a body shop can send them as it does today for a few weeks.

**Batches aren't needed for any of this.** The handoff waits for them because of paint. Paint can be tracked by batch as soon as `BATCHES_ENABLED` opens, whichever comes first.

## 4. Rules for every step

- **`body_shop.released` stays `false`** in `products.ts` until section 11 is done. Hidden screens still ship and are tested with the line switched on in tests.
- **Garage billing tests pass unchanged.** If one has to change, the change is wrong.
- **The two invoices add up when they are made.** Insurer's lines + customer's lines = the job card's lines, to the paisa, before each invoice is rounded to the rupee.
- **Lock order stays** job → claim → invoice → gate pass. Parts and stock as in the inventory plan.
- **Every new table:** `garage_id`, tenant-isolation tests, a `BACKUP_TABLES` entry, removal when a business is erased, single-column foreign keys. The insurers list is CarVolf's, so it has no `garage_id`.
- **Claims follow the new-module checklist** in the product lines plan (section 6). Claim numbers use `CLM`, settlements `IS`.
- **Amounts need rights.** What an insurer owes or approved is shown only with Claims or Payments rights, and left out of exports and notifications for everyone else.

## 5. Step 3.0: Billing with two payers

**Data**

```
insurer              id, name, kind (insurer | tpa), is_active          CarVolf's list
insurer_office       insurer_id, state_id, gstin, address               one per state
invoice              + payer (customer | insurer, default customer), insurer_id, insurer_office_id
payment              customer_id becomes optional, + insurer_id; exactly one of the two is set
payment_allocation   + tds (default 0)
```

The tables for insurers come here because invoices point at them; their screens come in 3.1.

- `invoice.customer_id` stays filled in for an insurer invoice: it says whose car it is. `payer` says who owes the money.
- A unique index allows one open invoice (draft or issued) per job and payer. The migration first counts jobs that already have two, and stops with their numbers if it finds any.
- `payment_allocation.amount` is what the invoice is settled by. `tds` is the part of it the insurer held back as tax. So `payment.amount` = the allocations − their TDS, and an invoice's balance is worked out as it is today.

**The release rule.** A car may leave when:

1. every issued invoice the customer owes is paid or on Pay Later, **and**
2. the insurer's invoice, if the job has one, is issued, **and**
3. no draft invoice is left for either payer, **and**
4. at least one invoice is issued.

The insurer's payment never holds a car and never releases one. The rule lives in one place, used by the Delivery and Awaiting Payment lists, the checklist, the gate pass and the gate itself.

Today a job has one open invoice at a time, so for a Garage job this gives the same answer as now.

**Every reader of invoice money gets a decision:**

| Where | Insurer invoices |
| --- | --- |
| Outstandings, customer dues, overdue alert, Record Payment, Pay Later | Left out |
| A customer's total spend | Left out |
| Revenue, GST report, invoice list and search | Counted, with a payer filter on the list |
| Pending payments on Overview | Customer's only; insurers get their own figure in 3.3 |
| Payments received, by method | Counted once settlements exist; receipts show the insurer |
| Job card, Completed Jobs, a visit's invoices | Both shown, each with its payer |
| Emails to the car owner, public QR page | Left out |

About a dozen queries in `packages/core` add up `invoice.total - invoice.amountPaid` themselves today. They move to one helper that must be told the payer (`owedBy(payer)`), and a guardrail test refuses that sum in any other query. Showing one invoice's own balance on its page is fine and stays as it is.

**Done when:** all Garage billing, payment and delivery tests pass unchanged; a job with two invoices is held and released correctly in every order of issuing, paying and voiding; and a customer's payment can't touch an insurer's invoice.

## 6. Step 3.1: Insurers and claims

**Insurers** is a new list in VolfConsole with its own admin area (`insurers`), like Parts Master: name, insurer or TPA, and one GST registration and address per state. Indian insurers register for GST state by state, so one GSTIN per insurer isn't enough. A business can't add its own; it asks CarVolf.

**A claim** belongs to one job.

```
claim   id, garage_id, job_id (unique), number (CLM-0001), insurer_id, tpa_id,
        policy_no, insurer_claim_no, kind (cashless | reimbursement), accident_on,
        surveyor_name, surveyor_phone, survey_on, survey_notes,
        excess, status, decided_at, decided_by
```

- **New Claim** is its own screen: vehicle, customer and complaint as in Create Job Card, plus the insurance details, filled in from the vehicle. It opens a Body Shop visit at the estimate stage, with no job card. A claim can also be added to a body job that has no invoice yet.
- **Status:** Intimated → Survey Pending → Estimate Sent → Approved, Partly Approved or Rejected. Re-inspection can follow approval while repairs run. **Settled is worked out** from the insurer's invoice, never set by hand, so the two can't disagree.
- Each change is written to the visit's timeline.
- **Reimbursement:** the customer pays for everything and claims it back. The claim is a record and there is one invoice, the customer's.
- **Mechanical work on the same car** is a second, linked Garage job, as decided in stage 1.

**Rights:** new module `claims`, owned by Body Shop. Garage Admins get it by migration. A new role, Insurance Coordinator, has claims V/C/E, estimates V/E and invoices V. General Managers don't get it automatically.

**Built:** Insurers in both consoles (Master DB → Insurers), and `features/claims/service.ts`: start, add, update, move, remove.

- A registration's state is read from its GSTIN, so nobody picks it. One that has been billed can't be removed, and an insurer in use can only be made inactive.
- Until the insurer decides, a claim moves between Intimated, Survey Pending and Estimate Sent in either direction. Estimate Sent needs an estimate. The decision comes with its amounts in 3.2.
- A claim can be taken off a job with a reason until the insurer decides or the job is billed. Once it is billed, the insurer, claim type and excess are fixed.
- An insurer made inactive stays on claims that have it and isn't offered to new ones.

**Built, second half:** the `claims` module, the Insurance Claims list with its download, New Claim, adding a claim to a body job, and the claim's own page.

- Migration `0067` adds the module to plans with both Estimates and Inventory, and the rights to Garage Admins. Garage Features settings aren't copied, so a business with Inventory forced on outside its plan needs Insurance Claims forced on too.
- **The Insurance Coordinator role comes with the line, not with a migration.** A business gets it when CarVolf switches Body Shop on, so nobody else sees it. There is nothing to add at release.
- A module that only an unreleased line brings is left out of the role editor, plan cards, Plan Access and Garage Features (`moduleReleased`).
- New Claim fills in the policy number, and the insurer when the name typed on the vehicle points at exactly one.
- The survey is saved apart from the policy details, so two people can't undo each other's changes.

**To settle with the pilot:** with the planned rights a coordinator can't make an estimate (Estimates C), register a car (Vehicles C) or choose a customer other than the owner (Vehicles V). Someone else makes the estimate before the claim can be marked Estimate Sent.

**Since step 3.2a** a cashless claim holds the repair until the insurer decides. Until 3.2b, finishing the job still makes one invoice, to the customer, for the whole amount.

**Done when:** a claim goes from New Claim to Estimate Sent with Check-In, Inspections and QC all off, and another business's claim can't be opened.

## 7. Step 3.2: Insurer approval and split invoices

**On the estimate**, each line of a claim job gets a panel (Front Bumper, Left Front Door…), an action (repair, replace, paint) and, once the insurer decides, the **approved amount** before GST. The insurer gets a printed copy; the customer sees what is left for them.

**Two approvals, in order:**

1. The insurer's decision is recorded on the claim, line by line. A line can be approved in full, in part (depreciation) or not at all.
2. The customer agrees to their share. This is today's Approve step: it opens the job card and starts the work.

Step 2 is refused on a cashless claim until step 1 is done. The check sits where job cards are created, because an inspection or Create Job Card can open one without an estimate. If the claim is rejected, the customer can pay for everything, or the car goes back through RWR.

**Work found later** goes on a revised estimate, as today. The insurer's earlier approvals stay on lines that didn't change; a changed or new line is the customer's until the insurer approves it. A part added straight to the job card is the customer's.

**Finishing the job** creates two drafts instead of one:

- **Insurer:** the approved amounts, less the excess, to the insurer's registration for the right state.
- **Customer:** everything else, with lines named "Depreciation" and "Compulsory Excess" so the bill explains itself.

A pure function, `splitBill(lines, excess)`, does this and nothing else does. It is tested with thousands of random job cards for the rule in section 4. If nothing is left for one payer, that invoice isn't created.

- **Drafts can be edited today**, which would undo the split. The insurer's draft is locked to what was approved: to change it, change the claim. The customer's draft can still be edited, for a discount.
- **A voided insurer invoice holds the car.** From this step the release rule also asks: does the claim have approved amounts, and if so is the insurer's invoice issued? Otherwise voiding it would look like a job with no insurer.
- Reopening a job card stays blocked while either invoice is issued. Voiding and reissuing one leaves the other alone.

**Done when:** a cashless job runs from claim to delivery with both invoices right, including part approval, excess, a revised estimate, and an insurer in another state.

### Design for 3.2, checked against the code at `95f17364`

**Status:** 3.2a is built, 23 Dec 2026. 3.2b isn't.

It is built in two parts. **3.2a** records the insurer's decision and holds repairs until there is one; nothing in it depends on the accountant. **3.2b** splits the bill, and waits for the GST answer (section 12).

| What the code does | Problem for claims | Design |
| --- | --- | --- |
| Saving an estimate deletes its lines and writes new ones (`writeLines`), and a revision copies nothing | An approval that points at a line is lost on every save | Each line gets a lasting `line_ref`, kept through saves and revisions and copied to the job card |
| `syncWorkOrderLines` matches lines by part, service or description | "Paint" on the door and "Paint" on the bumper count as one line: a revision updates one of them twice and leaves the other as it was | Match by `line_ref` first, and as today when a line has none. The estimate form refuses two lines of the same work, so Garage jobs met this only when a second one was added by hand to the job card. Fixed since: the revision goes to the estimate's own line, the first, and hand-added lines keep their price |
| Estimate rules lock the estimate, then the job. Claim rules lock the job, then the claim | Recording a decision while a customer approves could deadlock | Estimate → job → claim, in both |
| Four paths open a job card: approving an estimate, completing an inspection, Create Job Card, and bringing an existing card in line with a revision | A check on the estimate alone can be walked around | The check sits in `createWorkOrder`, which the first three share. A revision needs none: its new lines are the customer's until approved |
| A claim can be added to a job whose card is already open | Work has started, so that check never runs | Allowed, but a cashless job can't be finished until the insurer decides |

**Data (3.2a)**

```
estimate_line     + line_ref, panel, body_action (repair | replace | paint)
work_order_line   + line_ref, panel, body_action
claim_line        garage_id, claim_id, line_ref (one row per claim and line_ref),
                  approved (paise before GST), note,
                  and the line as decided: description, panel, body_action, quantity, unit_price, taxable_amount
insurance_claim   + decided_at, decided_by
```

`claim_line` doesn't point at an estimate line, so a rewrite can't remove it. All new columns are optional, so Garage estimates and older code carry on as they are.

**Rules**

- A decision covers every line of the current estimate, which must be sent. Each line is approved from 0 up to its amount before GST.
- The status follows from the amounts: all in full is Approved, all zero is Rejected, anything else is Partly Approved. Nobody picks it.
- An approval counts while the line's quantity, price and discounted amount are what the insurer saw. If one changes, the line is the customer's until it is decided again, and the claim says which lines.
- A decision can be corrected until the job is billed. Each one goes on the timeline and in the activity log.
- **Cashless and undecided:** no job card, and no finishing one that is already open. The customer can choose to pay instead, by making the claim a reimbursement or removing it.
- **Rejected or reimbursement:** the customer pays for everything, and work can start once they agree.
- Recording a decision needs Insurance Claims E. Approved amounts show only to people with Insurance Claims V.

**Settled while building 3.2a**

- `line_ref` is worked out on the server when an estimate is saved, by the same work on the same panel and then the same work anywhere, so no client can point a line at another line's approval. Correcting a panel keeps the line and needs the insurer's approval again.
- The estimate form allows the same work or part twice when the panels differ.
- An inspection can be completed while the insurer decides: it opens no job card and moves the visit to its estimate.
- Re-Inspection can follow an approval; recording the next decision ends it.
- Once decided, the claim's insurer can't change.
- The customer's present, single invoice names each line's panel. The excess is shown beside the approved amounts and not taken off them: that sum is part of the GST question.

**Order:** 3.2a is one migration, the rules with tests, then panel and action on the estimate form, Record Decision on the claim, and the customer's share on the estimate. 3.2b is `splitBill`, the two drafts, the locked insurer draft and the longer release rule.

**Risk and rollback:** the change to `syncWorkOrderLines` is the one place Garage jobs share. It ships with a test that lines without a `line_ref` behave exactly as before. CarVolf-API has its own copy of these rules and can open a job card without the check, so Body Shop stays unreleased until it has them too. Reverting the code leaves unused columns and nothing to undo.

## 8. Step 3.3: Insurer dues and settlements

- **Insurer Dues:** by insurer and by age, with each claim's invoice, and a download. Its own tab in Payments & Invoices, shown only with Body Shop.
- **Settlement:** one payment from an insurer against several claims, across customers. For each invoice: what was received, and TDS. The amounts must add up, and invoices are locked in id order, as with customer payments.
- An overdue alert, and Overview figures: awaiting survey, awaiting approval, approved but not started, owed by insurers.

**When the insurer pays less than its invoice**, beyond TDS, the rest stays owed. Closing it properly needs a credit note, which the app doesn't have, plus a decision on whether the customer pays the difference. Until that is designed the balance stays visible under Insurer Dues. Issuing the insurer's invoice only after its final approval keeps this rare.

**Done when:** for every insurer, invoiced = received + TDS + owed, and two people settling the same claims at once can't overpay one.

**Body Shop can be released to a first customer here**, once section 11 is done.

## 9. Step 3.4: Damage photos and claim papers

- **Photos** per panel: before, during and after, taken on a phone from the claim or the job card. They are compressed and stored as inspection photos are today. Estimate Sent asks for at least one Before photo per damaged panel; someone with the Claims settings right can go on without, with a reason.
- **Papers** (policy, RC, driving licence, claim form, survey report): private, opened only through the app with Claims rights, and each opening is logged.
- **Where papers are stored is a cost decision.** In the database is safest and already done once, but the production database is on a free plan with little space. The alternative is a private file store. Decide on real numbers before this step.
- Deleting a claim's files when a business is erased, and whether backups include them, are part of this step.

**Done when:** a paper's address doesn't open without signing in, and the photo step works at phone width.

## 10. Step 3.5: Bay board, reports and technicians

- **Bay types** gain Denting, Painting and Fitting. The board shows each bay with its cars, and moves a car between bays. Each move is written to the timeline, so time per stage can be reported.
- **Reports:** claims by age, approval rate by insurer, days from claim to delivery.
- **Technicians' lists:** where a business has Body Shop, a Bodyshop Technician sees body jobs and a Technician sees Garage jobs. It is a filter, not a right, and doesn't apply in businesses without the line.
- **Overview** gets a Body Shop row, and Garage's figures then count Garage jobs only.

## 11. API, phones and going live

Phones take customer payments and show dues and deliveries through the API's own copy of these rules. So:

1. BMS-CarVolf ships 3.0. It creates no insurer invoices.
2. CarVolf-API ports 3.0 and deploys, after the migration.
3. 3.1 to 3.3 ship, hidden.
4. `released` turns true for `body_shop` in both projects, in one reviewed change each, and CarVolf switches the line on for one pilot business.

The phone app needs no new screens to be correct, only 3.0 in the API. Claims and photos on the phone belong in the app's own plan.

**Rollback:** every column has a default and every table is new, so older code ignores them, with one exception: **once an insurer invoice exists, code from before 3.0 would treat it as the customer's.** After release, fix forward, or switch the line off, which hides the screens and keeps the billing rules.

**Watch after 3.0:** jobs whose release answer differs from the old rule. For Garage jobs there should be none.

## 12. Decisions

| Before | Question | Recommendation |
| --- | --- | --- |
| 3.0 | **Accountant:** how is GST shown when the customer pays the excess and depreciation? | Two tax invoices, each with GST on its own share. The split function is the only thing that changes if the answer differs |
| 3.0 | **Accountant:** do insurers deduct TDS from your payments? | Allow for it per invoice; it costs little now and a lot later |
| 3.0 | **Accountant:** may both invoices use one number series? | Yes, the same `INV` series |
| 3.1 | Mostly cashless or reimbursement claims? | Build both. Cashless decides the order of testing |
| 3.1 | Which insurers and TPAs first? | The pilot body shop's top ten, entered by CarVolf |
| 3.2 | Depreciation: typed in or calculated? | Typed in from the insurer's approval |
| 3.2 | Can work start before the insurer approves? | No on cashless claims. The customer can choose to pay instead |
| 3.3 | Who pays what an insurer disallows after invoicing? | Decide with the pilot; needs credit notes |
| 3.4 | Where are private papers kept? | Decide on size and cost before the step |

The GST and TDS points are my understanding of common practice, not advice. An accountant has to confirm them before 3.0 is finished.

## 13. Main risks

| Risk | Handling |
| --- | --- |
| Garage billing changes by accident | 3.0 ships alone, with today's tests unchanged and a comparison of the old and new release rule |
| A car leaves while its owner owes money | One release rule, checked again at the gate; tested in every order of issue, pay and void |
| An insurer's debt shows as the customer's | The payer decision per reader, one helper and the guardrail test |
| The two invoices don't add up | One pure split function and random tests |
| Phones apply the old rules | `released` stays false until the API has 3.0 |
| Private papers leak | Never in public storage; opened only through the app, and logged |
| GST treatment turns out different | Confirm before 3.0 ends; the split sits in one function |

## 14. First step

Step 3.0, in three parts, none visible to users. **Built:**

1. **Payer on invoices and payments:** tables, migration, the one-per-payer rule.
2. **The release rule:** one place, used by every list and by the gate, compared with the old rule.
3. **Dues by payer:** the table in section 5, the helper and the guardrail test.

Settled while building:

- Where a screen shows one invoice for a job, it is the one holding the car, the customer's first (`mainInvoice`).
- The collection rate, like dues, covers customers' invoices only.
- Completed Jobs shows a visit's total for both payers, and paid and balance for the customer. Top Spending counts what customers paid for themselves.
- The invoice list and its download accept a payer filter (`?payer=`). The control and the payer's label on screens come with 3.2, when there is something to show.
- The migration stops and names the job if one already has two open invoices.
