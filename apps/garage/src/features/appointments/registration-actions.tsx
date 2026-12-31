"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle, UserPlus } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { OwnerPicker } from "@/features/vehicles/owner-picker";
import { REASONS } from "@bms-carvolf/core/config/reasons";
import { acceptRegistration, declineRegistration } from "@bms-carvolf/core/features/appointments/actions";
import type { OwnerOption } from "@bms-carvolf/core/features/vehicles/schemas";
import { ReasonDialog } from "./dialogs";

/**
 * Accept as a new customer, or link to one already in the garage. Customers with the same email or mobile are
 * offered first; choosing is left to staff because an email can be mistyped and nobody checks the number.
 */
export function RegistrationActions({ id, name, matches, can }: { id: string; name: string; matches: (OwnerOption & { sameEmail: boolean })[]; can: { createCustomer: boolean; findCustomer: boolean } }) {
  const router = useRouter();
  const [picked, setPicked] = useState<OwnerOption | null>(null);
  const [searching, setSearching] = useState(false);
  const [pending, startTransition] = useTransition();

  function accept(customerId: string | null) {
    startTransition(async () => {
      const r = await acceptRegistration(id, customerId);
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      router.replace(`/appointments/registrations?tab=accepted&registration=${id}`, { scroll: false });
    });
  }

  return (
    <div className="flex flex-col gap-4">
      {matches.length > 0 && (
        <div className="flex flex-col gap-3 rounded-md border border-warning/30 bg-warning-subtle p-3">
          <p className="flex items-start gap-2 text-sm text-warning-text">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            Possible existing customer. Check it&apos;s the same person before you link, because linking shows them that customer&apos;s visits.
          </p>
          <ul className="flex flex-col gap-2">
            {matches.map((m) => (
              <li key={m.id} className="flex items-center justify-between gap-3 text-sm text-foreground">
                <span>
                  {m.name} <span className="font-mono text-xs text-muted-foreground">{m.code}</span>
                  <span className="block text-xs text-muted-foreground">{m.sameEmail ? "Same email, which they confirmed" : "Same mobile number, not confirmed"}</span>
                </span>
                <Button size="sm" variant="outline" disabled={pending} onClick={() => accept(m.id)} aria-label={`Link to ${m.name}, ${m.code}`}>Link</Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {searching && (
        <div className="flex flex-col gap-3">
          <OwnerPicker value={picked} onChange={setPicked} canCreateCustomer={false} />
          {picked && <div><Button disabled={pending} onClick={() => accept(picked.id)}>{pending ? "Linking…" : `Link to ${picked.name}`}</Button></div>}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {can.createCustomer && (
          <Button variant={matches.length || picked ? "outline" : "default"} disabled={pending} onClick={() => accept(null)}>
            <UserPlus />
            Accept as New Customer
          </Button>
        )}
        {can.findCustomer && !searching && <Button variant="outline" onClick={() => setSearching(true)}>Find Customer</Button>}
        <ReasonDialog trigger={{ label: "Decline" }} title={`Decline ${name}'s registration?`} description="Their name and number leave your screens. They can't see anything from your garage." submit="Decline Registration" busy="Declining…" reasons={REASONS.declineRegistration} action={(v) => declineRegistration(id, v)} />
      </div>
    </div>
  );
}
