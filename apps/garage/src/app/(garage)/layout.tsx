import { Suspense } from "react";
import { AppShell, type NavGroup } from "@/components/layout/app-shell";
import { BranchSwitcher } from "@/components/layout/branch-switcher";
import { GlobalSearch } from "@/components/layout/global-search";
import { GarageSwitcher } from "@/components/layout/garage-switcher";
import { NotificationsBell } from "@/components/layout/notifications-bell";
import { ShellFallback } from "@/components/layout/shell-fallback";
import { NAV_ICONS } from "@bms-carvolf/ui/module-icons";
import { buildNav } from "@bms-carvolf/config/navigation";
import { navModules } from "@bms-carvolf/authorization/access";
import { requireGarage } from "@bms-carvolf/core/server/auth/session";
import { SupportBanner } from "@/features/platform/support/support-ui";
import { LocalBackupAutoSave } from "@/features/backup/local-backup";
import { can } from "@bms-carvolf/authorization/access";
import { backupsEnabled } from "@bms-carvolf/core/env";
import { seesCustomerList } from "@bms-carvolf/core/features/customers/visibility";

// The session is read at request time, so it streams in behind Suspense (Cache Components).
export default function GarageLayout({ children }: LayoutProps<"/">) {
  return (
    <Suspense fallback={<ShellFallback />}>
      <GarageShell>{children}</GarageShell>
    </Suspense>
  );
}

async function GarageShell({ children }: { children: React.ReactNode }) {
  const ctx = await requireGarage();
  // Garage roles don't get the customer list: Vehicles & Customers becomes Vehicles for them.
  const modules = seesCustomerList(ctx) ? navModules(ctx.access) : navModules(ctx.access).filter((m) => m.key !== "customers");
  const groups: NavGroup[] = buildNav(modules, ctx.access.modules).map((section) => ({
    label: section.label,
    items: section.items.map((item) => {
      const Icon = NAV_ICONS[item.icon];
      return { key: item.key, label: item.label, href: item.href, icon: <Icon />, match: item.match };
    }),
  }));

  return (
    <AppShell
      context={ctx.garage.name}
      contextMenu={<GarageSwitcher garageName={ctx.garage.name} branches={ctx.branches} activeId={ctx.branch.id} />}
      groups={groups}
      user={{ name: ctx.user.name, image: ctx.user.image, subtitle: ctx.staff.roleName ?? "Staff", profileHref: "/profile" }}
      switcher={<BranchSwitcher tone="sidebar" branches={ctx.branches} activeId={ctx.branch.id} />}
      notifications={<NotificationsBell tone="sidebar" />}
      search={(tone) => <GlobalSearch tone={tone} />}
      banner={ctx.support ? <SupportBanner garageName={ctx.garage.name} expiresAt={ctx.supportGrant?.expiresAt ?? null} /> : undefined}
    >
      {/* Saves the newest backup to the folder this computer chose (Settings → Backups → This Computer). */}
      {backupsEnabled() && !ctx.support && can(ctx.access, "settings", "export") && <LocalBackupAutoSave garageId={ctx.garage.id} />}
      {children}
    </AppShell>
  );
}
