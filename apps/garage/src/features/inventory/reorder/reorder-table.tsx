"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { PackageCheck } from "lucide-react";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import { EmptyState } from "@/components/layout/empty-state";
import { Button } from "@bms-carvolf/ui/button";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Input } from "@bms-carvolf/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@bms-carvolf/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { cn } from "@bms-carvolf/ui/utils";
import { draftReordersAction } from "@bms-carvolf/core/features/inventory/reorder/actions";
import type { ReorderRow } from "@bms-carvolf/core/features/inventory/reorder/schemas";
import { formatQty, toMilli, unitName } from "@bms-carvolf/core/lib/quantity";
import { formatINR, formatNumber } from "@bms-carvolf/utils/format";

/** What the person changed on a row; the rest follows the list. */
type Edit = { ticked?: boolean; quantity?: string; supplierId?: string };
type Props = { rows: ReorderRow[]; suppliers: { id: string; name: string }[]; tracked: boolean; filtered: boolean; canCreate: boolean };

const validQty = (v: string) => /^\d+(\.\d{1,3})?$/.test(v) && toMilli(v) > 0;

/** Parts to order, ticked into one draft order per supplier. Nothing starts ticked: ordering is a choice. */
export function ReorderTable({ rows, suppliers, tracked, filtered, canCreate }: Props) {
  const router = useRouter();
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [checked, setChecked] = useState(false); // errors show after the first try
  /** Shown in the bar beside the button: a toast would cover the button on this screen. */
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (rows.length === 0) {
    return filtered ? (
      <EmptyState icon={PackageCheck} title="No parts match" description="Try another part name or number, or clear the filters." action={<ClearFiltersButton />} />
    ) : (
      <EmptyState
        icon={PackageCheck}
        title="Nothing to reorder"
        description={tracked ? "Parts appear here when they reach the reorder level set on the part, or when a job card waits for one." : "Parts marked Out of Stock appear here until they are on an order."}
      />
    );
  }

  const edit = (id: string, e: Edit) => {
    setError(null);
    setEdits((all) => ({ ...all, [id]: { ...all[id], ...e } }));
  };
  const lines = rows.map((r) => ({
    row: r,
    ticked: edits[r.partId]?.ticked ?? false,
    quantity: edits[r.partId]?.quantity ?? r.suggested ?? "",
    supplierId: edits[r.partId]?.supplierId ?? r.supplierId ?? "",
  }));
  const chosen = lines.filter((l) => l.ticked);
  const orders = new Set(chosen.map((l) => l.supplierId).filter(Boolean)).size;
  const all = chosen.length === lines.length;

  function create() {
    setChecked(true);
    if (chosen.some((l) => !l.supplierId || !validQty(l.quantity.trim()))) {
      setError("Check the highlighted quantities and suppliers.");
      return;
    }
    startTransition(async () => {
      const r = await draftReordersAction({ lines: chosen.map((l) => ({ partId: l.row.partId, supplierId: l.supplierId, quantity: l.quantity, onOrder: l.row.onOrder })) });
      if (!r.ok) {
        setError(r.message);
        router.refresh();
        return;
      }
      toast.success(r.message);
      setEdits({});
      setChecked(false);
      router.push(r.data.length === 1 ? `/inventory/purchase-orders/${r.data[0]!.id}` : "/inventory/purchase-orders?status=draft");
    });
  }

  return (
    <>
      <Table label="Parts to reorder">
        <TableHeader>
          <TableRow>
            {canCreate && (
              <TableHead className="w-10">
                <Checkbox
                  aria-label="Tick every part shown"
                  checked={all ? true : chosen.length ? "indeterminate" : false}
                  onCheckedChange={(on) => setEdits((e) => ({ ...e, ...Object.fromEntries(rows.map((r) => [r.partId, { ...e[r.partId], ticked: on === true }])) }))}
                />
              </TableHead>
            )}
            <TableHead>Part</TableHead>
            <TableHead className="hidden text-right lg:table-cell">Last Price</TableHead>
            <TableHead>Order</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {lines.map(({ row: r, ticked, quantity, supplierId }) => {
            const badQty = checked && ticked && !validQty(quantity.trim());
            const badSupplier = checked && ticked && !supplierId;
            const supplierName = suppliers.find((x) => x.id === supplierId)?.name;
            return (
              <TableRow key={r.partId} data-state={ticked ? "selected" : undefined}>
                {canCreate && (
                  <TableCell>
                    <Checkbox aria-label={`Order ${r.name}`} checked={ticked} onCheckedChange={(on) => edit(r.partId, { ticked: on === true })} />
                  </TableCell>
                )}
                <TableCell className="min-w-32 whitespace-normal">
                  <Link href={`/inventory/parts/${r.partId}`} className="text-sm font-medium hover:underline">
                    {r.name}
                  </Link>
                  <div className="font-mono text-xs text-muted-foreground">{r.partNumber}</div>
                  {tracked && (
                    <div className="mt-1 text-sm text-muted-foreground tabular-nums">
                      <span className={cn(toMilli(r.available!) <= 0 && "text-destructive")}>{formatQty(r.available!, r.unit)} available</span>
                      {toMilli(r.onOrder) > 0 && ` · ${formatQty(r.onOrder)} on order`}
                      {r.reorderLevel !== null && ` · reorder at ${formatQty(r.reorderLevel)}`}
                    </div>
                  )}
                  {toMilli(r.waiting) > 0 && <div className="text-sm text-warning-text">Open jobs wait for {formatQty(r.waiting, r.unit)}</div>}
                </TableCell>
                <TableCell className="hidden text-right whitespace-nowrap tabular-nums lg:table-cell">{r.lastCost === null ? "—" : formatINR(r.lastCost / 100)}</TableCell>
                <TableCell className="whitespace-normal">
                  {canCreate ? (
                    // Quantity and supplier side by side, or one under the other where there is no room.
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        aria-label={`Quantity to order, ${r.name}`}
                        aria-invalid={badQty || undefined}
                        value={quantity}
                        onChange={(e) => edit(r.partId, { quantity: e.target.value, ticked: true })}
                        inputMode="decimal"
                        autoComplete="off"
                        className="w-20 text-right tabular-nums"
                      />
                      <span className="w-12 text-sm text-muted-foreground">{unitName(r.unit).toLowerCase()}</span>
                      <Select value={supplierId} onValueChange={(v) => edit(r.partId, { supplierId: v, ticked: true })}>
                        <SelectTrigger aria-label={`Supplier for ${r.name}`} aria-invalid={badSupplier || undefined} className="w-32 sm:w-52">
                          {/* The label is rendered here, not by Radix's SelectValue, so it is there from the first paint. */}
                          <span data-slot="select-value" className={cn("truncate", !supplierName && "text-muted-foreground")}>
                            {supplierName ?? "Choose supplier"}
                          </span>
                        </SelectTrigger>
                        <SelectContent>
                          {suppliers.map((x) => (
                            <SelectItem key={x.id} value={x.id}>
                              {x.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ) : (
                    <>
                      <div className="tabular-nums">{r.suggested === null ? "—" : formatQty(r.suggested, r.unit)}</div>
                      <div className="text-sm text-muted-foreground">{supplierName ?? "No supplier"}</div>
                    </>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {canCreate && (
        <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 rounded-b-xl border-t border-border bg-card p-4">
          <p className={cn("min-w-0 flex-1 text-sm", error ? "text-destructive" : "text-muted-foreground")} aria-live="polite">
            {error
              ? error
              : chosen.length === 0
                ? "Tick the parts to order. Each supplier gets its own draft."
                : `${formatNumber(chosen.length)} ${chosen.length === 1 ? "part" : "parts"}, ${formatNumber(orders)} draft ${orders === 1 ? "order" : "orders"}`}
          </p>
          <Button onClick={create} disabled={pending || chosen.length === 0}>
            {pending ? "Creating…" : orders > 1 ? "Create Draft Orders" : "Create Draft Order"}
          </Button>
        </div>
      )}
    </>
  );
}
