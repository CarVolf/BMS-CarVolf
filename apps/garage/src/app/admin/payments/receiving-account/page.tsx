import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { PaymentsTabs } from "@/features/platform/payments/payments-tabs";
import { ReceivingAccountForm } from "@/features/platform/payments/receiving-account-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { receivingAccountForConsole } from "@bms-carvolf/core/features/platform/payments/queries";
import { requirePlatform } from "@bms-carvolf/core/server/auth/session";
import { formatDateTime } from "@bms-carvolf/utils/format";

export const metadata: Metadata = { title: "Receiving Account" };

/** Super Admins only: where garages, customers and anyone else send CarVolf's money. */
export default async function ReceivingAccountPage() {
  const ctx = await requirePlatform();
  if (ctx.platform.role !== "super_admin") redirect("/admin");
  const { account, updatedAt, updatedBy, upiQr } = await receivingAccountForConsole();
  return (
    <>
      <PageHeader
        title="Receiving Account"
        description={updatedAt ? `Last changed ${formatDateTime(updatedAt)}${updatedBy ? ` by ${updatedBy}` : ""}.` : "Where payments to CarVolf go. Super Admins only."}
      />
      <PaymentsTabs />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <ReceivingAccountForm
          key={updatedAt?.toISOString() ?? "new"}
          defaults={{ payeeName: account.payeeName ?? "", upiId: account.upiId ?? "", bankName: account.bankName ?? "", accountNumber: account.accountNumber ?? "", ifsc: account.ifsc ?? "" }}
        />
        {upiQr && (
          <Card>
            <CardHeader>
              <CardTitle>Check the UPI ID</CardTitle>
              <CardDescription>Scan this with a UPI app and check that it shows the right account name before anyone pays.</CardDescription>
            </CardHeader>
            <CardContent>
              <div role="img" aria-label={`UPI QR code for ${account.upiId}`} className="mx-auto w-48 [&_svg]:h-auto [&_svg]:w-full" dangerouslySetInnerHTML={{ __html: upiQr }} />
              <p className="mt-3 text-center font-mono text-sm break-all">{account.upiId}</p>
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}
