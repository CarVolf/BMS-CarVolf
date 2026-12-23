import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeftRight, Plus } from "lucide-react";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { UrlSelectFilter } from "@/components/data-table/url-select-filter";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { PageTabs } from "@/components/layout/page-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { TransfersTable } from "@/features/inventory/transfers/transfers-table";
import { Button } from "@bms-carvolf/ui/button";
import { Card } from "@bms-carvolf/ui/card";
import { can } from "@bms-carvolf/authorization/access";
import { stockTransferStatus } from "@bms-carvolf/core/config/status";
import { inventoryTabsFor } from "@bms-carvolf/core/features/inventory/tabs";
import { listTransfers, transfersOn } from "@bms-carvolf/core/features/inventory/transfers/queries";
import { TRANSFER_STATUSES } from "@bms-carvolf/core/features/inventory/transfers/schemas";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { formatNumber } from "@bms-carvolf/utils/format";

export const metadata: Metadata = { title: "Transfers" };

const STATUS_OPTIONS = TRANSFER_STATUSES.map((s) => ({ value: s, label: stockTransferStatus[s].label }));

export default async function TransfersPage({ searchParams }: PageProps<"/inventory/transfers">) {
  const ctx = await requireModule("inventory");
  const sp = await searchParams;
  const params = parseListParams(sp);
  const status = typeof sp.status === "string" ? sp.status : undefined;
  const [{ rows, total, arriving }, on, tabs] = await Promise.all([listTransfers(params, { status }), transfersOn(ctx), inventoryTabsFor(ctx)]);
  const header = <PageHeader title="Transfers" description="Parts moving between your branches." />;
  // Nothing to show and nothing to start: say what it takes.
  if (!on && total === 0 && !params.q && !status) {
    return (
      <>
        {header}
        <PageTabs tabs={tabs} label="Inventory sections" />
        <Card>
          <EmptyState icon={ArrowLeftRight} title="Transfers aren't available yet" description="They need two branches that keep stock, and Track Inventory, which CarVolf turns on." />
        </Card>
      </>
    );
  }
  return (
    <>
      {header}
      <PageTabs
        tabs={tabs}
        label="Inventory sections"
        actions={
          on && can(ctx.access, "inventory", "edit") ? (
            <Button asChild>
              <Link href="/inventory/transfers/new">
                <Plus />
                New Transfer
              </Link>
            </Button>
          ) : undefined
        }
      />
      <TabsRow
        filters={
          <TableToolbar inline placeholder="Transfer or part number, part name">
            <UrlSelectFilter param="status" label="Status" options={STATUS_OPTIONS} />
          </TableToolbar>
        }
      />
      {arriving > 0 && (
        <p className="mb-4 text-sm text-muted-foreground">
          {formatNumber(arriving)} {arriving === 1 ? "transfer is" : "transfers are"} on the way to {ctx.branch.name}.
        </p>
      )}
      <Card className="gap-0 py-0">
        <TransfersTable rows={rows} filtered={Boolean(params.q || status)} />
        <Pagination total={total} page={params.page} size={params.size} />
      </Card>
    </>
  );
}
