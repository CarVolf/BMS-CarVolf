import { Suspense } from "react";
import { BookUser, Boxes, Building2, CircleGauge, ClipboardCheck, Database, IndianRupee, Layers, Mail, Settings, ToggleRight, UserCog } from "lucide-react";
import { AppShell, type NavGroup } from "@/components/layout/app-shell";
import { ShellFallback } from "@/components/layout/shell-fallback";
import { PLATFORM_AREAS, type PlatformArea } from "@bms-carvolf/config/modules";
import { requirePlatform } from "@bms-carvolf/core/server/auth/session";
import { directoryEnabled } from "@bms-carvolf/core/env";
import { MASTER_TABS, PART_INVENTORY_TABS } from "@/features/platform/masters/master-tabs";
import { orderPlatformItems } from "@/features/platform/platform-menu";
import { settingsTabsFor } from "@/features/platform/settings/settings-tabs";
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
  // Vehicles & Customers (every garage's, /admin/directory), first in its group: Super Admins only, and only while switched on.
  if (ctx.platform.role === "super_admin" && directoryEnabled()) {
    const garagesGroup = groups.find((g) => g.label === "Garages");
    garagesGroup?.items.unshift({ key: "directory", label: "Vehicles & Customers", href: "/admin/directory", icon: <BookUser /> });
  }
  // Platform: Payments, Emails, then always Admin Users second last and Settings last (orderPlatformItems).
  // Payments and Emails: Super Admins only. Settings: anyone who can open one of its tabs.
  const platformGroup = groups.find((g) => g.label === "Platform")!;
  if (ctx.platform.role === "super_admin") {
    platformGroup.items.push(
      { key: "platform_payments", label: "Payments", href: "/admin/payments", icon: <IndianRupee /> },
      { key: "owner_emails", label: "Emails", href: "/admin/emails", icon: <Mail /> },
    );
  }
  const settings = settingsTabsFor(ctx.platform);
  if (settings.length) platformGroup.items.push({ key: "console_settings", label: "Settings", href: settings[0]!.href, icon: <Settings />, match: ["/admin/settings"] });
  platformGroup.items = orderPlatformItems(platformGroup.items);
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
