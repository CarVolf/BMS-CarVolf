import { PageTabs } from "@/components/layout/page-tabs";
import type { PlatformArea } from "@bms-carvolf/config/modules";
import { requirePlatform } from "@bms-carvolf/core/server/auth/session";

type SettingsTab = { area: PlatformArea; href: string; label: string };

/** Settings: one sidebar entry, one tab per platform setting (src/app/admin/layout.tsx). */
export const SETTINGS_TABS: SettingsTab[] = [{ area: "branding", href: "/admin/settings/branding", label: "Platform Branding" }];

/** The Settings tab row, limited to the tabs this admin can open. */
export async function SettingsTabs({ actions }: { actions?: React.ReactNode }) {
  const ctx = await requirePlatform();
  const tabs = SETTINGS_TABS.filter((t) => ctx.platform.areas.includes(t.area));
  return <PageTabs tabs={tabs} label="Settings" actions={actions} matchSubpages />;
}
