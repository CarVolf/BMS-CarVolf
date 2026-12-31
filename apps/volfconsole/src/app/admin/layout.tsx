import { Suspense } from "react";
import { Boxes, Building2, CircleGauge, ClipboardCheck, Database, Layers, Settings, ToggleRight, UserCog } from "lucide-react";
import { AppShell, type NavGroup } from "@/components/layout/app-shell";
import { ShellFallback } from "@/components/layout/shell-fallback";
import { PLATFORM_AREAS, type PlatformArea } from "@bms-carvolf/config/modules";
import { requirePlatform } from "@/server/auth/session";
import { MASTER_TABS, PART_INVENTORY_TABS } from "@/features/platform/masters/master-tabs";
import { SETTINGS_TABS } from "@/features/platform/settings/settings-tabs";
import { SuperAdminProvider } from "@/features/platform/console-role";

const ICONS: Partial<Record<PlatformArea, React.ReactNode>> = {
  garages: <Building2 />,
  approvals: <ClipboardCheck />,
  plans: <Layers />,
  features: <ToggleRight />,
  admins: <UserCog />,
};
const GROUPS: { label: string; areas: PlatformArea[] }[] = [
  { label: "Garages", areas: ["garages", "approvals", "plans", "features"] },
  { label: "Platform", areas: ["admins"] },
];

export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  return (
    <Suspense fallback={<ShellFallback />}>
      <ConsoleShell>{children}</ConsoleShell>
    </Suspense>
  );
}

async function ConsoleShell({ children }: { children: React.ReactNode }) {
  const ctx = await requirePlatform();
  const groups: NavGroup[] = [
    { label: "Console", items: [{ key: "home", label: "Overview", href: "/admin", icon: <CircleGauge /> }] },
    ...GROUPS.map((g) => ({
      label: g.label,
      items: PLATFORM_AREAS.filter((a) => g.areas.includes(a.key) && ctx.platform.areas.includes(a.key)).map((a) => ({
        key: a.key,
        label: a.label,
        href: a.href,
        icon: ICONS[a.key],
      })),
    })),
  ];
  // Settings: one entry under Platform for the platform settings, which open as tabs (SettingsTabs).
  const settings = SETTINGS_TABS.filter((t) => ctx.platform.areas.includes(t.area));
  if (settings.length) {
    groups.find((g) => g.label === "Platform")!.items.push({ key: "settings", label: "Settings", href: settings[0]!.href, icon: <Settings />, match: ["/admin/settings"] });
  }
  // Master DB: one entry for the masters, which open as tabs (MasterTabs).
  // Inventory Master sits below it; its pages live under /admin/master/parts and
  // /admin/master/inventory, and the longer match wins over Master DB's "/admin/master".
  const masters = MASTER_TABS.filter((t) => ctx.platform.areas.includes(t.area));
  const partInventory = PART_INVENTORY_TABS.filter((t) => ctx.platform.areas.includes(t.area));
  const masterItems: NavGroup["items"] = [];
  if (masters.length) {
    masterItems.push({ key: "master_db", label: "Master DB", href: masters[0]!.href, icon: <Database />, match: ["/admin/master"] });
  }
  if (partInventory.length) {
    masterItems.push({
      key: "part_inventory_master",
      label: "Inventory Master",
      href: partInventory[0]!.href,
      icon: <Boxes />,
      match: ["/admin/master/parts", "/admin/master/inventory"],
    });
  }
  if (masterItems.length) groups.splice(2, 0, { label: "Master Data", items: masterItems });
  const visible = groups.filter((g) => g.items.length > 0);

  return (
    <AppShell
      context="Platform Console"
      groups={visible}
      user={{ name: ctx.user.name, image: ctx.user.image, subtitle: ctx.platform.role === "super_admin" ? "Super Admin" : "Admin", profileHref: "/admin/profile" }}
    >
      <SuperAdminProvider value={ctx.platform.role === "super_admin"}>{children}</SuperAdminProvider>
    </AppShell>
  );
}
