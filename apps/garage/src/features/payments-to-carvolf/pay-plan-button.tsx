"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@bms-carvolf/ui/button";
import { payForPlanRequest } from "@bms-carvolf/core/features/platform/payments/garage-actions";

/** Plan Details → Pay Now, for the plan request that is waiting. */
export function PayPlanButton({ label }: { label: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await payForPlanRequest();
          if (!r.ok) {
            toast.error(r.message);
            router.refresh();
            return;
          }
          router.push(`/pay/${r.data.token}`);
        })
      }
    >
      {pending ? "Opening…" : label}
    </Button>
  );
}
