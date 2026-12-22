import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT, sourceFiles } from "./files";

/*
 * Design system → TabsRow: on a page with tabs, the page's buttons sit on the tab row, never on
 * a row of their own under the title bar (PageHeader's `actions`), which costs a whole line of
 * white space. A page whose tabs live further down (inside a card, say) can opt out with
 * "// tabs-row: <reason>".
 */

const TAB_BAR = /<(TabsList|RouteTabs|SectionTabs|QueryTabs|PageTabs|QcOverview)\b|\bsectionTabs=/;

/** The PageHeader element's source, braces balanced, or null when the file has none. */
function pageHeader(src: string): string | null {
  const start = src.indexOf("<PageHeader");
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (depth === 0 && src.startsWith("/>", i)) return src.slice(start, i + 2);
  }
  return null;
}

export function headerActionsBesideTabs(src: string): boolean {
  if (/\/\/ tabs-row:/.test(src)) return false;
  const header = pageHeader(src);
  return Boolean(header && /\bactions=/.test(header) && TAB_BAR.test(src));
}

/** A page with tabs whose table filters sit below in the card instead of on the tab row. */
export function filtersOffTabRow(src: string): boolean {
  if (/\/\/ tabs-row:/.test(src)) return false;
  return TAB_BAR.test(src) && /<TableToolbar(?![^>]*\binline\b)/.test(src);
}

/**
 * Primary tabs go through PageTabs (underline tabs + buttons, joined under the top bar). A page
 * drawing RouteTabs or SectionTabs itself would skip that look; secondary rows pass
 * variant="segmented" (or use QueryTabs).
 */
export function primaryTabsOutsidePageTabs(src: string): boolean {
  if (/\/\/ tabs-row:/.test(src)) return false;
  return /<SectionTabs\b/.test(src) || /<RouteTabs\b(?![^>]*variant="segmented")/.test(src);
}

/**
 * A page's first tabs are always PageTabs: a page with secondary tabs (QueryTabs, in-page Tabs)
 * or a FilterChips row must also have PageTabs above them, so every page opens on the same bar.
 */
export function firstTabsNotPageTabs(src: string): boolean {
  if (/\/\/ tabs-row:/.test(src) || !/<PageHeader\b/.test(src)) return false;
  const hasTabs = /<(QueryTabs|TabsList)\b/.test(src);
  return hasTabs && !/<(PageTabs|QcOverview|PlansHeader|SettingsTabs|PaymentsTabs)\b/.test(src);
}

describe("tabs row guardrail", () => {
  it("flags header actions on a page with tabs, and accepts actions in a TabsRow", () => {
    expect(headerActionsBesideTabs(`<PageHeader title="Invoices" actions={<Button />} />\n<SectionTabs entry="billing" />`)).toBe(true);
    expect(headerActionsBesideTabs(`<PageHeader title="Invoices" />\n<TabsRow actions={<Button />}><SectionTabs entry="billing" className="mb-0" /></TabsRow>`)).toBe(false);
    expect(headerActionsBesideTabs(`<PageHeader title="Parts" actions={<Button />} />\n<Table />`)).toBe(false);
  });

  it("flags a card toolbar on a page with tabs, and accepts an inline one", () => {
    expect(filtersOffTabRow(`<SectionTabs entry="billing" />\n<Card><TableToolbar placeholder="x" /></Card>`)).toBe(true);
    expect(filtersOffTabRow(`<TabsRow filters={<TableToolbar inline placeholder="x" />}><SectionTabs entry="billing" className="mb-0" /></TabsRow>`)).toBe(false);
    expect(filtersOffTabRow(`<PageHeader title="Staff" />\n<Card><TableToolbar placeholder="x" /></Card>`)).toBe(false);
  });

  it("every page with tabs puts its filters on the tab row", () => {
    const offenders = sourceFiles()
      .filter((f) => f.endsWith(".tsx"))
      .filter((f) => filtersOffTabRow(readFileSync(f, "utf8")))
      .map((f) => path.relative(ROOT, f));
    expect(offenders, "Move these TableToolbars into the TabsRow `filters` slot as <TableToolbar inline> (docs/design/design-system.md → TabsRow):").toEqual([]);
  });

  it("flags primary tabs drawn without PageTabs", () => {
    expect(primaryTabsOutsidePageTabs(`<TabsRow><SectionTabs entry="billing" className="mb-0" /></TabsRow>`)).toBe(true);
    expect(primaryTabsOutsidePageTabs(`<RouteTabs label="Plans" tabs={TABS} />`)).toBe(true);
    expect(primaryTabsOutsidePageTabs(`<PageTabs section="billing" access={a} label="Payments" />`)).toBe(false);
    expect(primaryTabsOutsidePageTabs(`<RouteTabs label="QC" tabs={QC_TABS} variant="segmented" />`)).toBe(false);
  });

  it("flags a page whose first tabs aren't PageTabs", () => {
    expect(firstTabsNotPageTabs(`<PageHeader title="Overview" />\n<QueryTabs param="tab" />`)).toBe(true);
    expect(firstTabsNotPageTabs(`<PageHeader title="Job Cards" />\n<PageTabs section="service_order" />\n<QueryTabs param="tab" />`)).toBe(false);
    expect(firstTabsNotPageTabs(`<PageHeader title="Staff" />\n<Table />`)).toBe(false);
  });

  it("every page's first tabs are PageTabs", () => {
    const offenders = sourceFiles()
      .filter((f) => f.endsWith(".tsx"))
      .filter((f) => firstTabsNotPageTabs(readFileSync(f, "utf8")))
      .map((f) => path.relative(ROOT, f));
    expect(offenders, "Put PageTabs (primary tabs) first on these pages; secondary tabs go below the stat cards:").toEqual([]);
  });

  it("every page draws its primary tabs with PageTabs", () => {
    const offenders = sourceFiles()
      .filter((f) => f.endsWith(".tsx") && !f.includes(`${path.sep}components${path.sep}layout${path.sep}`))
      .filter((f) => primaryTabsOutsidePageTabs(readFileSync(f, "utf8")))
      .map((f) => path.relative(ROOT, f));
    expect(offenders, "Use <PageTabs section=… | tabs=… actions={…} /> for primary tabs (docs/design/design-system.md → Tabs):").toEqual([]);
  });

  it("every page with tabs puts its buttons on the tab row", () => {
    const offenders = sourceFiles()
      .filter((f) => f.endsWith(".tsx"))
      .filter((f) => headerActionsBesideTabs(readFileSync(f, "utf8")))
      .map((f) => path.relative(ROOT, f));
    expect(offenders, "Move these PageHeader actions into a TabsRow beside the tabs (docs/design/design-system.md → TabsRow):").toEqual([]);
  });
});
