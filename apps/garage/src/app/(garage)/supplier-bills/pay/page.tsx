import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { HandCoins } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { PayBillsForm } from "@/features/inventory/supplier-bills/pay-form";
import { Card } from "@bms-carvolf/ui/card";
import { payableTo } from "@bms-carvolf/core/features/inventory/supplier-bills/queries";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Pay Supplier" };

/** ?supplier=<id>, and ?bill=<id> to start with that bill filled in. */
export default async function PaySupplierPage({ searchParams }: PageProps<"/supplier-bills/pay">) {
  await requireModule("supplier_bills", "edit");
  const sp = await searchParams;
  await connection(); // paid today, unless changed
  const data = typeof sp.supplier === "string" ? await payableTo(sp.supplier) : null;
  if (!data) notFound();
  const billId = data.bills.find((b) => b.id === sp.bill)?.id;
  return (
    <>
      <PageHeader back={billId ? `/supplier-bills/${billId}` : "/supplier-bills/owed"} title={`Pay ${data.supplier.name}`} description="Record a payment you have made. No money moves from here." />
      {data.bills.length ? (
        <PayBillsForm {...data} billId={billId} />
      ) : (
        <Card>
          <EmptyState icon={HandCoins} title="Nothing to pay" description="Every bill from this supplier at your branches is settled." />
        </Card>
      )}
    </>
  );
}
