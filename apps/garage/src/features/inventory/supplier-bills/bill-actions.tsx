"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Ban, Check, IndianRupee, Pencil, Trash2 } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Presence } from "@bms-carvolf/ui/presence";
import { applyCreditAction, deleteBillAction, postBillAction, removeCreditAction, voidBillAction } from "@bms-carvolf/core/features/inventory/supplier-bills/actions";
import { formatINR } from "@bms-carvolf/utils/format";
import { ReasonDialog } from "./reason-dialog";

type Props = { id: string; supplierId: string; label: string; status: "draft" | "posted" | "void"; owed: number; can: { edit: boolean; delete: boolean } };

/** Draft: Delete, Edit, Post. Posted: Void, and Record Payment while money is owed. */
export function BillActions({ id, supplierId, label, status, owed, can }: Props) {
  const router = useRouter();
  const [ask, setAsk] = useState<"delete" | "void" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function post() {
    startTransition(async () => {
      const r = await postBillAction(id);
      if (!r.ok) return void toast.error(r.message);
      toast.success(r.message);
      router.refresh();
    });
  }
  function remove() {
    startTransition(async () => {
      const r = await deleteBillAction(id);
      if (!r.ok) return setError(r.message);
      toast.success(r.message);
      router.push("/supplier-bills");
    });
  }

  return (
    <>
      {status === "draft" && can.delete && (
        <Button variant="ghost" onClick={() => (setError(null), setAsk("delete"))}>
          <Trash2 />
          Delete Draft
        </Button>
      )}
      {status === "draft" && can.edit && (
        <>
          <Button variant="outline" asChild>
            <Link href={`/supplier-bills/${id}/edit`}>
              <Pencil />
              Edit
            </Link>
          </Button>
          <Button disabled={pending} onClick={post}>
            <Check />
            {pending ? "Posting…" : "Post Bill"}
          </Button>
        </>
      )}
      {status === "posted" && can.delete && (
        <Button variant="ghost" onClick={() => setAsk("void")}>
          <Ban />
          Void Bill
        </Button>
      )}
      {status === "posted" && can.edit && owed > 0 && (
        <Button asChild>
          <Link href={`/supplier-bills/pay?supplier=${supplierId}&bill=${id}`}>
            <IndianRupee />
            Record Payment
          </Link>
        </Button>
      )}
      <Presence open={ask === "delete"}>
        {(open) => (
          <Dialog open={open} onOpenChange={(o) => !o && setAsk(null)}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Delete this draft?</DialogTitle>
                <DialogDescription>{label} was never posted, so nothing is owed on it. This can&apos;t be undone.</DialogDescription>
              </DialogHeader>
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="ghost">Keep Draft</Button>
                </DialogClose>
                <Button variant="destructive" disabled={pending} onClick={remove}>
                  {pending ? "Deleting…" : "Delete Draft"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </Presence>
      <Presence open={ask === "void"}>
        {(open) => (
          <ReasonDialog
            open={open}
            onOpenChange={(o) => !o && setAsk(null)}
            title={`Void ${label}?`}
            description="It is no longer owed and stays on record as void. Return credit used on it is free again. To correct a mistake, void it and enter the bill again."
            keep="Keep Bill"
            go="Void Bill"
            placeholder="Entered with the wrong amount"
            action={(reason) => voidBillAction(id, reason)}
          />
        )}
      </Presence>
    </>
  );
}

/** Uses as much of a return's credit as the bill still needs. */
export function UseCreditButton({ returnId, billId, number, amount }: { returnId: string; billId: string; number: string; amount: number }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending}
      aria-label={`Use ${formatINR(amount / 100)} of credit from ${number}`}
      onClick={() =>
        startTransition(async () => {
          const r = await applyCreditAction({ returnId, billId, amount });
          if (!r.ok) return void toast.error(r.message);
          toast.success(r.message);
          router.refresh();
        })
      }
    >
      Use {formatINR(amount / 100)}
    </Button>
  );
}

export function RemoveCreditButton({ returnId, billId, number }: { returnId: string; billId: string; number: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={pending}
      aria-label={`Take the credit from ${number} off this bill`}
      onClick={() =>
        startTransition(async () => {
          const r = await removeCreditAction({ returnId, billId });
          if (!r.ok) return void toast.error(r.message);
          toast.success(r.message);
          router.refresh();
        })
      }
    >
      Take Off
    </Button>
  );
}
