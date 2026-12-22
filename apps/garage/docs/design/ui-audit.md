# UI audit

Read-only audit of CarVolf Garage against `docs/design/design-system.md`, the `taste` skill, `CLAUDE.md` and the shared behaviour checklist in `docs/plan/screens.md` §9. Audited 14 Nov 2026.

How it was checked:

- A static scan of `src/**` (script in `.data/audit/scan.mjs`, results in `.data/audit/scan.json`), plus reading the flagged files.
- A Playwright sweep of every page route on the isolated E2E stack (PGlite :5434, app :3100) with seeded data plus the demo visits loaded into that throwaway database. Each route was opened at 1280, 768 and 375 wide as Garage Admin (garage routes) or Super Admin (`/admin/**`), with screenshots at 1280 and 375, an axe WCAG 2.1 AA scan at 1280, console errors, horizontal overflow, title position, tab spacing and every rendered font size recorded (`.data/audit/sweep.mjs`, `sweep.json`, `sweep-extra.json`, screenshots in `.data/audit/shots/`).
- Screenshots looked at by eye for about 25 routes (lists, detail pages, forms, console).

## Status after fixes (14 Nov 2026, same day)

**Done. Every audit item is fixed, decided or accepted with a reason; nothing in this audit is open.** The unsaved-changes guard (F4) and CSV export on every list (Tl6) are built. After this audit, all 51 fixable items were fixed and re-checked: typecheck and lint are clean, 394 unit and integration tests pass, and the Playwright suite (end-to-end flows, permissions, phone/tablet layouts, keyboard and axe accessibility on every key page, now including the routes that failed here) passes. Fixed items are ticked below with their original notes kept for the record.

What is left falls into three groups:

**1. Design decisions (decided 15 Nov 2026)**
- [x] **Ty2** Type rule changed to "use only the scale, one size per role" (design-system.md → Typography). No visual change.
- [x] **L3** Page order allows a summary strip: title → stat cards or job strip → tabs → content (design-system.md → Page layout). No visual change.
- [x] **C2** Monthly trends use one column chart, `TrendChart` (`src/components/ui/trend-chart.tsx`), on Overview and Payments ("Collected by Month" changed from a bar list); bar lists stay for categories.
- [x] **C4** Revenue bars keep the full pill shape, the CarVolf style.
- [x] **F5** Icon rule changed: 16px in normal buttons, 14px in small 32px buttons. No visual change.

**2. Features from the shared checklist (built 15 Nov 2026)**
- [x] **F4** Unsaved-changes warning on long forms (estimate, invoice, PO, customer, vehicle, staff, settings, garage profile). One shared hook. Effort M.
- [x] **Tl6** CSV export on 10 more lists (invoices, estimates, customers, vehicles, job cards, purchase orders, suppliers, staff, delivery, QC history). Effort L.

**3. Polish (done 15 Nov 2026)**
- [x] Dialogs keep the selected item's name while they fade out: role matrix, plan access, plan picker, invite-link dialogs (`useKept` from `src/components/ui/presence-for.tsx`).
- [x] `ListDetailWorkspace`, `ClearFilters` and `PresenceFor` moved to `src/components/` (layout, data-table, ui).
- [x] Redundant `p-6` on `DialogContent` and `stopPropagation()` on links inside `DataTable` cells removed (wrappers around action menus keep theirs on purpose, so a click on the cell's padding doesn't open the row).
- [x] Job card Instructions (up to 4,000 characters) is guarded too.
- [x] Accepted as is: `plan-access-matrix` keeps its own table markup for the sticky header inside a scrolling card (padding and type match the `Table` primitives); Check-In's empty list has no second "New Check-In" button because the page header already has one.

**Reusable components:** pages now use the shared building blocks throughout: `PageHeader`, `QueryTabs`/`RouteTabs`/`Tabs` (one segmented style), `FilterChips`, `DataTable` and the `Table` primitives with `ScrollRegion`, `EmptyState` (with Clear Filters on no-results), `BarList`, `Presence` for every overlay, `document.tsx` for every printed document with one `letterhead()` query, and every status colour and label from `src/config/status.ts`.

The per-page table further down records the state **before** the fixes.

## Verdict (before fixes)

Not everything follows the guidelines yet, but the base is sound. Feature code is clean on the rules that are easiest to break: no stock palette colours, no hex outside print CSS, no native selects or date inputs, every form posts, every page has one `h1-core` title from `PageHeader`, no emoji or exclamation marks, no console errors on any route, and no page scrolls sideways at 375. The gaps sit in two places. First, several shared primitives were never fully restyled from library (textarea, combobox input group, dialog, table, skeleton), so every screen that uses them inherits the drift; the combobox shows a visible double border on every vehicle form. Second, a handful of rules are applied unevenly: 45 overlays bypass `<Presence>`, tabs sit 0, 16 or 24px from content depending on the page, about 25 tables are hand-rolled at two densities, status colours are defined in 15 places instead of `status.ts`, and seven copies of the letterhead query exist. Of the 85 routes I could open, 36 (42%) have no page-specific issue; none is fully clean once the shared primitive issues are counted. 58 items remain: 46 small, 11 medium, 1 large; 26 are quick mechanical fixes (marked **Q**).

---

## Tokens and colour

- [x] No stock Tailwind palette classes (`text-gray-*`, `bg-slate-*` …) anywhere in `src/`.
- [x] No `bg-white`, `text-black`, `bg-black` anywhere.
- [x] Raw hex only in print CSS (`components/documents/document.tsx`, PO print, gate pass, sticker), `app/global-error.tsx` (renders without the app CSS) and the QR generator. Acceptable.
- [x] Feature code uses `bg-ui-*`, `text-ui-*`, `border-ui-*` throughout. All 117 library-default token uses (`bg-muted`, `text-muted-foreground`, `bg-popover`, `border-input`, `ring-ring`, `bg-primary` …) are inside `src/components/ui/*`, where `globals.css` maps them to CarVolf tokens: dropdown-menu 28, calendar 24, combobox 13, select 12, checkbox 6, table 6, dialog 5, chart 4, input-group 4, sheet 4, switch 4, popover 3, textarea 3, skeleton 1. Stock `text-sm`/`text-xs`/`text-base` sizes: 37 in the same primitives, 2 in the sticker print page.
- [x] **T1 · Primitives still shaped like stock library defaults.** Where: `ui/textarea.tsx:9`, `ui/checkbox.tsx:12` (`rounded-[4px]`, not `rounded-check`), `ui/dialog.tsx:56,105`, `ui/sheet.tsx:115`, `ui/table.tsx:14-100`, `ui/skeleton.tsx:7`, `ui/input-group.tsx:17`. Why: the token aliases make the colours right, but sizes, borders, focus rings and radii differ from `Input`/`Button`, so forms and tables look slightly off everywhere. Fix: restyle each to the spec with `ui-*` tokens and `txt-*` utilities (individual items below). Effort M.
- [x] **T2 · Active filter chips fail contrast (axe, serious).** Where: `/rwr` (`features/rwr/rwr-nav.tsx:28`), `/admin/approvals` (`features/platform/approvals/status-chips.tsx`), `/admin/plans/subscriptions` (`app/admin/plans/subscriptions/page.tsx:70`), `/admin/features` (`features/platform/features/garage-list.tsx:30`). Why: `text-ui-fg-interactive` (#1C70D4) on `bg-ui-bg-highlight` at 13px is below 4.5:1. Fix: use the hover blue (#0759BD, "text on blue tints" in the spec) for selected chip text. Effort S. **Q**
- [x] **T3 · Tag colours chosen inline.** 25 `<Badge color="…">` literals outside `status.ts`, with conflicts: "Popular" is blue in `app/admin/plans/page.tsx:70` and neutral in `features/subscription/plan-picker.tsx:103`; "Driver" is purple (`features/staff/staff-table.tsx:44`), a colour the spec reserves for "waiting on a check"; "System" role is blue (`features/staff/roles-table.tsx:63`), the "active, in motion" colour. Why: spec says "Always take the colour and label from status.ts." Fix: add `activeState`, `planBadge`, `roleType` entries to `status.ts`; markers (Primary, Default, OEM) neutral unless they mean a state. Effort S.
- [x] **T4 · `--muted-foreground` maps to `fg-subtle`, not `fg-muted`** (`app/globals.css:250`). Why: component "muted" text in primitives renders darker than CarVolf muted text, so placeholders in Textarea/Select differ from Input. Fix: decide the mapping once and note it in the design doc. Effort S.

## Typography

- [x] Every app page has exactly one visible `h1` in `h1-core` (85 routes measured).
- [x] No rendered text outside the type scale (12/13/14/16/18/24px) on any route at 1280, print documents excluded.
- [x] Codes in `font-mono` (Job IDs, WO, INV, part numbers, registrations) on every list and detail page checked.
- [x] Print documents use fixed px sizes and black-on-white by design; acceptable.
- [x] **Ty1 · Dialog and sheet titles are 16px/500, not `h2-core` 18/600.** Where: `ui/dialog.tsx:125`, `ui/sheet.tsx:115` (59 dialogs, 10 sheets). Fix: `h2-core text-ui-fg-base`. Effort S. **Q**
- [x] **Ty2 · "Three sizes or fewer per screen" is not met anywhere.** Most pages render 12/13/14/16/24 (overview and subscription add 18). Why: the rule and the type scale disagree; the doc should not promise what no screen does. Fix: change the rule to "use only the scale; one size per role" or cut the 16px card title. Decision, then Effort S.
- [x] **Ty3 · Bar-list card titles are 13px** (`features/rwr/bar-list.tsx:16`) while every other card title is `h3-core` 16px. Visible on `/rwr` next to stat cards. Fix: use `CardTitle`. Effort S. **Q**

## Layout and spacing

- [x] `PageHeader` on every app page; 24px from header to the next block on all 85 routes.
- [x] Title 28px from the top of the content surface on 76 of 85 routes.
- [x] No utility row above titles; branch switcher and bell live in the sidebar.
- [x] Stat grids use `gap-4` and `mb-4` consistently (45 uses).
- [x] **L1 · Title drops 8px when the actions block is taller than the title block.** Where: `components/layout/page-header.tsx:11` (`items-end`); seen on `/branches` (36px). Fix: `items-start` (or align actions to the title baseline). Effort S. **Q**
- [x] **L2 · Content above the title and three back-link patterns.** Back link above the title: `app/(garage)/staff/roles/page.tsx:18`, `staff/roles/[id]/page.tsx:27`, `app/admin/master/services/[id]/page.tsx:37` (title at 56px). Status badge above the title: `vehicles/[id]/page.tsx:49` (60px). "All Deliveries" as a header action on `/delivery/[jobId]`; no back link on other detail pages. Why: spec says the title starts top-left. Fix: one pattern; move status into the description line and the back link into the actions (transparent button) or drop it. Effort S.
- [x] **L3 · Title → tabs → content order broken.** Stat grids or job strips sit between title and tabs on `/job-sheets`, `/customers/[id]`, `/vehicles/[id]`, `/job-sheets/[id]`; on `/qc` the route tabs come after the stats. Fix: put tabs directly under the header and stats inside the first tab, or amend the rule to allow a summary strip. Effort M (design call).
- [x] **L4 · Stat grids collapse differently on phones.** `grid-cols-2` on check-in, completed, rwr, admin subscriptions, admin users; one column elsewhere (payments, invoices, estimates, vehicles, inventory …), giving four tall cards at 375. Fix: `grid-cols-2` everywhere. Effort S. **Q**
- [x] **L5 · Cards stretched by their grid row leave large empty areas.** `/overview` (Pending Payments empty state floating in a 800px card, revenue chart card), `/payments` (By Method). Fix: `items-start` on those grids. Effort S.
- [x] **L6 · Inventory overview tables are cramped.** `app/(garage)/inventory/page.tsx:61` part codes wrap mid-code ("CF-/NX-/220"); `:113` Reference column clipped at 1280. Fix: `whitespace-nowrap` on codes, drop or truncate a column, let the table scroll with a visible edge. Effort S. **Q**
- [x] **L7 · Embedded invoice is clipped on the invoice page at 1280.** `/invoices/[id]`: the Amount column of `features/invoices/invoice-document.tsx` is cut off and descriptions wrap to three lines. Fix: scale or scroll the document well, or show it at full width with the side panel below on narrower desktops. Effort S.
- [x] **L8 · Plans table overflows.** `app/admin/plans/page.tsx:45`: page scrolls sideways at 768 and the edit column is cut off at 1280. Fix: wrap in `overflow-x-auto` (focusable, see Tl4) and move edit into a row menu. Effort S. **Q**

## Tabs

- [x] Every tab bar uses the segmented classes from `ui/segmented.ts`; no other `role="tablist"` styling exists.
- [x] `RouteTabs` and `<Tabs>` pages measure 24px from tabs to content (inventory, settings, branches, staff roles, customer, vehicle, all console masters, plans, garage detail).
- [x] **Tb1 · `QueryTabs` lives in a feature folder.** `features/job-sheets/list-controls.tsx:10`, imported by payments, delivery and overview; it does not apply `segmentedGap`. Fix: move to `components/layout/query-tabs.tsx` beside `RouteTabs` and apply `segmentedGap`. Effort S. **Q**
- [x] **Tb2 · `CheckInTabs` and `RwrTabs` re-implement `QueryTabs`.** `features/check-in/check-in-tabs.tsx`, `features/rwr/rwr-nav.tsx:39`. Fix: use `QueryTabs` (it already supports counts). Effort S.
- [x] **Tb3 · Tab-to-content gap is 16px or 0.** 16px from `mb-4` wrappers: `payments/page.tsx:61`, `delivery/page.tsx:42`, `job-sheets/page.tsx:46`, and `/job-sheets/[id]`; 0px where tabs sit inside the table card: `/check-in`, `/rwr`. Fix: drop the wrappers once Tb1 applies the gap; take the tabs out of the cards. Effort S. **Q**
- [x] **Tb4 · Overflowing tab tracks hide tabs.** `/job-sheets/[id]` has six tabs in a 600px column; "Files" is cut off at 1280. `/delivery` at 375 hides the third tab. The track scrolls with no visual cue. Fix: wrap to two rows below `md`, or fade edges and scroll the active tab into view. Effort M.
- [x] **Tb5 · Four local filter-chip components.** `rwr-nav.tsx:13` (PeriodChips), `platform/approvals/status-chips.tsx`, `app/admin/plans/subscriptions/page.tsx:61`, `platform/features/garage-list.tsx`. Why: the spec says "filters are chips", but there is no shared chip, and all four carry the contrast bug (T2). Fix: `components/data-table/filter-chips.tsx` bound to a query param. Effort M.
- [x] **Tb6 · Billing-cycle switch re-types the segmented track inline** (`features/subscription/plan-picker.tsx:71`). Fix: use `segmentedTrack`/`segmentedItem`. Effort S. **Q**

## Sheets and dialogs

- [x] Sheets are floating cards: 8px inset, `rounded-dialog`, hairline, modal shadow, glide transitions (`ui/sheet.tsx`).
- [x] Destructive actions use `variant="danger"` behind a confirm dialog that names the object (checked part archive, vehicle archive, role delete, PO cancel).
- [x] **D1 · 45 overlays mount conditionally instead of through `<Presence>`**, so they appear without the enter transition and vanish without the exit. Where: `admin/plans/page.tsx:99`; `branches/bays-table.tsx:83`; `check-in/decision-actions.tsx:55`; `delivery/delivery-panels.tsx:203`; `inspections/checklist.tsx:319`; `inventory/parts/part-detail-actions.tsx:66`; `inventory/parts/parts-catalogue.tsx:153,163`; `invoices/invoice-actions.tsx:106,107,108`; `job-sheets/quick-actions.tsx:58`; `payments/outstanding-table.tsx:120`; `platform/admins/admins-ui.tsx:403,404`; `platform/approvals/approval-card.tsx:132,133`; `platform/features/features-panel.tsx:75`; `platform/garages/garage-actions.tsx:57,58,59`; `platform/garages/subscription-actions.tsx:34,35,36`; `platform/masters/location-ui.tsx:101,102,169,213`; `platform/masters/parts-ui.tsx:97,98,144,188`; `platform/masters/service-ui.tsx:143,227,240,318`; `platform/masters/vehicle-ui.tsx:195,196,197,253,320,393`; `platform/plans/addons-table.tsx:88`; `settings/tax-rates.tsx:77`; `staff/staff-actions.tsx:63,168` (paths under `src/features/` unless noted). Fix: wrap each in `<Presence open={…}>{(o) => …}</Presence>`; keep the selected row in state until exit finishes. Effort M, mechanical.
- [x] **D2 · Dialog shell is still stock.** `ui/dialog.tsx:56`: 16px padding (drawers use 24), `ring-1 ring-foreground/10` instead of a hairline; `:105` footer has `rounded-b-xl` (12px) inside a 24px corner and `bg-muted/50`, so the bottom corners are not concentric. Fix: 24px padding, `hairline border-ui-border-base`, footer without its own radius. Effort S. **Q**

## Forms

- [x] Every `<form>` sets `method="post"` (0 exceptions).
- [x] No native `<select>`, date or time inputs in rendered pages (only mentioned in a comment in `forms/fields.tsx`).
- [x] Labels above fields through `FormField`; inline errors linked by `aria-describedby`.
- [x] Tablet screens use `size="large"`: gate view, QC checklist, job card actions and task ticks (`icon-large`).
- [x] **F1 · Every combobox shows a double border.** `ui/input-group.tsx:127` passes `border-0` to `Input`, but `Input` draws its border with the custom `hairline` utility, which `border-0` does not remove; the group itself is stock (`h-8 border border-input`, `:17`). Visible on `/vehicles/new` (Make, Model, Variant), the garage wizard and location masters. Fix: add a `hairline-none` override (or `[&]:border-0` on the control) and restyle the group like `Input` (40px, `bg-ui-bg-field`, `border-ui-border-field`). Effort S. **Q**
- [x] **F2 · Textarea does not match Input.** `ui/textarea.tsx:9`: transparent background, 1px `border-input`, `px-2.5`, `ring-3` focus, 16px text on phones. Used in 27 files. Fix: copy the `Input` classes (`bg-ui-bg-field hairline border-ui-border-field px-3.5 txt-compact-medium`, blue border on focus). Effort S. **Q**
- [x] **F3 · 24px controls inside forms.** Clear and trigger buttons in comboboxes and line-item rows: 3 on `/vehicles/new`, 4 on `/estimates/[id]/edit`, 2 on invoice and PO forms. Why: smallest size in the spec is 32px. Fix: `icon-small` (32px) for these buttons. Effort S.
- [x] **F4 · Unsaved-changes guard exists only in the garage wizard and inspection checklist.** Missing in estimate, invoice, PO, customer, vehicle, staff, settings and garage profile forms (§9). Fixed: `useUnsavedChanges` in `components/forms/`, wired into every long form and form sheet.
- [x] **F5 · Small buttons shrink icons to 14px** (`ui/button.tsx:24`); spec says 16px in buttons. Fix: decide and align doc or code. Effort S.

## Tables and lists

- [x] All list pages use `DataTable` with `TableToolbar`, `Pagination` and `UrlSelectFilter`; page, sort, search and filters live in the URL.
- [x] Money right-aligned in `txt-numeric`; customer and vehicle share a cell.
- [x] Clickable rows are keyboard reachable (`tabIndex` and Enter/Space in `data-table.tsx`).
- [x] **Tl1 · `ui/table.tsx` uses stock library defaults.** `h-10 px-2` header cells, `border-b`, `text-foreground`, `text-sm`. Used by `/payments` Recent Transactions and the overview Engineer Performance table: first column sits 8px left of the card title and the last column hugs the edge. Fix: restyle to the DataTable spec (`px-4 py-3`, `txt-compact-small-plus text-ui-fg-subtle`, hairline rows). Effort S. **Q**
- [x] **Tl2 · About 25 hand-rolled `<table>`s at two densities.** 14px/`py-3` in completed, PO, supplier, job card, estimate lines and console tables; 13px/`py-2.5` (44px rows) in `customers/[id]:175`, `vehicles/[id]:208`, `inventory/page.tsx:61,113`, `inventory/parts/[id]:111,150`, `settings/page.tsx:64`, `staff/roles/[id]:54`, `branches/bays-table.tsx:47`, `settings/tax-rates.tsx:43`, `settings/alerts-form.tsx:51`, `staff/role-matrix.tsx:144,172`, `platform/approvals/approval-card.tsx:76`. Fix: after Tl1, migrate them to the `Table*` primitives so density lives in one place. Effort M.
- [x] **Tl3 · Empty states are cut off on phones.** `components/data-table/data-table.tsx:93-95` renders the empty state in a cell as wide as the scrolling table, so at 375 the message is centred off-screen ("No vehicles waiting for…" on `/delivery`). Affects every list. Fix: render the empty state outside the `<table>` (or make the cell `sticky left-0` with viewport width). Effort S. **Q**
- [x] **Tl4 · Scroll containers are not keyboard focusable (axe, serious).** `/inventory/parts/[id]`, `/inventory/purchase-orders/[id]`, `/completed/[jobId]`; the same wrapper is in `data-table.tsx:58` and fails as soon as a table overflows. Fix: `tabIndex={0} role="region" aria-label={caption}` on each `overflow-x-auto` table wrapper. Effort S. **Q**
- [x] **Tl5 · No sticky header in `DataTable`.** Spec: lists over about 50 rows keep a sticky header. Fix: `sticky top-0 bg-ui-bg-base` on `thead`. Effort S.
- [x] **Tl6 · CSV export on 6 lists only** (overview, payments, completed, RWR, parts, console garages). Missing on invoices, estimates, customers, vehicles, job cards, purchase orders, suppliers, staff, delivery, QC history (§9 "where the right allows"). Fix: a shared export route helper plus an Export CSV action in `TableToolbar`. Effort L. Done: `exportCsv` in `src/server/export.ts` and `ExportCsvButton` on all 16 lists, in the page header (where the first six already had it) rather than the toolbar.
- [x] **Tl7 · Job card toolbar wraps at 1280 and duplicates the tabs.** `/job-sheets`: the Opened filter drops to a second row and the Status filter repeats the status tabs. Fix: remove the Status filter. Effort S.
- [x] **Tl8 · Two `toCsv` helpers that behave differently.** `features/payments/csv.ts:9` quotes any cell starting with "-", so negative amounts (round-off, refunds) export as text; `lib/csv.ts:2` leaves numbers alone. Used by payments and overview exports. Fix: delete `features/payments/csv.ts`, move `paiseToCsv` into `lib/csv.ts`. Effort S. **Q**

## Charts

- [x] The revenue chart spreads `useChartMotion()` and keeps a visually hidden data table (`features/overview/revenue-chart.tsx`).
- [x] HTML bars use `cv-grow-x` with `--cv-i` (both bar lists, usage meters).
- [x] **C1 · Workshop donut hand-rolls its motion** (1000ms, 120ms delay) in `features/overview/workshop-status.tsx:51-54`. Fix: spread `useChartMotion()(0)`. Effort S. **Q**
- [x] **C2 · The same six-month money series is drawn two ways:** a Recharts bar chart on `/overview` and a bar list on `/payments` ("Collected by Month"). Fix: pick one for monthly trends. Effort M (design call).
- [x] **C3 · Two `BarList` components.** `features/payments/bar-list.tsx` (money, no card) and `features/rwr/bar-list.tsx` (counts, own card, links). Fix: one `components/ui/bar-list.tsx` with a value formatter and optional `href`. Effort S.
- [x] **C4 · Revenue bars are full capsules** (rounded top and bottom); a lone bar reads as a pill. Fix: round the top only. Effort S.

## Empty, loading and error states

- [x] ~~`(garage)/loading.tsx` uses `PageSkeleton`~~. Removed after the audit: route skeletons added a 300ms hold to every navigation (design-system → Motion).
- [x] `error.tsx` in root, `(garage)` and `admin` with Try Again; `not-found.tsx` exists.
- [x] Every list has an empty state and a separate no-results message.
- [x] **E1 · No `loading.tsx` for `/admin`.** Console pages show nothing while data streams. Fix: add one with `PageSkeleton`. Effort S. **Q** (Superseded: route skeletons were removed; pages appear in under 100ms and the clicked link answers immediately.)
- [x] **E2 · `Skeleton` primitive pulses on the wrong colour** (`ui/skeleton.tsx:7`: `animate-pulse bg-muted`), used by the notification feed and `/v/[token]`. Fix: `bg-ui-bg-component`, no animation. Effort S. **Q**
- [x] **E3 · 90 of 97 empty states have no action button**, and no no-results state offers "Clear Filters". Descriptions name the action ("Add your first customer…") but there is nothing to press. Fix: pass `action` where the person has the create right; a shared Clear Filters button for no-results. Effort M.
- [x] **E4 · `/rwr` says "No cases match" with no filter applied** because the default tab counts as a filter (`app/(garage)/rwr/page.tsx:120`). Fix: compare against the default tab. Effort S. **Q**
- [x] **E5 · Notification feed has its own empty state** (`features/notifications/notification-feed.tsx:55`, 32px icon). Fix: `EmptyState` with a compact size. Effort S.

## Copy

- [x] No emoji in UI, no exclamation marks, no banned marketing words, no "Please"/"Oops".
- [x] Buttons are Title Case verbs naming the result; descriptions, helpers and errors are sentence case; empty-state titles are one sentence.
- [x] **Cp1 · Generic fallback error** "Something went wrong" in `components/auth/auth-form.tsx:41`. Fix: "Couldn't sign in. Check the email and password." Effort S. **Q**
- [x] **Cp2 · "Download CSV"** on `/rwr` (`app/(garage)/rwr/page.tsx:54`); every other list says "Export CSV". Effort S. **Q**
- [x] **Cp3 · Header "Yearly (per month)"** in `app/admin/plans/page.tsx:50` is not Title Case. Fix: "Yearly (Per Month)" or "Yearly Rate". Effort S. **Q**
- [x] **Cp4 · Leftover TODO** in `features/platform/garages/schemas.ts:31`. Resolve with RC6. Effort S. **Q**
- [x] **Cp5 · Same state, different words.** Subscription `expired` is "Ended" in `platform/garages/schemas.ts:44` and "Expired" in `platform/plans/schemas.ts:116`; `past_due` is red in one and orange in the other. Pending invites are "Invited" for staff and "Setting Up" for branches. Fix: one entry each in `status.ts`. Effort S.

## Accessibility

- [x] axe WCAG 2.1 AA: 80 of 87 routes clean at 1280 (failures listed under T2 and Tl4).
- [x] No console errors or page errors on any route at 1280 or 375.
- [x] Icon-only buttons carry `aria-label`; charts have text alternatives (table or legend list).
- [x] **A1 · The E2E a11y spec misses the failing routes.** None of `/rwr`, `/admin/approvals`, `/admin/features`, `/admin/plans/subscriptions` or the detail pages with scroll regions is in `e2e/a11y`. Fix: add them after T2 and Tl4. Effort S.
- [x] **A2 · Clickable rows have no link semantics.** `DataTable` rows are focusable `tr`s with no role or name, and there are no anchors, so rows cannot be opened in a new tab and screen readers announce a plain row. Fix: render the primary cell as a `<Link>` and keep the row click as a convenience. Effort S.

## Responsive (375 / 768 / 1280)

- [x] No page-level horizontal scroll at 375 on any route; at 768 only `/admin/plans` (L8).
- [x] Sidebar becomes the dark top bar below `md`; header actions wrap and stay right-aligned.
- [x] Tablet screens (gate, QC, job card) use 48px controls.
- [x] Phone issues tracked above (fixed): empty states off-screen (Tl3), hidden tabs (Tb4), one-column stat grids (L4). Combobox and textarea issues (F1, F2) are as visible at 375 as at 1280.

## Reusable components (duplicates to consolidate)

Shared building blocks and how widely they are used (imports across `src/`):

| Folder | Components (imports) |
| --- | --- |
| `components/ui` | button 117, card 72, badge 65, input 46, dialog 34, textarea 27, checkbox 19, presence 14, sheet 13, switch 9, tabs 7, segmented 5, label 5, dropdown-menu 4, table 3, skeleton 2, select 2, popover 2, chart 2, chart-motion 2, combobox/calendar/input-group/separator/toaster 1 each (used through `forms/fields`), tooltip 0 |
| `components/layout` | page-header 75, empty-state 48, stat-card 19, detail-list 18, route-tabs 14, print-button 9, app-shell 2, shell-fallback 2, page-skeleton 1, notifications-bell 1, branch-switcher 1, mobile-nav/nav-link/show-at (inside app-shell), planned-screen 0 |
| `components/forms` | fields 50, form-field 49 |
| `components/data-table` | pagination 30, table-toolbar 29, data-table 23, url-select-filter 23 |
| `components/documents` | document 8 |

Every feature folder uses `PageHeader`, `Button`, `Badge`, `EmptyState`, the form kit and (for lists) `DataTable`. Re-implementations found:

- [x] **RC1 · `CheckInWorkspace` copied as `CaseWorkspace`.** `features/check-in/check-in-workspace.tsx` and `features/rwr/case-workspace.tsx` differ only in the query param (`job` vs `case`) and a label. Fix: `components/layout/list-detail-workspace.tsx` taking `param` and `label`. Effort S.
- [x] **RC2 · Letterhead query written seven times.** `features/invoices/queries.ts:332` (`letterhead`), `rwr/queries.ts:247` (`branchLetterhead`), `delivery/queries.ts:366` (gate pass), `inventory/purchase-orders/queries.ts:229`, `inspections/queries.ts:228` (`documentIssuer`), `estimates/queries.ts` (`estimatePrintContext`), `job-sheets/queries.ts` (`getJobSheetForPrint`). Each picks slightly different fields (only the invoice one joins city and state). Fix: one `server/documents/letterhead.ts` returning issuer, address and settings; print pages call it. Effort M.
- [x] **RC3 · PO print copies the document layout.** `app/(garage)/inventory/purchase-orders/[id]/print/page.tsx:21-37` repeats the `.cv-doc` CSS and header from `components/documents/document.tsx` as `#po-print`. Fix: use `DocumentSheet`/`DocumentHeader`/`DocumentParties`. Effort S.
- [x] **RC4 · Status tags defined outside `status.ts` (15 maps).** Verbatim copy: `app/(garage)/garage/page.tsx:20` duplicates `GARAGE_STATUS_TAGS`. Duplicated pair: `staff/[id]/page.tsx:20` and `features/staff/staff-table.tsx:15`. Conflicting pair: `SUBSCRIPTION_STATUS_TAGS` in `platform/garages/schemas.ts:39` and `platform/plans/schemas.ts:111`. Stale: `ESTIMATE_STATUS_TAGS` (`estimates/schemas.ts:23`) re-adds `expired`, which `status.ts` already has. Also local: `branches/page.tsx:17`, `platform/approvals/approval-card.tsx:20`, `ADMIN_STATUS_TAG`, `MASTER_STATUS_TAG`, `VEHICLE_STATUS_TAG`, `DELIVERY_STATUS`, `BILL_STATE`, `INVOICE_TAGS`, `RWR_CASE_STATUS`, notification severity. Fix: move all into `src/config/status.ts`. Effort M.
- [x] **RC5 · Active/Inactive badge pairs typed inline** in `admin/garages/[id]/page.tsx:57-58`, `team/page.tsx:63`, `services/page.tsx:44`, `platform/plans/addons-table.tsx:70`, `inventory/suppliers/suppliers-table.tsx:26`. Fix: one `activeState` entry (part of T3/RC4). Effort S.
- [x] **RC6 · Dead code.** `components/layout/planned-screen.tsx` and `components/ui/tooltip.tsx` are imported nowhere. Fix: delete, or keep tooltip if planned. Effort S. **Q**
- Also tracked above: `QueryTabs` and two tab copies (Tb1, Tb2), four chip components (Tb5), two bar lists (C3), two `toCsv` (Tl8), ~25 hand-rolled tables (Tl2), local notification empty state (E5).

## Placeholder screens (not built yet)

- [x] No route renders `PlannedScreen`; the component is unused (RC6). Later-release modules have no routes and are hidden from navigation by the `release` field in `src/config/modules.ts`. This is expected.
- Release 2 (expected, not built): Notifications page (`/notifications`), Pick & Drop, Appointments, Leads, Reports, Documents, Campaigns & Reminders, Feedback, Membership, Activity Logs.
- Release 3 (expected, not built): Workshop Monitor, AI & Automation.
- Built in R1 but placeholders inside the screen: garage logo uploads ("Uploads arrive with file storage" on `/garage`), vehicle documents and photos (`/vehicles/[id]` Documents tab). Both wait on file storage.

## Per-page results

✓ means no page-specific issue; shared primitive issues (F1 combobox, F2 textarea, D1/D2 dialogs, Tl3 phone empty states, Tl4 table wrapper) still apply wherever those components appear.

| Route | Status | Notes |
| --- | --- | --- |
| `/` | ✓ | Redirects to sign-in or landing module |
| `/login` | ✓ | Auth layout; title centred by design. Cp1 fallback copy |
| `/set-password` | ✓ | |
| `/no-access` | ✓ | Empty state as page heading |
| `/v/[token]` | ✓ | Public; uses the pulsing `Skeleton` (E2) |
| `/design-system` | n/a | Dev only |
| `/overview` | issues | L5 stretched cards, C1 donut motion, C2 chart vs bar list, Tl1 engineer table, L4 |
| `/check-in` | issues | Tb2/Tb3 tabs inside card, D1 RWR dialog |
| `/inspections` | ✓ | |
| `/inspections/[id]` | not checked | No inspection in the seed; D1 RWR dialog in checklist (static) |
| `/inspections/[id]/print` | not checked | No inspection in the seed |
| `/estimates` | ✓ | |
| `/estimates/new` | ✓ | |
| `/estimates/[id]` | ✓ | |
| `/estimates/[id]/edit` | ✓ | F3 24px row buttons |
| `/estimates/[id]/print` | ✓ | Letterhead query copy (RC2) |
| `/job-sheets` | issues | L3 stats before tabs, Tb3 16px gap, Tl7 toolbar |
| `/job-sheets/[id]` | issues | Tb4 sixth tab cut off, Tb3 16px gap, L3, D1 add-line form |
| `/job-sheets/[id]/print` | ✓ | RC2 |
| `/qc` | issues | L3 route tabs below stats |
| `/qc/history` | issues | L3 (same header as `/qc`) |
| `/qc/[id]` | ✓ | |
| `/delivery` | issues | Tb3 16px gap, Tb4 tabs hidden at 375 |
| `/delivery/gate` | ✓ | 48px controls |
| `/delivery/[jobId]` | issues | L2 back link as action, D1 payment dialog |
| `/delivery/[jobId]/gate-pass` | ✓ | RC2 |
| `/rwr` | issues | T2 contrast, Tb2/Tb3 tabs in card, Tb5 chips, E4 empty copy, Cp2, Ty3 |
| `/rwr/report` | ✓ | RC2 |
| `/completed` | ✓ | |
| `/completed/[jobId]` | issues | Tl4 scroll region (axe) |
| `/customers` | ✓ | |
| `/customers/[id]` | issues | L3 stats before tabs, Tl2 13px tables |
| `/vehicles` | ✓ | |
| `/vehicles/new` | ✓ | F1 double border is most visible here; F3 |
| `/vehicles/[id]` | issues | L2 badge above title, L3, Tl2 |
| `/vehicles/[id]/sticker` | ✓ | |
| `/invoices` | ✓ | |
| `/invoices/new` | ✓ | F3 |
| `/invoices/[id]` | issues | L7 document clipped, D1 issue/void/pay dialogs |
| `/invoices/[id]/edit` | ✓ | Redirects to detail once issued |
| `/invoices/[id]/print` | ✓ | |
| `/payments` | issues | Tb3 16px gap, Tl1 table alignment, L4, L5, D1 collect dialog, Tl8 export |
| `/payments/receipts/[id]` | ✓ | |
| `/inventory` | issues | L6 codes wrap and column clipped, Tl2 |
| `/inventory/parts` | issues | D1 edit and adjust dialogs |
| `/inventory/parts/[id]` | issues | Tl4 (axe), Tl2, D1 adjust dialog |
| `/inventory/purchase-orders` | ✓ | |
| `/inventory/purchase-orders/new` | ✓ | F3 |
| `/inventory/purchase-orders/[id]` | issues | Tl4 (axe) |
| `/inventory/purchase-orders/[id]/edit` | issues | Redirects to detail when not draft; Tl4 |
| `/inventory/purchase-orders/[id]/print` | issues | RC3 duplicate document layout |
| `/inventory/suppliers` | ✓ | |
| `/inventory/suppliers/[id]` | ✓ | |
| `/staff` | issues | RC4 local status colours, D1 staff form |
| `/staff/[id]` | issues | RC4 local status colours |
| `/staff/roles` | issues | L2 back link above title, T3 "System" blue |
| `/staff/roles/[id]` | issues | L2 back link above title, Tl2 |
| `/branches` | issues | L1 title drops 8px, RC4 local status map |
| `/branches/[id]` | issues | Tl2 bays table, D1 bay dialog |
| `/settings` | issues | Tl2 tables, D1 tax rate dialog |
| `/garage` | issues | RC4 verbatim copy of garage status tags |
| `/subscription` | issues | T3 "Popular" colour, Tb6 local segmented |
| `/admin` | ✓ | |
| `/admin/approvals` | issues | T2 contrast, Tb5 chips, D1 |
| `/admin/features` | issues | T2 contrast, D1 |
| `/admin/garages` | ✓ | |
| `/admin/garages/new` | ✓ | F3 |
| `/admin/garages/[id]` | issues | T3/RC5 inline badges, D1 actions menu dialogs |
| `/admin/garages/[id]/services` | issues | Tl2, RC5 |
| `/admin/garages/[id]/subscription` | issues | Tl2, D1, Cp5 |
| `/admin/garages/[id]/team` | issues | Tl2, RC5; reads `roleKey === "garage_admin"` (`team/page.tsx:22`) for a display hint, not access (acceptable) |
| `/admin/garages/[id]/usage` | ✓ | |
| `/admin/master/vehicles` | issues | D1 |
| `/admin/master/vehicles/models` | issues | D1 |
| `/admin/master/vehicles/variants` | issues | D1 |
| `/admin/master/services` | issues | D1 |
| `/admin/master/services/plans` | issues | D1 |
| `/admin/master/services/[id]` | issues | L2 back link above title |
| `/admin/master/locations` | issues | D1 |
| `/admin/master/locations/cities` | issues | D1 |
| `/admin/master/parts` | issues | D1 |
| `/admin/master/parts/brands` | issues | D1 |
| `/admin/plans` | issues | L8 overflow, T3, Cp3, D1 |
| `/admin/plans/access` | ✓ | |
| `/admin/plans/addons` | issues | D1, RC5 |
| `/admin/plans/subscriptions` | issues | T2 contrast, Tb5 chips |
| `/admin/users` | issues | D1 |
| `/admin/settings/branding` | ✓ | |

Totals: 88 page routes; 85 opened (2 skipped for lack of an inspection in the seed, 1 dev-only); 36 with no page-specific issue, 49 with at least one.

## Remaining work by effort

| Effort | Count | Items |
| --- | --- | --- |
| S | 46 | T2–T4, Ty1–Ty3, L1, L2, L4–L8, Tb1–Tb3, Tb6, D2, F1–F3, F5, Tl1, Tl3–Tl5, Tl7, Tl8, C1, C3, C4, E1, E2, E4, E5, Cp1–Cp5, A1, A2, RC1, RC3, RC5, RC6 |
| M | 11 | T1, L3, Tb4, Tb5, D1, F4, Tl2, C2, E3, RC2, RC4 |
| L | 1 | Tl6 |

Quick mechanical fixes (26): T2, Ty1, Ty3, L1, L4, L6, L8, Tb1, Tb3, Tb6, D2, F1, F2, Tl1, Tl3, Tl4, Tl8, C1, E1, E2, E4, Cp1, Cp2, Cp3, Cp4, RC6. D1 is mechanical too, but touches 45 call sites.

## Beyond UI: still open

Carried forward from `docs/plan/roadmap.md`:

- **Providers:** email provider for invites and password reset; SMS/WhatsApp provider for reminders (the gate OTP is shown on screen at issue, not sent); welcome email/WhatsApp to new garages; notifying garages when an approval is decided; outbound notification channels and the `/notifications` page.
- **Storage:** file storage (S3-compatible) for job card photos and files, part images, PO attachments, garage logo and seal uploads, vehicle photo strip at the gate.
- **Documents and money:** server-side PDF (print covers it today), refunds and credit notes, deleting drafts, payment gateway for plan upgrades (R2), branding seal on documents.
- **Data and inventory:** CSV import, server-side part search in pickers, per-garage inspection and QC checklists, "Monitor" items as recommendations, inline vehicle form in Check-In, `use cache` for master-data reads, branch on `activity_log`, Payments branch filter for cross-branch Collect links, sparklines.
- **Console:** support mode (Open Garage) is built; see screens.md 8.1.
- **CI:** push to a git remote so the CI workflow runs (typecheck, lint, tests, E2E, migrations).
- **Pilot:** hosting is live: Vercel and Neon in Singapore since 8 Dec 2026, run as described in `docs/operations/runbook.md`. Onboard one garage and collect feedback.
- **Found during this audit (fixed):** `scripts/demo-data.ts` stopped at step 35 ("H3: work complete", waiting for Cabin Air Filter (Nexon)) when run on the E2E database after the E2E fixtures, so the E2E stack cannot be filled with the full demo set; only 3 visits loaded. Worth making the demo script tolerate existing stock or documenting that it runs on a fresh seed only.
