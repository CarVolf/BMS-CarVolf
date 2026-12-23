# Stage 2: Inventory Management plan

- **Status:** approved, 22 Dec 2026. Step 2.1 is built (branch `Sufiyan/stock-counts`): counts, screens and the opening count. Step 2.2 is built: the reorder list and supplier returns. Step 2.3: stock cost is built and locked (`STOCK_COST_ENABLED`) until CarVolf-API moves stock with the same rules; the slow-moving parts report is built and live. Step 2.4 is built: branch transfers. Step 2.5 is built and locked (`BATCHES_ENABLED`): rules and screens. Cost and batches are ported to CarVolf-API; opening both locks waits for go-live. Step 2.6 is built: supplier bills, payments, return credits and what is owed. That is all of stage 2; an accountant's answers and go-live remain. The owner chose average cost on 23 Dec 2026; an accountant hasn't confirmed it, or that GST stays out, yet.
- **Part of:** [product-lines-plan.md](product-lines-plan.md), section 7. Checked against `Sufiyan/product-lines` at `5cb14ab`.
- **Covers:** the "Inventory Management plan" in the product lines handoff: stock counts, reorder list, supplier returns, branch transfers, stock value, batches and expiry, supplier bills.

## 1. Outcome

A business can trust its stock figures, order what it needs, move stock between branches, and see what its stock is worth and what it owes. It works for a workshop and for a parts shop with no workshop. When batches are live, Body Shop paint and Detailing coatings can be built on them.

## 2. What the code changes about the handoff

| # | Fact in the code | Effect on this plan |
| --- | --- | --- |
| 1 | **Counting stock is off by default.** Only a CarVolf Super Admin turns on Track Inventory, per business. While it is off, no quantity or movement is recorded | Almost everything here needs it on. Getting a business from "not counting" to "counting" becomes the first step |
| 2 | Turning it on uses whatever `stock_level` holds, zero for most parts, and re-checks open job cards against that | Parts on open job cards would all go to Pending. An opening count has to land in the same step |
| 3 | A new business gets every Inventory Master item at zero stock, and "no reorder level" counts as zero | A reorder list with the low-stock rule would list the whole catalogue. It lists only parts with a reorder level set |
| 4 | Stock Valuation is stock on hand × the part's list purchase price. Movements out store no cost | Real cost can't be worked out later for stock already used. Recording cost early matters |
| 5 | A job card keeps a draft order for every stocked part it uses, in stock or not | The reorder list must subtract those, or parts get ordered twice |
| 6 | `purchase_order.supplier_id` is required; Part In keeps the bill number only inside a note | Orders are grouped by supplier; bills need a real link to what was received |
| 7 | **CarVolf-API has its own copy of `stock.ts`** and phones move stock through it (job cards, parts) | Costs and batches stay locked until the API writes them too (section 4) |
| 8 | Only Garage Admins have the `inventory` settings right; General Managers don't | "Only managers approve a count" means Garage Admins, unless a business changes its roles |
| 9 | A restore refuses a backup whose stock levels don't equal their movements | The same check must learn batches, and accept older backups without cost or batches |
| 10 | Branches can have different GSTINs (`branch.gstin`) | Moving stock between them may need a tax invoice, not only a transfer note |

## 3. Order of work

| Step | Delivers | Size | Needs Track Inventory |
| --- | --- | --- | --- |
| 2.1 | Stock counts, and turning on counting with an opening count | Large | It is how it starts |
| 2.2 | Reorder list to draft orders; supplier returns | Medium | List works without; returns don't change stock without |
| 2.3 | Stock cost and value (average cost) | Medium | Yes |
| 2.4 | Branch transfers | Medium | Yes |
| 2.5 | Batches and expiry | Large | Yes |
| 2.6 | Supplier bills and payables | Large | No |

This differs from the handoff, which starts with the reorder list and leaves cost to the end:

- **Counts first**, because nothing else means much until the figures are right.
- **Cost before transfers and batches**, because both have to carry it, and because cost not recorded today is lost.
- **Bills last.** They don't move stock, and nothing waits for them. If payables matter more to the first customers than batches, 2.6 can move anywhere after 2.2.

Stages 3 and 4 wait for 2.5 only.

## 4. Rules for every step

- **Stock moves only through `stock.ts`**, inside the business transaction. New moves are new functions there.
- **Lock order stays job card → stock row**, and stock rows in part id order when there are several. Two people counting, receiving and fitting at once must never deadlock. `lockStocks` in `stock.ts` does this: every action on several parts calls it before its first movement. `stock-locks.test.ts` checks it, and only a real Postgres (CI) can fail it. Parts are locked before their stock (`lockParts`), by a delete too. An action takes every part it will touch in one go: a job card change takes all the card's parts, because its draft order and invoice list them again. Not covered yet: two job cards that each wait for a part the other is giving up.
- **Two new locks**, in the manner of stage 1: `STOCK_COST_ENABLED` and `BATCHES_ENABLED`, both false until CarVolf-API is deployed with the same `stock.ts`. The API moving stock without updating cost or batches would leave wrong figures that look right.
- **Enum values ship one release ahead of any migration that uses them** (`supplier_return`). Postgres can't use a new value in the transaction that adds it, and pending migrations run together.
- **Every new table:** `garage_id`, tenant-isolation tests, a `BACKUP_TABLES` entry, removal when a business is erased, and single-column foreign keys.
- **Every new document** gets a number through `allocateNumber`: count `SC`, supplier return `SR`, transfer `ST`, bill `SB`, supplier payment `SP`. Businesses can change prefixes as today.
- **Branch lines apply:** a branch without Inventory Management can't count, receive or be a transfer destination (`branchAllows`).
- **Each step is its own release** and leaves businesses that don't count stock exactly as they are.

## 5. Step 2.1: Stock counts

**Flow:** start a count (all parts, or some categories) → enter quantities → submit → approve or send back. Approval writes one correction per part that differs.

```
stock_count       id, garage_id, branch_id, number, kind (opening | full | partial), status (counting | submitted | approved | cancelled),
                  category filter, started/submitted/approved by and at, note
stock_count_line  id, garage_id, count_id, part_id, counted, on_hand_when_counted, counted_at, counted_by, note   UNIQUE (count_id, part_id)
```

- **Stock keeps moving while people count.** Each line stores the system's figure at the moment it is entered. Approval applies the *difference*, so a sale made afterwards isn't undone.
- **Counted means on the shelf**, reserved parts included. The screen says so, and shows the system's figure only after a quantity is entered, so nobody copies it.
- **Fewer than the job cards hold.** `adjustStock` refuses to go below what is reserved. A count is the truth, so a new `applyCount` lowers stock and moves the newest job cards' lines back to Pending, with a note on their timeline. The approval screen lists those cards first.
- **Parts not entered are left alone**, and the approver sees how many there are.
- **One open count per branch**, enforced by a unique index. Several people can enter lines in it at once.
- **Approving needs the Inventory settings right.** Entering and submitting need edit. Large differences (over a set value or percentage) are listed at the top.

**Turning on counting.** A business that doesn't count stock can prepare an *opening count*, which changes nothing yet. The Super Admin's Track Inventory switch then offers it: one transaction turns counting on, sets each part to its counted figure, and re-checks open job cards. Parts not counted start at zero, stale figures from an earlier period included.

**Done when:** a sale during a count survives approval; approving twice changes nothing; two people can enter lines at once; turning counting on with an opening count leaves no job card Pending for a part that is on the shelf.

## 6. Step 2.2: Reorder list and supplier returns

**Reorder list** (`/inventory/reorder`): parts at or below their reorder level at the active branch.

- Listed: parts with a reorder level, plus any part an open job card is waiting for.
- **Suggested quantity** = max level (or twice the reorder level, if none, as the Reorder button does) − available − already on order + what open jobs wait for. Topping up only to the reorder level would leave the part on the list.
- **On order** counts every open order at the branch: placed ones not fully received, and all drafts, a job card's own included. A draft made from the list takes its parts off it.
- Shows the last supplier and price, from the latest receipt.
- Tick lines, adjust, **Create Draft Orders**: one draft per supplier and branch. Lines with no known supplier go to the default supplier, or ask.
- Without counting, it lists parts marked Out of Stock, with quantities left to the user.

**Supplier return** (`supplier_return`, `supplier_return_line`): goods sent back against an order or a Part In.

- A new reason, `supplier_return`, takes stock out. Reserved stock can't be returned. The credit is worked out at the price paid; from 2.3, stock value drops by the average, like any other movement out.
- Can't return more than was received less what was already returned.
- The order's received quantity doesn't change; the return shows beside it. Whether to reorder is a separate decision.
- Records what the supplier owes back. Step 2.6 turns that into a credit.
- **Settled while building:** a return is recorded in one step, when the goods leave, and can be cancelled if they never did. It keeps whether it moved stock, so a return made while stock wasn't counted adds none when cancelled. A Part In can be returned only if it names its supplier. Totals round to the rupee, as orders do.

**Done when:** a part on a job card's draft order isn't suggested again; two people can't create the same draft twice from one list; returned stock appears on the stock card with its order.

## 7. Step 2.3: Stock cost and value

**Method:** weighted average per part and branch, before GST. It needs one figure per part instead of a layer per receipt, and matches how a small store prices stock. Confirm with an accountant (section 12).

```
stock_level.value          paise, total cost of what is on hand
stock_level.unit_cost      paise, last average, kept when stock reaches zero
stock_movement.unit_cost   exists; now filled on movements out as well
stock_movement.value       paise, what the movement added (negative going out)
```

- Storing the **total value**, not only an average, keeps rounding from drifting. A movement out takes its share; the last unit takes the remainder.
- **Receipt without a price:** the last average, else the part's purchase price, else zero, flagged Uncosted. The report already counts uncosted parts.
- **Below zero** (force-closed job card): costed at the last average, settled by the next receipt.
- **Returns to stock** come back at the cost they left at.
- Stock Valuation, Overview and the reorder list read the new value. A slow-moving parts report (no movement out in 90 days, by value) comes with it.

**Going live:** the columns ship locked and empty. A level with no value is worth stock on hand × purchase price, the figure the report shows today, and takes that as its cost when it next moves. So opening `STOCK_COST_ENABLED` needs no conversion job, and stock an older API moved before then can't leave a wrong value. No past profit is claimed. While the lock is closed, any cost a level holds is ignored, and cleared when it moves.

**Built:** `lib/stock-cost.ts` (the maths), `moveStock` in `stock.ts` (the one place stock on hand changes). To port to CarVolf-API: those two files, `packages/config/src/inventory.ts` and the schema.

**Settled while building:**

- Stock with no known price stays uncosted, and takes the first price known for all of it, instead of averaging it with zero.
- An opening count starts cost afresh from the purchase price.
- Slow-moving means not fitted or sold for 90 days at the covered branches. Write-offs, corrections and supplier returns aren't use, and a part never used counts from when it first came in. The report works at the purchase price while the lock is closed.
- A customer return entered by hand has no document to follow, so it comes in at the average.

**Done when:** for any sequence of moves, value is zero when stock is zero, and never differs from the sum of its movements by more than rounding. Tested with random sequences, not only examples.

## 8. Step 2.4: Branch transfers

**Flow:** draft → sent → received, or partly received. Stock leaves on Send and arrives on Receive, so goods on the road belong to neither branch and are visible as In Transit.

```
stock_transfer       id, garage_id, number, from_branch_id, to_branch_id, status, sent/received by and at, note
stock_transfer_line  id, garage_id, transfer_id, part_id, sent, received, written_off, unit_cost
```

- Uses the `transfer_out` and `transfer_in` reasons, which exist but which nothing writes today, linked to the transfer.
- **Sending** needs edit and access to the source branch; **receiving** needs the destination. Neither side can do the other's part unless they work at both.
- **Short on arrival:** the difference stays In Transit until someone returns it to the source or writes it off, with a reason. Nothing disappears silently.
- Cost travels with the goods. Arriving stock fills waiting job cards, as a receipt does.
- Prints a delivery challan.
- **Different GSTINs:** the transfer is refused with an explanation until an accountant confirms the paperwork. Same GSTIN works from day one.

**Settled while building:**

- The sending branch alone brings back or writes off what didn't arrive.
- `stock_transfer_line` keeps `quantity`, `received`, `returned`, `written_off` and `value` (what the goods cost), and a check keeps the settled part within what was sent. Part deliveries share the value out to the paisa.
- Goods on the way count as on order in the destination's reorder list. They are in neither branch's Stock Valuation.
- The Transfers tab shows only where stock is counted at two or more branches. Goods on the road when counting is turned off can still be settled; no stock moves.

**Done when:** stock across both branches plus In Transit is constant through send, partial receipt, return and write-off.

## 9. Step 2.5: Batches and expiry

**Batches are opt-in per part.** A brake pad gains nothing from them; paint, coatings and chemicals do. Parts without the setting keep today's code path, which is what makes this step safe.

```
part.track_batches       boolean, default false
stock_batch              id, garage_id, part_id, branch_id, batch_no (null = unnumbered), expires_on, on_hand, received_at
stock_movement.batch_id  nullable; a move across two batches writes two rows
```

- `stock_level` stays the total. For a tracked part, its batches always add up to it, checked in `stock.ts` and on restore.
- **Turning it on for a part** puts existing stock in one unnumbered batch. A stock count can then split it.
- **Receiving** (order, Part In, transfer) asks for batch number and expiry.
- **Issuing** takes the earliest expiry first, then the oldest. The person fitting can choose another batch, and the job card records which was used. Stage 4's coating record reads this.
- Reservations stay per part; the batch is chosen when it is fitted.
- **Expired stock** is skipped automatically. If only expired stock is left, issuing is refused unless someone with the Inventory settings right gives a reason.
- An "expiring in 30 days" alert joins the existing alerts, worked out when read, so it needs no scheduled job.
- The first form is number and expiry. Shelf life after opening (paint, hardener) is left to stage 3.

**Built:** `lib/stock-batches.ts` (which batch a movement takes from or adds to), `server/inventory/batches.ts` and `moveBatches` in `stock.ts`. To port to CarVolf-API with the cost files in section 7, and both locks opened together.

**Settled while building:**

- Stock nobody identified sits in one unnumbered batch per part and branch. It is the only one that can go below zero: a job card closed before its part arrived used something from no known batch. The next receipt pays it back first.
- Expired stock is skipped for job cards, counter sales and transfers. Writing off, returning and correcting take it, earliest expiry first. A part is good through the date printed on it.
- Goods come back to the batch they left: voided sales, cancelled returns, and transfers, which carry their batches to the other branch. A supplier return takes first from the batch those goods came in on.
- If batches don't add up to the stock, the next movement puts that right: stock with no batch becomes unnumbered, and stock missing from the batches comes off the earliest expiry. So turning a part on, a restore, or an app that moved stock without batches needs no repair job.
- An opening count, or turning batches off for a part, makes what is there unnumbered. Empty batches stay on record for the job cards that used them.

**Screens:** Keep Batches on the part form; number and expiry on purchase orders, Part In and the phone's Stock In; a Batches card on the part's page; Batch beside a part on a job card; an Expiring filter in the catalogue and an alert for batches with 30 days or less.

- Parts leave stock together at Work Complete, not one by one. So a job card line names the batch to take from first (`work_order_line.batch_id`) and why expired stock is allowed (`expired_reason`). If that batch runs short, the rest comes from the next to expire.
- Set Batches on the part's page takes the place of counting by batch: count the total as usual, then split it. It must add up to the stock and writes nothing to the ledger.
- One receipt line holds one batch. If two arrived, receive one, then the other.
- Counter sales always take the earliest expiry, and can't sell expired stock.

**Done when:** batches equal the total after random sequences of every kind of move, force-closed cards included; a phone completing a job card takes the same batch the web would.

## 10. Step 2.6: Supplier bills and payables

A new module, `supplier_bills`, owned by Inventory Management, in the Finance group.

```
supplier_bill          id, garage_id, branch_id, supplier_id, number, supplier_bill_no, bill_date, due_date, totals, tax split, amount_paid, status (draft | posted | void)
supplier_bill_line     bill_id, order line or Part In movement, description, quantity, unit cost, tax rate
supplier_payment, supplier_payment_allocation, supplier_credit
```

- **Bills never move stock.** They are matched to what was received, and differences in quantity or price are shown, not corrected silently.
- The same supplier can't have the same bill number twice in a financial year.
- Due date comes from the supplier's payment terms. Overdue bills join the alerts.
- Paying follows customer payments: one payment, several bills, amounts that must add up, a row lock on each bill. Credits from returns are used the same way.
- A posted bill is voided, not edited, as invoices are.
- Outstanding by supplier and by age, with CSV.
- **Entered by hand.** Reading a supplier's GST e-invoice is later work.
- Follows the new-module checklist in the main plan (section 6): existing Garage Admins and Inventory Managers get rights by migration, and every plan with `inventory` gets the module.

**Built (rules):** `features/inventory/supplier-bills`: `service.ts` (save, post, void, pay, cancel a payment, use and take back a return's credit), `statement.ts` (owed by supplier and age, what isn't billed yet, how a bill differs from what came in) and `money.ts`.

- No `supplier_credit` table: a return is the credit, and `supplier_credit_allocation` says where it was used. A return whose credit is used can't be cancelled until it is taken off the bill.
- The printed total may differ from the lines by up to ₹10 (rounding). More than that is refused.
- A payment can be cancelled with a reason. A bill with money paid on it can't be voided until its payments are.
- `lockParts` holds a bill's parts while its lines are saved, as every document does.
- Not covered: paying a supplier in advance, and a supplier refunding a credit in cash.

**Built (screens):** the `supplier_bills` module at `/supplier-bills`: bills, payments made and what is owed, each with search or CSV, and an alert for overdue bills. Purchase orders offer Enter Bill, and a supplier's page shows what they are owed. Migration `0064` gives the module to every plan with Inventory, and rights to Garage Admins and Inventory Managers only.

- The form offers goods received and not billed yet; anything else is typed in. A line that differs from the receipt says so on the bill.
- CarVolf-API needs nothing for this until a phone shows supplier bills. Its copy of the module list doesn't have `supplier_bills`, so it must ignore the key in plans and roles.

**Done when:** paid plus outstanding equals billed less credits for every supplier, two people paying one bill at once can't overpay it, and someone without the module sees no supplier amounts.

## 11. API, phones and going live

Only 2.3 and 2.5 change what an ordinary stock movement must record, so only they need this order: migration with BMS-CarVolf → CarVolf-API with the ported `stock.ts` → the lock opened. The other steps add new kinds of movement and leave the ones phones make as they are, so the API can follow later.

The current API session ports stage 1 only. Porting stage 2 is separate work, once per step. **Before 2.3**, it is worth deciding whether to publish `core` as a shared package instead of copying it (ADR 0002 left that open): hand-porting stock code twice more is two chances to get it wrong.

Counting on a phone is where this is most useful. The web screens will work at phone width; an app screen, with barcode scanning, belongs in the BMS app's own plan.

**Rollback:** every table and column is additive. Reverting 2.1, 2.2, 2.4 or 2.6 hides screens and leaves correct stock behind. 2.3 and 2.5 are the exceptions: after a revert, cost and batches go stale, so the lock closes first, and reopening rebuilds them (cost from purchase price, batches as one unnumbered batch).

**Watch after each release:** a daily check that levels equal movements, value and batches agree with levels, and In Transit is accounted for. It reports; it never repairs.

## 12. Decisions

| Before | Question | Recommendation |
| --- | --- | --- |
| 2.1 | Who approves a count? | Garage Admin, through the Inventory settings right. A business can give it to a manager, but that right also shows supplier bank details |
| 2.1 | Should a business turn on Track Inventory itself? | No, keep it with CarVolf for now. With an opening count ready, it takes one step |
| 2.2 | Suggest up to max level? | Yes, and up to twice the reorder level where no max is set (changed while building; see section 6) |
| 2.3 | Average cost or first-in-first-out? | Average (chosen 23 Dec 2026). **Still to confirm with an accountant**, with GST left out for businesses that claim it |
| 2.4 | Must the receiving branch confirm? | Yes |
| 2.4 | Transfers between branches with different GSTINs | Refuse until an accountant confirms the documents |
| 2.5 | Which parts track batches by default? | None. Suggest it for paint, coatings and chemicals |
| 2.6 | Do payables come before batches? | Batches first if Body Shop or Detailing is next; bills first if parts shops are |
| Any | Does a spare-parts shop without a workshop matter as a customer? | It decides how much 2.6 matters. Everything else serves workshops too |

## 13. Main risks

| Risk | Handling |
| --- | --- |
| Web and phone move stock by different rules | The two locks, and the release order in section 11 |
| A count approval undoes real sales | Differences, not totals, are applied; tested with moves during a count |
| Cost or batches drift from quantities | Random-sequence tests, the restore check, and the daily check |
| Turning on counting blocks open job cards | The opening count lands in the same transaction |
| Orders doubled between job cards and the reorder list | Job cards' drafts count as on order |
| Long counts and approvals on large catalogues | Approve in one transaction up to a tested size; measure with `perf-seed` before choosing it |

## 14. First step

Step 2.1 in three changes. It needs nothing from the API.

1. **Built:** tables, `applyCount`, and the rules for entering, submitting, sending back, cancelling and approving, job card effects included.
2. **Built:** the count screens and their actions, with the rights in the RBAC matrix.
3. **Built:** the opening count behind Track Inventory.

Decided: Garage Admins approve, through the Inventory settings right, and CarVolf keeps the Track Inventory switch.

Settled while building:

- Approving is all or nothing. If more left the store after counting than the shelf held, the parts are named and nothing changes.
- An opening count covers every part. A part left out would start at zero without anyone looking.
- Submitting an opening count needs the approver's right: it is the garage's sign-off, since CarVolf applies it.
- Track Inventory can't be turned on while an opening count is being entered. A branch without a count carries on from the figures last recorded, as before.
- Nothing is recorded between submitting an opening count and turning tracking on, so both screens show when it was submitted. Turn it on soon after.
- The switch was missing from the console in `apps/garage`, the one that is deployed; it is there now.
- Approving sends one notification, not a low-stock alert per part.
- A part that has been counted is archived when deleted, like any part with history.
