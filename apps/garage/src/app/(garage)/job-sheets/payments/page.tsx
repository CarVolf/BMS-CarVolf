import type { Metadata } from "next";
import { PageTabs } from "@/components/layout/page-tabs";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { PageHeader } from "@/components/layout/page-header";
import { AwaitingPayment } from "@/features/payments/awaiting-payment";
import { hasModule } from "@bms-carvolf/authorization/access";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Payments" };

/**
 * Job Cards → Payments: the step between a completed Job Card and Ready to Deliver.
 * The vehicle is held here until its bill is paid in full or allowed Pay Later.
 */
export default async function ServiceOrderPaymentsPage() {
  const ctx = await requireModule("payments");
  // A step of the job flow: without job cards there is nothing here, whoever takes payments.
  if (!hasModule(ctx.access, "job_sheets")) redirect("/no-access?module=job_sheets");
  await connection(); // the list changes with every payment

  return (
    <>
      <PageHeader title="Payments" description="Completed vehicles waiting for their bill to be paid." />
      <PageTabs section="service_order" access={ctx.access} label="Job Cards" />
      <AwaitingPayment ctx={ctx} />
    </>
  );
}
