import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { TransferForm } from "@/features/inventory/transfers/transfer-form";
import { transferFormOptions, transfersOn } from "@bms-carvolf/core/features/inventory/transfers/queries";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "New Transfer" };

export default async function NewTransferPage() {
  const ctx = await requireModule("inventory", "edit");
  if (!(await transfersOn(ctx))) redirect("/inventory/transfers");
  const options = await transferFormOptions();
  const others = options.to.filter((b) => b.id !== options.defaultFrom);
  return (
    <>
      <PageHeader back="/inventory/transfers" title="New Transfer" description="Parts leave stock when you send them, and arrive when the other branch receives them." />
      <TransferForm options={options} defaults={{ fromBranchId: options.defaultFrom, toBranchId: others.length === 1 ? others[0]!.id : "", note: "", intent: "draft", lines: [{ partId: "", quantity: "1" }] }} />
    </>
  );
}
