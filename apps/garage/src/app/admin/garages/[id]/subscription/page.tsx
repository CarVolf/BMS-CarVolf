import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { DetailList } from "@/components/layout/detail-list";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { getGarageHeader, getGarageSubscription, plansForConsole } from "@bms-carvolf/core/features/platform/garages/queries";
import { SubscriptionActions } from "@/features/platform/garages/subscription-actions";
import { daysUntil, neverEnds, NO_EXPIRY } from "@bms-carvolf/core/features/subscription/rules";
import { CycleLabel } from "@/features/subscription/cycle-label";
import { formatDate, formatINR } from "@bms-carvolf/utils/format";
import { subscriptionStatus } from "@bms-carvolf/core/config/status";

export const metadata: Metadata = { title: "Garage Subscription" };

const endDate = (end: Date) => (neverEnds(end) ? NO_EXPIRY : formatDate(end));
const price = (paise: number | null) => (paise == null ? "Custom" : formatINR(paise / 100));

export default async function GarageSubscriptionPage({ params }: PageProps<"/admin/garages/[id]/subscription">) {
  const { id } = await params;
  await connection(); // days left in the trial are relative to today
  const [g, { live, history }, plans] = await Promise.all([getGarageHeader(id), getGarageSubscription(id), plansForConsole()]);
  if (!g) notFound();
  const daysLeft = live?.trialEndsAt ? daysUntil(live.trialEndsAt) : null;

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Current Plan</CardTitle>
          <CardAction>
            <SubscriptionActions
              garage={{ id: g.id, name: g.name }}
              plans={plans}
              live={live ? { planId: live.planId, planName: live.planName, cycle: live.cycle, status: live.status } : null}
            />
          </CardAction>
        </CardHeader>
        <CardContent>
          {live ? (
            <DetailList
              columns={3}
              items={[
                ["Plan", live.planName],
                ["Cycle", <CycleLabel key="c" cycle={live.cycle} />],
                ["Status", <StatusBadge key="s" tone={subscriptionStatus[live.status]!.color}>{subscriptionStatus[live.status]!.label}</StatusBadge>],
                ["Period", `${formatDate(live.currentPeriodStart)} – ${endDate(live.currentPeriodEnd)}`],
                ["Price This Period", <span key="p" className="tabular-nums">{price(live.price)}</span>],
                ["Trial Ends", live.trialEndsAt ? `${formatDate(live.trialEndsAt)}${daysLeft != null ? (daysLeft > 0 ? ` · ${daysLeft} days left` : " · ended") : ""}` : null],
              ]}
            />
          ) : (
            <p className="text-sm text-muted-foreground">No live plan. The garage has only Overview, Profile, Settings and Plan Details until a plan starts.</p>
          )}
          <p className="mt-4 text-xs text-muted-foreground">Collect payment outside CarVolf, then change the plan here.</p>
        </CardContent>
      </Card>

      <Card className="gap-0 py-0">
        <CardHeader className="py-4">
          <CardTitle>History</CardTitle>
        </CardHeader>
        <Table label="Subscription history">
          <TableHeader>
            <TableRow className="border-t">
              <TableHead>Plan</TableHead>
              <TableHead>Cycle</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>From</TableHead>
              <TableHead>To</TableHead>
              <TableHead className="text-right">Price</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {history.map((h) => {
              const tag = subscriptionStatus[h.status]!;
              return (
                <TableRow key={h.id}>
                  <TableCell>{h.planName}</TableCell>
                  <TableCell><CycleLabel cycle={h.cycle} /></TableCell>
                  <TableCell>
                    <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{formatDate(h.start)}</TableCell>
                  <TableCell className="whitespace-nowrap">{h.cancelledAt ? `Cancelled ${formatDate(h.cancelledAt)}` : endDate(h.end)}</TableCell>
                  <TableCell className="text-right tabular-nums whitespace-nowrap">{price(h.price)}</TableCell>
                </TableRow>
              );
            })}
            {history.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="py-6 text-center text-sm text-muted-foreground">
                  No subscriptions yet.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}
