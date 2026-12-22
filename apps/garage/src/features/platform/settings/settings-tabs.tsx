import { PageTabs } from "@/components/layout/page-tabs";
import type { PlatformArea } from "@bms-carvolf/config/modules";
import { requirePlatform, type PlatformContext } from "@bms-carvolf/core/server/auth/session";

/** `area`: open to Admins with that console area. Without one, the tab is for Super Admins only. */
type SettingsTab = { area?: PlatformArea; href: string; label: string };

/** Settings: one sidebar entry, one tab per group of platform settings (src/app/admin/layout.tsx). */
const SETTINGS_TABS: SettingsTab[] = [
  { href: "/admin/settings", label: "Console Settings" },
  { area: "branding", href: "/admin/settings/branding", label: "Platform Branding" },
  { href: "/admin/settings/receiving-account", label: "Receiving Account" },
];

/** The Settings tabs this admin can open. The first one is where the sidebar entry leads. */
export function settingsTabsFor(platform: PlatformContext["platform"]): SettingsTab[] {
  return SETTINGS_TABS.filter((t) => platform.role === "super_admin" || (t.area && platform.areas.includes(t.area)));
}

/** The Settings tab row, limited to the tabs this admin can open. */
export async function SettingsTabs() {
  const ctx = await requirePlatform();
  return <PageTabs tabs={settingsTabsFor(ctx.platform)} label="Settings" />;
}
