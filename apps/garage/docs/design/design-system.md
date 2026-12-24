# CarVolf UI on Ghost-UI

The design system for CarVolf Garage is **[Ghost-UI](https://github.com/XCarVolf/Ghost-UI)**: Radix UI components on Tailwind v4, themed with the Ghost-UI tokens. Two CarVolf choices sit on top of it:

- **CarVolf identity:** the logo, `#1C70D4` blue as the one brand colour, and the matte-black sidebar carrying the white wordmark, with the page on a surface with 20px corners beside it.
- **CarVolf corners and strokes:** 16px cards, sheets and dialogs; 6px for every component inside them (buttons, fields, selects, menus, badges, tabs); 0.6px strokes. Ghost-UI's rule against pill shapes still applies.

| Where | What |
| --- | --- |
| `packages/design-tokens/colors.css` | Ghost-UI palette, light and `[data-theme="dark"]`. Source of truth for colour |
| `packages/design-tokens/ghost-ui-style.css` | Slot styles (`.cn-button`, `.cn-card`…) every component uses. Change component styling here |
| `packages/design-tokens/variants.css` | `data-open:`, `data-checked:`… variants and the scroll-fade/shimmer utilities |
| `src/app/globals.css` | Component variables, Tailwind theme (colours, radius, fonts), the CarVolf sidebar, motion, page transitions |
| `packages/ui/src/*` | The 54 Ghost-UI components (Radix), plus CarVolf's charts, `Presence`, `ScrollRegion` and segmented tab helpers |
| `src/components/carvolf/*` | The 29 Ghost-UI domain components (`StatusBadge`, `PlateNumber`, `MetricCard`…) |
| `scripts/check-design-rules.mjs` | `npm run check:design`: no pill shapes, 1px strokes (also run by `tests/guardrails/design-rules.test.ts`) |
| `src/components/brand/logo.tsx` | The only way to render the wordmark |
| `src/config/status.ts` | Domain status → `StatusBadge` tone |
| `packages/utils/src/format.ts` | ₹, number, date and km formatting |

Upstream licence notes for the Radix-based files are in `packages/ui/src/LICENSE.upstream.md`. To take a newer Ghost-UI component, copy it from the Ghost-UI repo into `src/components/ui`, add `"use client"` if it uses hooks or Radix parts, and run `npm run check:design`.

---

## Principles

1. **Blue for one thing.** Everything is grey except the primary action, the current selection and links. If two buttons on a screen are blue, one of them should be `outline`.
2. **Data first.** Screens are mostly tables, forms and lists. Decoration that doesn't help someone read a job card is removed.
3. **Borders first, soft shadows only for overlays.** 0.6px light strokes (`border-border`, `border-input`): `--default-border-width` and `--default-ring-width` in `globals.css` set every `border` and `ring` to 0.6px (one device pixel on 2x screens). Thicker rings only for focus, hover or invalid states. No heavy gradients, no glassmorphism.
4. **No pill shapes.** Rounded rectangles everywhere: avatars, badges, switches, progress bars. Radio buttons are the only circles. `rounded-full` fails `npm run check:design`.
5. **State is never colour alone.** Every coloured state also has a text label or an icon.
6. **Same token everywhere.** Use theme utilities (`bg-card`, `text-muted-foreground`, `bg-success-subtle`), never hex values.
7. **The logo is untouchable.** Use the files in `public/brand` through `<Logo>`; never recolour, redraw, crop or put it on a busy background.

---

## Brand assets

| File | Use |
| --- | --- |
| `public/brand/carvolf-logo.svg` | Dark lettering: login, documents, light backgrounds (`<Logo variant="dark">`) |
| `public/brand/carvolf-logo-white.svg` | White lettering: the sidebar (`<Logo variant="light">`) |
| `public/brand/thank-you-lettering.svg` | Thank-you line on invoices and receipts |
| `public/brand/login-banner.jpg` | Sign-in screen artwork |
| `src/app/icon.png`, `apple-icon.png` | App icon |

Minimum logo width 112px; keep clear space of at least the height of the "GARAGE" line on all sides. The logo's red flag mark belongs to the logo only; Ghost-UI's brand red `#FF1619` (`brand-secondary`) is never used for errors.

---

## Colour

Ghost-UI tokens (`packages/design-tokens/colors.css`), exposed as Tailwind colours by `globals.css`.

| Utility | Light | Dark | Use |
| --- | --- | --- | --- |
| `primary` | `#1C70D4` | `#4C93EA` | Primary button, focus ring, links, chart series 1 |
| `background` | `#F6F8F9` | `#131416` | The page surface behind cards |
| `card` / `popover` | `#FFFFFF` | `#1E1F23` / `#26272C` | Cards, tables, fields, menus, sheets |
| `muted` / `secondary` / `accent` | `#EEF1F4` | `#1A1B1E` | Tab tracks, hover fills, skeletons, inner blocks |
| `foreground` | `#09090B` | `#F4F4F5` | Primary text |
| `text-secondary` | `#363636` | `#D4D4D8` | Strong secondary text |
| `muted-foreground` | `#71717A` | `#A1A1AA` | Secondary text, labels, placeholders, icons at rest |
| `border` | `#ECEDF0` | `#28292F` | Hairlines: cards, dividers, table rows |
| `input` | `#E0E2E7` | `#34353C` | Field and outline-button strokes |
| `destructive` / `error` | `#D34440` | `#F0706C` | Errors and destructive actions |
| `info-subtle` | `#E8F1FC` | `#14284A` | Selected row, highlighted match, chosen chip |

### Sidebar (CarVolf)

Matte black in both themes; it carries the white logo. Tokens live in `globals.css`.

| Utility | Value | Contrast on `#363636` |
| --- | --- | --- |
| `bg-sidebar` | `#363636` (`#1A1A1A` in dark mode) | |
| `text-sidebar-fg` | `#C3CBD6` nav text | 7.39:1 |
| `text-sidebar-fg-strong` | `#F6F8F9` hover, user name | 11.3:1 |
| `text-sidebar-label` | `#A6B3C2` section labels | 5.67:1 |
| `text-sidebar-icon` | `#8D9EB2` | 4.41:1 |
| `bg-sidebar-hover` | `#424242` | |
| `bg-sidebar-active` / `text-sidebar-active-foreground` | `#1C70D4` / white | 4.86:1 |
| focus | white outline (blue on matte is only 2.48:1) | 12.1:1 |

### Status tones

`StatusBadge` (`src/components/carvolf/status-badge.tsx`) with a `tone`; `statusToneClass` / `statusToneText` give the same colours to other elements. The same status always uses the same tone (`src/config/status.ts`).

| Tone | Meaning | Used for |
| --- | --- | --- |
| `success` | Done, healthy | Completed, Paid, Approved, In Stock |
| `info` | Active, in motion | In Progress, Checked In, In Service |
| `pending` | Waiting on a check | Awaiting QC, Quality Check |
| `warning` | Needs attention | Awaiting Parts, Partial, Low Stock, Estimate |
| `error` | Blocked, lost, overdue | RWR, Rejected, Overdue, Out of Stock |
| `neutral` | Inactive, not started, closed | Draft, Paused, Delivered, Cancelled |

### Charts

Series order `--chart-1…5`: blue, success green, pending amber, brand red, neutral grey. Money or counts over time use `TrendChart`: columns with 4px rounded tops, the latest period in blue and earlier ones in `--chart-muted`, the amount above each bar, no gridlines or Y axis. Comparisons across categories use `BarList`; part-to-whole with five or fewer groups uses `DonutChart`. Charts grow in once on load (`useChartMotion()`, `cv-grow-x`) and keep a visually hidden data table.

---

## Typography

**SJ Pro** (self-hosted, `src/app/fonts`, loaded with `next/font/local`, weights 300–700) for all interface text; **Geist Mono** for codes. Tabular figures (`tabular-nums`) for money, counts and dates.

| Classes | Size | Use |
| --- | --- | --- |
| `text-2xl font-semibold` | 24px | Page title (one per page) |
| `text-lg font-semibold` | 18px | Section title, dialog title |
| `text-base font-semibold` | 16px | Card and panel title |
| `text-sm` | 14px | Body, form values, table cells, secondary text |
| `text-sm font-medium` | 14px | Labels, buttons, table headers, nav |
| `text-xs` | 12px | Meta, timestamps, helper and error text |
| `text-xs font-medium` | 12px | Badges, sidebar section labels |
| `tabular-nums` | | Money, quantities, odometer, counters |
| `font-mono` | | Job IDs, part numbers, registration numbers |

---

## Shape, space and depth

### Corner radius

| Utility | Value | Use |
| --- | --- | --- |
| `rounded-[20px]` | 20px | The page surface beside the sidebar and its white top bar; login artwork |
| `rounded-xl` (and `2xl`…`4xl`, capped) | 16px | Cards, panels, sheets, dialogs |
| `rounded-lg` / `rounded-md` | 6px | Every component: buttons, inputs, selects, dropdown lists and their items, badges, avatars, tabs, inner blocks, skeletons |
| `rounded-sm` | 4px | Checkboxes |

Never `rounded-full`: radio buttons are the only circles (`.cn-radio-group-item`).

### Control sizes

40px default (`size="default"`), 32px small (`sm`), 48px large (`lg`) for tablet screens (job card progress, QC, gate). Icon buttons: `icon` 40, `icon-sm` 32, `icon-lg` 48.

### Spacing

8px base (4px micro). **20px is the padding**: inside the page surface and its top bar, inside cards (`Card`; 16px for `size="sm"` stat cards) and at the left and right of table cells, so tables line up with the card edge. **16px is the layout margin**: content padding on every screen size, the gap between page sections (top bar, actions, stat cards, tabs, content), between cards and between form sections. Gaps between form fields 20, between controls 8. Print documents keep their own spacing.

### Elevation

Borders first. `shadow-md` for menus, popovers and comboboxes; `shadow-lg` for dialogs and sheets over a 10% black scrim with a light blur.

### Motion

Ghost-UI overlays animate with `tw-animate-css` on Radix's `data-state` (`data-open:animate-in`, `fade-in-0`, `zoom-in-95`, side slides), 100–200ms ease-out. CarVolf adds, in `globals.css`: `--motion-fast` 120ms (hover and press colour), `--motion-medium` 180ms (tab content), `--motion-slow` 200ms, `--motion-chart` 900ms (charts growing in).

**Mounting overlays.** Never write `{open && <Form open />}`; wrap it: `<Presence open={open}>{(o) => <Form open={o} />}</Presence>` (`packages/ui/src/presence.tsx`) mounts it closed, opens it next frame and unmounts after the exit.

**Page changes.** `PageTransition` wraps every page body in React's `<ViewTransition>`: the old page fades out over 120ms, the new one fades in rising 6px. The sidebar never moves.

**Tabs.** On URL tab bars a white highlight slides to the active tab (`useSegmentedTrack({ pill: true })` plus `segmentedPill`); a clicked sidebar link takes the blue fill at once (`useLinkStatus` in `NavLink`).

**No route loading skeletons.** Don't add `loading.tsx` under `(garage)` or `admin`; React holds a skeleton for at least 300ms. A slow section gets its own `<Suspense>`.

No animation library. Everything collapses under `prefers-reduced-motion`.

---

## Icons

Lucide via `lucide-react`, with a global stroke of 1.5.

- Sizes: 16 inline and in normal buttons, 14 in small (32px) buttons, 18 in the sidebar, 20 in toolbars, 24 standalone, 40 in empty states.
- Colour: `text-muted-foreground` at rest, `text-foreground` when the icon is the content, `text-sidebar-icon` in the sidebar and white on the active nav item.
- Icon-only buttons need an `aria-label`. Use vendors' own marks for WhatsApp, UPI apps and Google. No emoji as icons.

---

## Layout

- **App shell:** 256px matte-black sidebar with the white wordmark, a section label and nav items (blue fill when active). Content sits on the `bg-background` surface with 20px corners, inset 8px from the window; cards on it are white. The surface opens with a white top bar (the page title, see Page header) with the profile menu at its right: initials, name and role (initials only below `md`), opening a menu with Sign Out. From `lg` up the garage name with the active branch under it (console: "Platform Console") sits just left of the profile, before a hairline divider; with two or more branches it opens a Switch Branch menu, with one it is a plain label. Below `lg` the name and the branch switcher stay under the logo in the sidebar, so each shows once. Below `md` the sidebar becomes a 56px dark bar above it.
- **Sign-in:** banner artwork on the left (from `lg`, 20px corners, inset 8px), form on the right under the dark wordmark.
- **Page header:** `text-2xl font-semibold` title, an optional one-line description, and actions on the right (they stay right-aligned when the header wraps), with the primary action last. Both columns are top-aligned and the actions row is pulled up 4px, so a 40px button row centres on the 32px title line and the title never drops.
- **Width:** forms max 720px; tables use the full width; detail pages use a main + 320px side panel grid from `lg`.
- **Breakpoints:** design and test at 375 (phone), 768 (tablet: technicians and the gate) and 1280+ (desk).
- **Touch:** default controls are 40px; tablet screens (job card progress, QC, gate) use `size="large"` (48px).

---

## Components

### Buttons

| Variant | Look | Use |
| --- | --- | --- |
| `default` | Blue fill, white text | One per screen or section: the main forward action |
| `outline` | White, 1px stroke | All other actions (Save as Draft, Export, Print) |
| `secondary` | Grey fill | Rare: emphasis on a highlighted surface |
| `ghost` | Text only, grey hover | Cancel, toolbar and row actions |
| `destructive` | Red tint | Destructive actions (Void Invoice, Delete Part); always behind a confirmation dialog |
| `link` | Blue text | Inline navigation in text or tables |

Sizes: `sm` 32, `default` 40, `lg` 48, and `icon` (40), `icon-sm` (32), `icon-lg` (48). A link styled as a button is `<Button asChild><Link …>…</Link></Button>` (Radix `asChild`, never Base UI's `render`). Show a spinner and keep the label while pending.

### Selects, search and dates

Dropdown lists (select, combobox, dropdown and context menus, command lists) have 8px padding inside the list.

Never use the browser's native `<select>`, date or time inputs; use `src/components/forms/fields.tsx`:

| Need | Component | Notes |
| --- | --- | --- |
| Short fixed list (≤ ~12) | `SelectInput` / `FormSelect` | Themed popup, checkmark on the current value |
| Long or searchable list (states, cities, makes, customers) | `ComboboxInput` / `FormCombobox` | Type to filter, keyboard navigation, clear button |
| Date | `DatePickerInput` / `FormDatePicker` | Calendar with month/year dropdowns, 36px day cells, stores `YYYY-MM-DD` |
| Time | `SelectInput` with 30-minute slots | Shows "9:00 AM", stores `HH:mm` |

List filters use `UrlSelectFilter` (the same themed select, bound to the URL).

### Drawers

Ghost-UI `Sheet`: docked to the right edge, full height, sliding in over a light scrim. 720px wide on desktop for forms (480px for simple panels), the full width on phones. The phone menu slides the same way from the left.

### Tabs

Two tab looks. **Primary tabs** (a page's main sections: `RouteTabs`, `SectionTabs`, the console masters) are underline tabs: plain `text-sm font-medium` labels in `text-muted-foreground`, the active one in primary blue with a 2px blue bar under it that slides from tab to tab, on a hairline that runs the width of the tabs row (`underline*` in `packages/ui/src/segmented.ts`). Primary tabs are always drawn with **`PageTabs`** (`src/components/layout/page-tabs.tsx`): `<PageTabs section="service_order" access={ctx.access} label="Job Cards" actions={…} />`, or `tabs={[…]}` for given tabs (one "Customers" tab is fine). It comes straight after `PageHeader` and joins the top bar with no gap: the same white, edge to edge, a 56px tab line with the buttons vertically centred on it, the hairline moving from under the title to under the tabs (`globals.css`, `[data-page-bar] + [data-tabs-row="primary"]`). Stat cards come after it. A page's first tabs are always `PageTabs`, also for views of one page (`/overview?tab=engineers`, record pages' Overview / History / … tabs as `?tab=`; the first tab is the default) and for a page with only status tabs or filter chips (one primary tab carries its buttons, as on RWR). Never draw `RouteTabs`/`SectionTabs` in a page or put buttons in `PageHeader` `actions` on a page with tabs; `tests/guardrails/tabs-row.test.ts` enforces it. **Secondary tabs** (status views under them: `QueryTabs`, in-page `<Tabs>`, QC Queue/History) keep Ghost-UI's segmented look: a 40px `bg-muted` track (`rounded-lg`, 3px inset) holding `rounded-md` items in `text-sm font-medium`; the active item sits on white with a soft shadow. They always open on their first tab when the URL names none (In Progress, Ready for Delivery, Awaiting Handover), and exports follow the same default. `<Tabs>` is the Ghost-UI component; URL tab bars draw the same with `packages/ui/src/segmented.ts`, where the white highlight slides from tab to tab (`segmentedPill`, see Motion). `<Tabs>` (in-page panels), `RouteTabs` (sections with their own URLs) and `QueryTabs` (`?tab=` views) all use it. Tabs sit under the page title with 16px to what follows (`segmentedGap`, applied by `RouteTabs` and `QueryTabs` themselves, so pages don't add their own margin); optional counts follow the label in `text-muted-foreground`. When a track is wider than its column it scrolls: the active tab is scrolled into view and the edge with more tabs behind it fades (`useSegmentedTrack`, used by all three). Filters are chips, not tabs.

### Filter chips

`FilterChips` (`src/components/data-table/filter-chips.tsx`) binds a short set of values to one query param (`?status=approved`), keeps the other params and resets the page. 32px chips with a 1px stroke; the selected chip has a blue stroke on `bg-info-subtle` with `text-info-text`. Choosing the default value removes the param.

### Page layout

The page title and description form the top bar, each on one line (a description that runs past the bar is cut with "…"; keep descriptions to one short sentence, about 50 characters): `PageHeader` renders them in a white bar running edge to edge across the top of the content surface, with a hairline under it, and keeps their right side clear for the profile menu that `AppShell` pins there. `PageHeader` must therefore be the first thing a page renders. The branch switcher and notifications stay in the sidebar header (phone: dark bar). Order: top bar → page actions (right-aligned, primary action last) → optional summary strip (stat cards, or the job strip on visit pages) → tabs → content, 16px apart. The summary strip stays above the tabs so its numbers remain visible whichever tab is open. When a page has tabs or filter chips right under the top bar, its actions share that row instead of taking their own: `TabsRow` puts the tabs left and the actions (filters first, then buttons) facing them on the right. The primary bar holds tabs and buttons only. In a filters row the search box always comes first and the filters after it (card toolbars too: title, search, filters; since 17 Dec 2026, before which the search was last); filters and secondary tabs share its line whenever it fits, and the filters wrap under the tabs, right-aligned, when it doesn't. Every search box is the same 320px box (shrinking to 192px when a row runs out of room), and Export CSV shows its icon only below 1280px so the line fits more often. Never give such a page a separate actions row: pass no `actions` to `PageHeader` and put the buttons in the `TabsRow` of the first tab bar, even when stat cards sit between the title and the tabs. Don't override `TabsRow`'s wrapping. The table's search and filters are never part of the primary tabs bar: they sit below the stat cards, right above the table, right-aligned on one line (search first, then filters), in a `TabsRow` that also holds the secondary tabs when the page has them (Job Cards, Ready to Deliver, Check-In, RWR) or nothing else (Completed Jobs, Invoices, Inventory): pass them as `filters={<TableToolbar inline …>}` instead of putting the toolbar in the table's card. `tests/guardrails/tabs-row.test.ts` fails the build when a page with tabs gives `PageHeader` its actions or leaves its `TableToolbar` in the card.

**Stat cards** (`StatCard`): label, the figure, one hint line. Figures are `tabular-nums` semibold at 24px, shrinking to 18px in a narrow card so they're never clipped; money drops zero paise (₹2,82,510) while tables and documents always show paise. Stat grids are two per row on phones and all in one row from 1024px (`grid-cols-2 lg:grid-cols-4`), 16px above the tabs. A page that shows stat cards shows at least four (since 24 Dec 2026), each a real figure someone acts on, never a filler; if there aren't four, leave the row out. `tests/guardrails/stat-cards.test.ts` enforces it.

**Codes** (registrations, Job IDs, invoice and WO numbers) are inline `font-mono` spans and never break across lines; put them in a span even inside descriptions.

### Inputs

Ghost-UI `Input`, `Textarea`, `InputGroup`: 40px (48px on tablet screens), `rounded-lg`, 1px `border-input`, 14px text, 3px blue focus ring. Every password input has a show/hide button. In a group the group draws the border. Errors use `aria-invalid`, a red border and one line of `text-xs text-destructive` below, linked with `aria-describedby`. Labels go above the field.

### Unsaved changes

Long forms warn before work is lost: `useUnsavedChanges(dirty)` (`src/components/forms/use-unsaved-changes.ts`). While `dirty` is true, reload, tab close and external links get the browser's own prompt; in-app links and Back/Forward get one themed dialog, "Discard changes?" / "You have unsaved changes on this page." with Keep Editing (secondary, focused) and Discard Changes (`destructive`), and only navigate once confirmed. Pass `formState.isDirty && !pending` (wrap with `open &&` in sheets) and render `unsaved.dialog` once; in a sheet, inside `SheetContent` so it stacks over it.

- Sheets and dialogs: `const close = unsaved.guardOpenChange(onOpenChange)` and use `close` for the `Sheet`'s `onOpenChange` and the Cancel button, so ×, Escape, the scrim and Cancel all ask. After a successful save call the raw `onOpenChange(false)`.
- A save that leaves the page calls `unsaved.markSaved()` before `router.push`; a save that stays calls `form.reset(values)`, so the form is clean again. Programmatic navigation and server-action redirects are never intercepted.
- `confirmDiscard()` resolves true at once when nothing is dirty; use it for any other custom close.
- Skip it for one-field confirm dialogs (reject reason, void reason). A link that must never ask takes `data-unsaved-ignore`.

### Reasons

A field that asks for a reason is always a dropdown of set reasons (since 24 Dec 2026): `ReasonSelect` or `FormReasonSelect` (`src/components/forms/reason-select.tsx`) with a list from `packages/core/src/config/reasons.ts`. Other is added to every list and opens a box to type in.

### Tags

`<StatusBadge tone="success">Paid</StatusBadge>`, a rounded rectangle (never a pill). Always take the tone and label from `status.ts`. Badges are not buttons; filters use chips.

### Tables

- Ghost-UI `Table`: 44px header in `font-medium text-muted-foreground`, `text-sm` rows with `px-5 py-3` cells (the first column lines up with the card's 20px padding), 1px line between rows, `hover:bg-muted/50`.
- Left-align text; right-align numbers and money (`tabular-nums`); use `font-mono` for IDs.
- Customer and vehicle share a cell: name on top, then vehicle and registration in `text-xs text-muted-foreground`.
- Row actions at the end of the row (`ghost` icon buttons or one menu).
- Every table has loading (skeleton rows), empty, no-results-for-filter and error states; lists over about 50 rows paginate on the server with a sticky header.
- `DataTable` for URL-driven lists; the `Table*` primitives (`packages/ui/src/table.tsx`) for small fixed tables. Both carry the same density, so don't hand-roll `<table>` markup.
- Wide tables scroll inside `ScrollRegion`: while the table overflows it is a named region (`aria-label`, from the caption or `label`) that takes keyboard focus. When the table fits, the scroll box is dropped so the `DataTable` header sticks to the top of the page. Cards clip with `overflow: clip` (not `hidden`) so sticky headers work inside them.
- The empty and no-results message renders below the table, outside the scroll box, so it stays on screen at 375px.
- Opening a row: render the primary cell (Job ID, invoice number, name) as a `<Link>` so it has link semantics and opens in a new tab, and pass `onRowClick` for the rest of the row. `DataTable` ignores clicks that start on links, buttons, fields or menus inside the row, so cells don't need `stopPropagation()`.
- CSV export: a list that can be exported gets `ExportCsvButton` (`src/components/data-table/export-button.tsx`) in the page header actions, before the primary action: `outline`, download icon, label "Export CSV". It links to the list's `export` route with the page's search params minus `page`/`size`, so the file matches the search, filters, tab and sort on screen, and renders only with the module's `export` right. The route is a `GET` handler of about 20 lines on `exportCsv` (`src/server/export.ts`; `exportPlatformCsv` for the console), which re-checks the right, rate-limits per user, writes the `export` audit entry and returns a dated `text/csv`. Reuse the list query with `exportListParams` (no pagination, `EXPORT_ROW_LIMIT` rows) and pass the route's context as its `scope`. Columns: what the table shows plus identifiers (document numbers, Job ID); dates ISO in India time, money as rupees with 2 decimals (`paiseToCsv`), status labels from `src/config/status.ts`, phones through `formatMobile`. Never export secrets, tokens or bank account numbers.

### Cards

Ghost-UI `Card`: white, 16px corners, 1px stroke, no shadow, on the `bg-background` surface. A card is one object (a job, a customer, a payment summary). Don't nest cards; use a divider or a `rounded-md bg-muted` block instead.

### Feedback

Inline validation for form errors; toasts only for background results. Destructive actions confirm in a dialog that names the object ("Void invoice INV-2026-0418?"). Empty states: a 40px icon, one sentence, the one next action (`EmptyState`; `size="compact"` gives a 24px icon and 13px text for narrow panels such as the notification feed). Skeletons use `bg-muted` (`Skeleton`, `PageSkeleton`).

### Dialogs

Ghost-UI `Dialog` (and `AlertDialog` for confirmations): centred card, 16px corners, 1px ring, the overlay shadow. Title `text-lg font-semibold`, description `text-sm text-muted-foreground`. Focus moves into the dialog on open; to focus a specific button, use `onOpenAutoFocus` (see `UnsavedChangesDialog`).

### Links and new tabs

People keep their place. A link opens in a **new tab** when it leads to:

- a document: print views (invoice, estimate, inspection, job card, purchase order, gate pass), receipts, the RWR report, QR stickers;
- a record in another section, seen from where the person is working: View Invoice from the delivery dialog, the customer or vehicle on a job, the job card from QC, a purchase order from a part or a job card, an existing customer found while filling a form.

It stays in the **same tab** for the sidebar, page tabs, Back, a list's own rows (open their own detail), Quick Operations, and anything that moves a workflow forward (Start Inspection, Create Job Card, the page a save lands on).

Use `NEW_TAB` from `src/lib/new-tab.ts` on the link (`<Link href={…} {...NEW_TAB}>`), or `openInNewTab(url)` from an event handler (a toast action, a row click that opens another section's record).

---

## Content

- **Tone:** neutral and matter-of-fact. Name the thing and stop.
- **Casing:** Title Case for labels, headings, buttons, tabs and nav; sentence case for descriptions, helper text, errors and toasts.
- **Length:** labels 1–3 words; helper and error text one line.
- **Garage vocabulary:** Job ID, job card, bay, estimate, gate pass, RWR, odometer, GSTIN, HSN/SAC.
- **Numbers:** `formatINR` (₹1,23,456.00), `formatDate` (12 Jan 2027), `formatKm` (42,310 km).
- **User content stays as written** (Hinglish notes and reviews are not rewritten).
- **No emoji**, no exclamation marks except real warnings, no marketing words.

---

## What changed from Ghost-UI

| Change | Why |
| --- | --- |
| Cards, sheets and dialogs 16px, controls 10px (Ghost-UI: 12px / 8px) | Owner's choice: keep the CarVolf corners |
| Matte-black sidebar with the white logo, page on a 20px-cornered surface (Ghost-UI: white sidebar) | CarVolf identity |
| Base UI `Combobox` kept inside Ghost-UI's `combobox.tsx` | Ghost-UI ships it that way |
| Tables wrap in `ScrollRegion` (focusable, labelled while they overflow) | WCAG 2.1.1, axe `scrollable-region-focusable` |
| `SelectInput` renders the chosen label itself instead of Radix `SelectValue` | Radix leaves it empty in server HTML, which caused a hydration mismatch |

---

## Open design decisions

1. **Input boundaries vs WCAG 1.4.11.** Ghost-UI field strokes (`#E0E2E7`) are about 1.3:1; strict AA wants 3:1 for a control's boundary. Fields stay identifiable by label and position. For strict compliance, darken `--border-strong` in `packages/design-tokens/colors.css`.
2. **Favicon.** The app icon is the full wordmark, which is unreadable at 16–32px. A simplified wolf-head mark would work better as a favicon.
3. **Login banner.** The artwork's headline reads "Batter Hands" (likely "Better") and its corner credit says "Powered by Tota Mistri". Supply a corrected export if either is unintended.
4. **White-label garages.** Plan: garage logo on documents and in the sidebar header, with the "Powered by CarVolf" seal below; the app theme stays CarVolf's. Confirm.
5. **Dark mode.** Tokens are ready (`.dark` on `<html>`); no toggle yet.
