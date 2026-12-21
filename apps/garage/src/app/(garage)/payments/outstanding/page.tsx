import type { Metadata } from "next";
import { PageTabs } from "@/components/layout/page-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { connection } from "next/server";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { UrlSelectFilter } from "@/components/data-table/url-select-filter";
import { ExportCsvButton } from "@/components/data-table/export-button";
import { PageHeader } from "@/components/layout/page-header";
import { StatCard } from "@/components/layout/stat-card";
import { Card } from "@bms-carvolf/ui/card";
import { OutstandingTable } from "@/features/payments/outstanding-table";
import { AGE_BUCKET_LABELS, AGE_BUCKETS } from "@bms-carvolf/core/features/payments/periods";
import { listOutstanding, OUTSTANDING_SORT } from "@bms-carvolf/core/features/payments/queries";
import { REMIND_NOTE_ID } from "@bms-carvolf/core/features/payments/schemas";
import { can } from "@bms-carvolf/authorization/access";
import { formatINR, formatNumber } from "@bms-carvolf/utils/format";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { requireModule, type GarageContext } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Outstandings" };

const AGE_OPTIONS = AGE_BUCKETS.map((b) => ({ value: b, label: AGE_BUCKET_LABELS[b] }));

type SP = Record<string, string | string[] | undefined>;
type Props = { searchParams: Promise<SP> };

const plural = (n: number, word: string) => `${formatNumber(n)} ${word}${n === 1 ? "" : "s"}`;

/** Payments & Invoices → Outstandings: unpaid invoices by age, with collect and pay-later. */
export default async function OutstandingsPage({ searchParams }: Props) {
  const ctx = await requireModule("payments");
  const sp = await searchParams;
  await connection(); // ageing depends on today's date

  return (
    <>
      <PageHeader title="Payments & Outstanding" description="Unpaid invoices by age." />
      <PageTabs actions={<ExportCsvButton href="/payments/export" access={ctx.access} module="payments" />} section="billing" access={ctx.access} label="Payments & Invoices" />
      <Outstanding sp={sp} ctx={ctx} />
    </>
  );
}

async function Outstanding({ sp, ctx }: { sp: SP; ctx: GarageContext }) {
  const params = parseListParams(sp, OUTSTANDING_SORT);
  const age = typeof sp.age === "string" ? sp.age : undefined;
  const { rows, total, ageing, payables } = await listOutstanding(params, { age });

  return (
    <>
      <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        {ageing.map((a) => (
          <StatCard key={a.bucket} label={AGE_BUCKET_LABELS[a.bucket]} value={formatINR(a.value / 100)} hint={`${plural(a.n, "invoice")}${a.bucket === "0-30" ? ", incl. not yet due" : " past due"}`} />
        ))}
      </div>
      <TabsRow
        filters={
          <TableToolbar inline placeholder="Invoice no., customer, mobile or registration">
            <UrlSelectFilter param="age" label="Ageing" options={AGE_OPTIONS} />
          </TableToolbar>
        }
      />
      <Card className="gap-0 py-0">
        <OutstandingTable
          rows={rows}
          payables={payables}
          filtered={Boolean(params.q || age)}
          canCollect={can(ctx.access, "payments", "create")}
          canPayLater={can(ctx.access, "payments", "edit")}
        />
        <Pagination total={total} page={params.page} size={params.size} />
        <p id={REMIND_NOTE_ID} className="border-t border-border px-4 py-3 text-xs text-muted-foreground">
          Ageing counts days past each invoice&apos;s due date.
        </p>
      </Card>
    </>
  );
}
