import { sectionTabs, type NavEntryKey } from "@bms-carvolf/config/navigation";
import { visibleModules, type Access } from "@bms-carvolf/authorization/access";
import { RouteTabs } from "./route-tabs";

/**
 * Tabs across the pages one sidebar entry covers (Job Cards: Check-In to Completed),
 * limited to the pages this person can open. Renders nothing when only one is open to them.
 * Goes under the page title, like every other tab row.
 */
export function SectionTabs({ entry, access, label, className }: { entry: NavEntryKey; access: Access; label: string; className?: string }) {
  const tabs = sectionTabs(entry, visibleModules(access), access.modules);
  if (tabs.length < 2) return null;
  return <RouteTabs label={label} tabs={tabs} className={className} />;
}
