import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { InvoiceForm } from "@/features/invoices/invoice-form";
import { billingCustomer, getInvoice, invoiceFormOptions } from "@bms-carvolf/core/features/invoices/queries";
import { linesToInput } from "@bms-carvolf/core/features/invoices/schemas";
import { getDocumentSettings } from "@bms-carvolf/core/features/settings/settings-store";
import { can } from "@bms-carvolf/authorization/access";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Edit Draft Invoice" };

type Props = { params: Promise<{ id: string }> };

/** Drafts only: issued invoices are read-only (void and reissue to correct one). */
export default async function EditInvoicePage({ params }: Props) {
  const ctx = await requireModule("invoices", "edit");
  const { id } = await params;
  const data = await getInvoice(id);
  if (!data) notFound();
  const { invoice: inv } = data;
  if (inv.status !== "draft") redirect(`/invoices/${inv.id}`);

  const [options, settings, customer] = await Promise.all([
    invoiceFormOptions(inv.branchId, inv.jobId ? inv.vehicleId : null),
    getDocumentSettings(ctx.garage.id),
    inv.jobId ? Promise.resolve(null) : billingCustomer(ctx.garage.id, inv.customerId),
  ]);
  const withGst = inv.kind === "tax_invoice";
  const svc = new Map(options.services.map((s) => [s.id, s.taxRate]));
  const prt = new Map(options.parts.map((p) => [p.id, p.taxRate]));

  return (
    <>
      <PageHeader back={`/invoices/${id}`}
        title={data.job ? `Draft Invoice for ${data.job.jobNumber}` : "Edit Counter Sale"}
        description={data.job ? "Drafted from the job card. Adjust before issuing." : "Draft: changes replace this draft."}
      />
      <InvoiceForm
        invoiceId={inv.id}
        job={data.job ? { jobNumber: data.job.jobNumber, customerName: inv.customerName, vehicle: data.vehicle ? `${data.vehicle.title} · ${data.vehicle.registrationNo}` : null } : undefined}
        initialCustomer={customer}
        defaults={{
          customerId: inv.customerId,
          vehicleId: inv.vehicleId ?? "",
          jobInvoice: !!inv.jobId,
          customerGstin: inv.customerGstin ?? "",
          placeOfSupplyStateId: inv.placeOfSupplyStateId ?? options.sellerStateId ?? "",
          withGst,
          lines: linesToInput(data.lines, withGst, (l) => (l.partId ? prt.get(l.partId) : l.garageServiceId ? svc.get(l.garageServiceId) : undefined)),
          dueDate: inv.dueDate ?? "",
          notes: inv.notes ?? "",
          terms: inv.terms ?? settings.invoiceTerms,
          intent: "draft",
        }}
        options={options}
        canIssue={can(ctx.access, "invoices", "edit")}
        canCreateCustomer={can(ctx.access, "customers", "create")}
        cancelHref={`/invoices/${inv.id}`}
      />
    </>
  );
}
