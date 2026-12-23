import { PageTabs } from "@/components/layout/page-tabs";
import type { PlatformArea } from "@bms-carvolf/config/modules";
import { requirePlatform } from "@bms-carvolf/core/server/auth/session";

type MasterTab = { area: PlatformArea; href: string; label: string };

/** Master DB: one sidebar entry, one tab per master (src/app/admin/layout.tsx). */
export const MASTER_TABS: MasterTab[] = [
  { area: "service_master", href: "/admin/master/services", label: "Service Master" },
  { area: "vehicle_master", href: "/admin/master/vehicles", label: "Vehicle Master" },
  { area: "locations", href: "/admin/master/locations", label: "Location Master" },
  { area: "service_master", href: "/admin/master/facilities", label: "Facility Master" },
  { area: "insurers", href: "/admin/master/insurers", label: "Insurers" },
];

/**
 * Inventory Master: its own sidebar entry below Master DB, one tab per parts/inventory
 * master (/admin/master/parts, /admin/master/inventory); the sidebar's longest-match rule lights
 * this entry, not Master DB.
 */
export const PART_INVENTORY_TABS: MasterTab[] = [
  { area: "parts_master", href: "/admin/master/parts", label: "Parts Master" },
  { area: "parts_master", href: "/admin/master/inventory", label: "Inventory Master" },
];

export const MASTER_AREAS = [...new Set([...MASTER_TABS, ...PART_INVENTORY_TABS].map((t) => t.area))];

async function visibleTabs(tabs: MasterTab[]) {
  const ctx = await requirePlatform();
  return tabs.filter((t) => ctx.platform.areas.includes(t.area));
}

/** The Master DB tab row with the page's primary action on the right. */
export async function MasterTabs({ actions }: { actions?: React.ReactNode }) {
  return <PageTabs tabs={await visibleTabs(MASTER_TABS)} label="Master DB" actions={actions} matchSubpages />;
}

/** The Inventory Master tab row with the page's primary action on the right. */
export async function PartInventoryTabs({ actions }: { actions?: React.ReactNode }) {
  return <PageTabs tabs={await visibleTabs(PART_INVENTORY_TABS)} label="Inventory Master" actions={actions} matchSubpages />;
}
