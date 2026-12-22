import { PageTabs } from "@/components/layout/page-tabs";

/** The Payments section's tabs: the money that came in, and the account it goes to. Super Admins only. */
export function PaymentsTabs({ actions }: { actions?: React.ReactNode }) {
  return (
    <PageTabs
      label="Payments"
      tabs={[
        { href: "/admin/payments", label: "Payments" },
        { href: "/admin/payments/receiving-account", label: "Receiving Account" },
      ]}
      actions={actions}
    />
  );
}
