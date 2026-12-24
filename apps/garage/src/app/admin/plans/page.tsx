import type { Metadata } from "next";
import Link from "next/link";
import { Layers, Plus } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Button } from "@bms-carvolf/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { formatINR, formatNumber } from "@bms-carvolf/utils/format";
import { requirePlatform } from "@bms-carvolf/core/server/auth/session";
import { PlanDialogHost } from "@/features/platform/plans/plan-dialog";
import { PlanRowMenu } from "@/features/platform/plans/plan-row-menu";
import { PlansHeader } from "@/features/platform/plans/plans-nav";
import { listAddons, listPlans } from "@bms-carvolf/core/features/platform/plans/queries";
import { offersCycle } from "@bms-carvolf/core/features/subscription/rules";
import { CycleLabel } from "@/features/subscription/cycle-label";
import { activeState, planBadge, visibilityState } from "@bms-carvolf/core/config/status";

export const metadata: Metadata = { title: "Plans" };

const price = (paise: number | null) => (paise == null ? <span className="text-muted-foreground">Contact sales</span> : formatINR(paise / 100));
const notOffered = <span className="text-muted-foreground">Not offered</span>;
const limit = (n: number | null) => (n == null ? <span className="text-muted-foreground">Unlimited</span> : formatNumber(n));

export default async function PlansPage({ searchParams }: PageProps<"/admin/plans">) {
  const ctx = await requirePlatform("plans");
  const canEdit = ctx.platform.role === "super_admin";
  const sp = await searchParams;
  const [plans, addons] = await Promise.all([listPlans(), canEdit ? listAddons() : Promise.resolve([])]);
  const edit = canEdit && typeof sp.edit === "string" ? sp.edit : null;
  const editing = edit && edit !== "new" ? (plans.find((p) => p.id === edit) ?? null) : null;
  // Infinite plans are always listed last, so their order doesn't push a new plan's up.
  const nextSortOrder = Math.min(99, plans.filter((p) => p.billingCycle !== "infinite").reduce((m, p) => Math.max(m, p.sortOrder + 1), 0));

  return (
    <>
      <PlansHeader
        canEdit={canEdit}
        description="What each plan costs and allows."
        actions={
          canEdit ? (
            <Button asChild><Link href="/admin/plans?edit=new" scroll={false}><Plus />Create Plan</Link></Button>
          ) : undefined
        }
      />
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        {plans.length === 0 ? (
          <EmptyState
            icon={Layers}
            title="No plans yet"
            description="Create the first plan so garages can be onboarded onto it."
            action={
              canEdit ? (
                <Button variant="outline" asChild><Link href="/admin/plans?edit=new" scroll={false}>Create Plan</Link></Button>
              ) : undefined
            }
          />
        ) : (
          <Table label="Plans">
            <TableHeader>
              <TableRow>
                <TableHead>Plan</TableHead>
                <TableHead className="text-right">Monthly</TableHead>
                <TableHead className="text-right">Yearly (Per Month)</TableHead>
                <TableHead className="text-right">Branches</TableHead>
                <TableHead className="text-right">Staff</TableHead>
                <TableHead className="text-right">Vehicles / Month</TableHead>
                <TableHead className="text-right">Trial</TableHead>
                <TableHead className="text-right">Live Garages</TableHead>
                <TableHead>Visibility</TableHead>
                {canEdit && (
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {plans.map((p) => (
                <TableRow key={p.id}>
                  <TableCell>
                    <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {p.name}
                      {p.billingCycle === "infinite" && <StatusBadge tone={planBadge.infinite.color}><CycleLabel cycle="infinite" /></StatusBadge>}
                      {p.isPopular && <StatusBadge tone={planBadge.popular.color}>{planBadge.popular.label}</StatusBadge>}
                    </span>
                    <span className="block font-mono text-xs text-muted-foreground">{p.code}</span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums whitespace-nowrap">{offersCycle(p, "monthly") ? price(p.priceMonthly) : notOffered}</TableCell>
                  <TableCell className="text-right tabular-nums whitespace-nowrap">{offersCycle(p, "yearly") ? price(p.priceYearly) : notOffered}</TableCell>
                  <TableCell className="text-right tabular-nums">{limit(p.maxBranches)}</TableCell>
                  <TableCell className="text-right tabular-nums">{limit(p.maxStaff)}</TableCell>
                  <TableCell className="text-right tabular-nums">{limit(p.maxVehiclesPerMonth)}</TableCell>
                  <TableCell className="text-right tabular-nums whitespace-nowrap">{p.trialDays ? `${p.trialDays} days` : "None"}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatNumber(p.liveGarages)}</TableCell>
                  <TableCell>
                    {p.isActive ? (
                      <StatusBadge tone={visibilityState[p.isPublic ? "public" : "hidden"].color}>{visibilityState[p.isPublic ? "public" : "hidden"].label}</StatusBadge>
                    ) : (
                      <StatusBadge tone={activeState.inactive.color}>{activeState.inactive.label}</StatusBadge>
                    )}
                  </TableCell>
                  {canEdit && (
                    <TableCell className="py-1.5 text-right">
                      <PlanRowMenu planId={p.id} planName={p.name} liveGarages={p.liveGarages} everUsed={p.everUsed} />
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
      <PlanDialogHost edit={edit} plan={editing} nextSortOrder={nextSortOrder} addons={addons.map(({ id, name, unit, price, isActive }) => ({ id, name, unit, price, isActive }))} />
    </>
  );
}
