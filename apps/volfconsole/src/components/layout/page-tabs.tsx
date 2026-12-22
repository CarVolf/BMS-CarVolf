import { sectionTabs, type NavEntryKey } from "@bms-carvolf/config/navigation";
import { visibleModules, type Access } from "@bms-carvolf/authorization/access";
import { RouteTabs } from "./route-tabs";
import { TabsRow } from "./tabs-row";

type Tab = { href: string; label: string };

/**
 * The page's primary tabs bar: underline tabs with the page's buttons, straight under
 * `PageHeader`, joined to the top bar with no gap. Filters and search are never part of it: they
 * sit below the stat cards, right above the table, in a `TabsRow` (with the secondary tabs when
 * the page has them). Use it on every page that has primary tabs, in place of a `PageHeader` `actions` row:
 *
 *   <PageHeader title="Job Cards" description="…" />
 *   <PageTabs section="service_order" access={ctx.access} label="Job Cards" actions={<Button>…</Button>} />
 *
 * Tabs come from a sidebar section (`section`, limited to what this person can open; hidden when
 * only one is open) or are given (`tabs`, e.g. one "Customers" tab). Buttons are vertically centred
 * on the 56px tab line. Secondary (status) tabs stay a plain `TabsRow` with `QueryTabs` further
 * down, above the table.
 */
export function PageTabs({
  label,
  actions,
  className,
  matchSubpages,
  ...source
}: {
  label: string;
  actions?: React.ReactNode;
  className?: string;
  matchSubpages?: boolean;
} & ({ section: NavEntryKey; access: Access; tabs?: never } | { tabs: Tab[]; section?: never; access?: never })) {
  const tabs = source.section ? sectionTabs(source.section, visibleModules(source.access), source.access.modules) : source.tabs;
  // A section someone can open only one page of shows no tab bar, just the buttons.
  const show = source.section ? tabs.length >= 2 : tabs.length > 0;
  if (!show && !actions) return null;
  return (
    <TabsRow variant="primary" actions={actions} className={className}>
      {show && <RouteTabs label={label} tabs={tabs} className="mb-0" matchSubpages={matchSubpages} />}
    </TabsRow>
  );
}
