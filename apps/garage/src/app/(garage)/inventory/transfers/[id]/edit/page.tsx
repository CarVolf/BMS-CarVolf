import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { TransferForm } from "@/features/inventory/transfers/transfer-form";
import { getTransfer, transferFormOptions } from "@bms-carvolf/core/features/inventory/transfers/queries";
import { fromMilli, toMilli } from "@bms-carvolf/core/lib/quantity";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Edit Transfer" };

export default async function EditTransferPage({ params }: PageProps<"/inventory/transfers/[id]/edit">) {
  await requireModule("inventory", "edit");
  const { id } = await params;
  const [data, options] = await Promise.all([getTransfer(id), transferFormOptions()]);
  if (!data) notFound();
  // Only the sending branch's drafts can change.
  if (data.transfer.status !== "draft" || !data.own.from) redirect(`/inventory/transfers/${id}`);
  const t = data.transfer;
  return (
    <>
      <PageHeader back={`/inventory/transfers/${id}`} title={`Edit ${t.number}`} description={`Draft from ${data.from.name} to ${data.to.name}.`} />
      <TransferForm
        options={options}
        transferId={t.id}
        defaults={{ fromBranchId: t.fromBranchId, toBranchId: t.toBranchId, note: t.note ?? "", intent: "draft", lines: data.lines.map((l) => ({ partId: l.partId, quantity: fromMilli(toMilli(l.quantity)) })) }}
      />
    </>
  );
}
