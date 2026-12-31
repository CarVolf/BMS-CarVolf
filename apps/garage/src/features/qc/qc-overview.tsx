import { RouteTabs } from "@/components/layout/route-tabs";
import { PageTabs } from "@/components/layout/page-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { sectionTabs } from "@bms-carvolf/config/navigation";
import { visibleModules, type Access } from "@bms-carvolf/authorization/access";
import { PageHeader } from "@/components/layout/page-header";
import { StatCard } from "@/components/layout/stat-card";
import { Card, CardDescription, CardHeader } from "@bms-carvolf/ui/card";
import { qcStats } from "@bms-carvolf/core/features/qc/queries";

export const QC_TABS = [
  { href: "/qc", label: "Queue" },
  { href: "/qc/history", label: "History" },
];

/**
 * Header, stats and tabs shared by the Queue and History tabs. `sectionTabs` (the Service
 * Orders tabs) goes straight under the title, above the stats; the page actions share the
 * first tab row, with `filters` (the table's search and filters) between them.
 */
export async function QcOverview({
  actions,
  filters,
  access,
}: {
  actions?: React.ReactNode;
  filters?: React.ReactNode;
  /** With two or more Job Cards pages open to this person, those are the primary tabs and Queue/History sit below as secondary tabs. */
  access: Access;
}) {
  const stats = await qcStats();
  const jobCardTabs = sectionTabs("service_order", visibleModules(access), access.modules).length >= 2;
  return (
    <>
      <PageHeader title="Quality Control" description="Pass/fail checks before delivery." />
      {/* Primary tabs straight under the top bar: the Job Cards tabs, or QC's own when they're hidden. */}
      {jobCardTabs ? (
        <PageTabs section="service_order" access={access} label="Job Cards" actions={actions} />
      ) : (
        <PageTabs tabs={[...QC_TABS]} label="Quality control" actions={actions} />
      )}
      <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Pending QC" value={stats.pending} />
        <StatCard
          label="7-Day Pass Rate"
          value={stats.passRate == null ? "—" : `${stats.passRate}%`}
          hint={stats.checks7d ? `${stats.checks7d} ${stats.checks7d === 1 ? "check" : "checks"}, first attempts and rechecks` : "No checks in the last 7 days"}
        />
        <StatCard label="Ready for Delivery" value={stats.readyForDelivery} />
        <Card size="sm">
          <CardHeader>
            <CardDescription>Common Failure Points</CardDescription>
            {stats.failures.length === 0 ? (
              <p className="text-sm text-muted-foreground">No failed items in 30 days.</p>
            ) : (
              <ol className="flex flex-col gap-1">
                {stats.failures.map((f) => (
                  <li key={`${f.section}:${f.item}`} className="flex justify-between gap-2 text-sm">
                    <span className="truncate">{f.item}</span>
                    <span className="tabular-nums text-muted-foreground">{f.n}</span>
                  </li>
                ))}
              </ol>
            )}
          </CardHeader>
        </Card>
      </div>
      {/* Below the cards: Queue/History as secondary tabs (when the Job Cards tabs are primary) and the table's filters. */}
      {(jobCardTabs || filters) && (
        <TabsRow filters={filters}>{jobCardTabs && <RouteTabs label="Quality control" tabs={QC_TABS} variant="segmented" className="mb-0" />}</TabsRow>
      )}
    </>
  );
}
