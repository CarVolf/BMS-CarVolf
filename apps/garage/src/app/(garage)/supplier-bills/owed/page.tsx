import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { HandCoins } from "lucide-react";
import { ExportCsvButton } from "@/components/data-table/export-button";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { PageTabs } from "@/components/layout/page-tabs";
import { StatCard } from "@/components/layout/stat-card";
import { Button } from "@bms-carvolf/ui/button";
import { Card } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { can } from "@bms-carvolf/authorization/access";
import { AGE_BUCKETS, AGE_LABELS } from "@bms-carvolf/core/features/inventory/supplier-bills/money";
import { owedToSuppliers } from "@bms-carvolf/core/features/inventory/supplier-bills/queries";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { formatINR } from "@bms-carvolf/utils/format";

export const metadata: Metadata = { title: "Owed to Suppliers" };

export default async function OwedToSuppliersPage() {
  const ctx = await requireModule("supplier_bills");
  await connection(); // ageing depends on today's date
  const rows = await owedToSuppliers();
  const sum = (pick: (r: (typeof rows)[number]) => number) => rows.reduce((n, r) => n + pick(r), 0);
  const total = sum((r) => r.owed);
  const notDue = sum((r) => r.ages.not_due);
  const canPay = can(ctx.access, "supplier_bills", "edit");
  const money = (paise: number) => (paise ? formatINR(paise / 100) : "—");
  return (
    <>
      <PageHeader title="Owed to Suppliers" description="Unpaid bills by how long they are past due." />
      <PageTabs section="supplier_bills" access={ctx.access} label="Supplier bill sections" actions={<ExportCsvButton href="/supplier-bills/owed/export" access={ctx.access} module="supplier_bills" />} />
      <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Total Owed" value={formatINR(total / 100)} />
        <StatCard label="Overdue" value={formatINR((total - notDue) / 100)} />
        <StatCard label="Not Due Yet" value={formatINR(notDue / 100)} />
        <StatCard label="Credit to Use" value={formatINR(sum((r) => r.creditLeft) / 100)} hint="From returns, not taken off the total" />
      </div>
      <Card className="gap-0 py-0">
        {rows.length === 0 ? (
          <EmptyState icon={HandCoins} title="Nothing owed" description="Posted bills with money still to pay appear here." />
        ) : (
          <Table label="Owed to suppliers">
            <TableHeader>
              <TableRow>
                <TableHead>Supplier</TableHead>
                <TableHead className="text-right">Owed</TableHead>
                {AGE_BUCKETS.map((b) => (
                  <TableHead key={b} className="text-right">
                    {AGE_LABELS[b]}
                  </TableHead>
                ))}
                {canPay && (
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.supplierId}>
                  <TableCell>
                    <Link href={`/supplier-bills?supplier=${r.supplierId}`} className="font-medium hover:underline">
                      {r.name}
                    </Link>
                    {r.creditLeft > 0 && <p className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">{formatINR(r.creditLeft / 100)} credit to use</p>}
                  </TableCell>
                  <TableCell className="text-right font-medium whitespace-nowrap tabular-nums">{money(r.owed)}</TableCell>
                  {AGE_BUCKETS.map((b) => (
                    <TableCell key={b} className="text-right whitespace-nowrap tabular-nums">
                      {money(r.ages[b])}
                    </TableCell>
                  ))}
                  {canPay && (
                    <TableCell className="text-right">
                      {r.owed > 0 && (
                        <Button size="sm" variant="outline" asChild>
                          <Link href={`/supplier-bills/pay?supplier=${r.supplierId}`} aria-label={`Pay ${r.name}`}>
                            Pay
                          </Link>
                        </Button>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}
