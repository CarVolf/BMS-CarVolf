import { redirect } from "next/navigation";
import { requirePlatform } from "@/server/auth/session";
import { SETTINGS_TABS } from "@/features/platform/settings/settings-tabs";

/** /admin/settings opens the first settings tab this admin can open. */
export default async function SettingsPage() {
  const ctx = await requirePlatform();
  const first = SETTINGS_TABS.find((t) => ctx.platform.areas.includes(t.area));
  redirect(first?.href ?? "/admin");
}
