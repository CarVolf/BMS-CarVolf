import type { Metadata } from "next";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { UrlSelectFilter } from "@/components/data-table/url-select-filter";
import { PageHeader } from "@/components/layout/page-header";
import { PageTabs } from "@/components/layout/page-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { ReorderTable } from "@/features/inventory/reorder/reorder-table";
import { Card } from "@bms-carvolf/ui/card";
import { can } from "@bms-carvolf/authorization/access";
import { PURCHASE_TABS } from "@bms-carvolf/core/features/inventory/inventory-tabs";
import { getReorderList } from "@bms-carvolf/core/features/inventory/reorder/queries";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { formatNumber } from "@bms-carvolf/utils/format";

export const metadata: Metadata = { title: "Reorder List" };

export default async function ReorderPage({ searchParams }: PageProps<"/inventory/reorder">) {
  const ctx = await requireModule("inventory");
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).trim().slice(0, 120) || undefined : undefined);
  const [q, category] = [str("q"), str("category")];
  const list = await getReorderList({ q, category });
  return (
    <>
      <PageHeader title="Reorder List" description={list.tracked ? `Parts running low at ${ctx.branch.name}, after open orders.` : "Parts marked Out of Stock with no open order."} />
      <PageTabs tabs={PURCHASE_TABS} label="Purchase sections" />
      <TabsRow
        filters={
          <TableToolbar inline placeholder="Part name or number">
            {list.categories.length > 1 && <UrlSelectFilter param="category" label="Category" options={list.categories.map((c) => ({ value: c, label: c }))} />}
          </TableToolbar>
        }
      />
      {list.total > list.rows.length && (
        <p className="mb-4 text-sm text-muted-foreground">
          Showing the first {formatNumber(list.rows.length)} of {formatNumber(list.total)} parts. Order these, or filter by category, to see the rest.
        </p>
      )}
      <Card className="gap-0 py-0">
        <ReorderTable rows={list.rows} suppliers={list.suppliers} tracked={list.tracked} filtered={Boolean(q || category)} canCreate={can(ctx.access, "inventory", "create")} />
      </Card>
    </>
  );
}
