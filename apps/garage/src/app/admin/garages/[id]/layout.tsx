import { notFound } from "next/navigation";
import { PageTabs } from "@/components/layout/page-tabs";
import { PageHeader } from "@/components/layout/page-header";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { GarageActionsMenu } from "@/features/platform/garages/garage-actions";
import { getGarageHeader, plansForConsole } from "@bms-carvolf/core/features/platform/garages/queries";
import { requirePlatform } from "@bms-carvolf/core/server/auth/session";
import { OpenGarageButton } from "@/features/platform/support/support-ui";
import { CycleLabel } from "@/features/subscription/cycle-label";
import { garageStatus } from "@bms-carvolf/core/config/status";

/**
 * Support view of one garage. R1 has no "open as the garage" (impersonation); CarVolf staff
 * read everything here and act through the audited console actions.
 */
export default async function GarageDetailLayout({ children, params }: LayoutProps<"/admin/garages/[id]">) {
  const { id } = await params;
  const [ctx, g, plans] = await Promise.all([requirePlatform("garages"), getGarageHeader(id), plansForConsole()]);
  if (!g) notFound();
  const tag = garageStatus[g.status];
  const base = `/admin/garages/${g.id}`;
  return (
    <>
      <PageHeader back="/admin/garages"
        title={g.name}
        description={
          <>
            {g.code} · {g.planName ?? "No live plan"}
            {g.planName && g.cycle && (
              <>
                {" · "}
                <CycleLabel cycle={g.cycle} />
              </>
            )}
          </>
        }
      />
      <PageTabs
        label="Garage sections"
        tabs={[
          { href: base, label: "Overview" },
          { href: `${base}/subscription`, label: "Subscription" },
          { href: `${base}/usage`, label: "Usage" },
          { href: `${base}/services`, label: "Services" },
          { href: `${base}/team`, label: "Team" },
          ...(ctx.platform.areas.includes("features") ? [{ href: `${base}/products`, label: "Product Lines" }] : []),
        ]}
        actions={
          <>
            <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>
            <GarageActionsMenu
              garage={{ id: g.id, name: g.name, code: g.code, status: g.status, planId: g.planId, cycle: g.cycle }}
              plans={plans}
              superAdmin={ctx.platform.role === "super_admin"}
              variant="header"
            />
            {ctx.platform.role === "super_admin" && <OpenGarageButton garageId={g.id} garageName={g.name} />}
          </>
        }
      />
      {children}
    </>
  );
}
