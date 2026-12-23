"use client";

import { BatchFields } from "@/features/inventory/batches/batch-fields";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Minus, PackageCheck, Plus, Trash2 } from "lucide-react";
import { ComboboxInput, SelectInput } from "@/components/forms/fields";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Input } from "@bms-carvolf/ui/input";
import { Label } from "@bms-carvolf/ui/label";
import { ScanPartNumberButton } from "@/features/inventory/parts/part-number-scanner";
import { recordPartIn } from "@bms-carvolf/core/features/inventory/part-in/actions";
import { receiveItems } from "@bms-carvolf/core/features/inventory/purchase-orders/actions";
import type { ReceivablePo } from "@bms-carvolf/core/features/inventory/purchase-orders/queries";
import { formatQty, fromMilli, toMilli, unitName } from "@bms-carvolf/core/lib/quantity";
import { cn } from "@bms-carvolf/ui/utils";

/*
 * Stock In on the phone, at the counter or in the store room: receive a purchase order (type what
 * arrived, or scan each part) or record parts bought without one. Saves through the same actions
 * as the desktop Receive Items and Record Part In, so stock, job card reservations and the
 * activity log behave exactly the same.
 */

export type StockInPart = { id: string; name: string; partNumber: string; fits: string; unit: string; purchasePrice: number | null; keepsBatches: boolean };
type Mode = "po" | "manual";

const rupees = (paise: number | null | undefined) => (paise == null ? "" : String(paise / 100));
const safeMilli = (v: string) => {
  try {
    return toMilli(v || "0");
  } catch {
    return null;
  }
};

export function StockInMobile({ pos, parts, suppliers, branchName }: { pos: ReceivablePo[]; parts: StockInPart[]; suppliers: { id: string; name: string }[]; branchName: string }) {
  const [mode, setMode] = useState<Mode>(pos.length ? "po" : "manual");
  const byNumber = useMemo(() => new Map(parts.map((p) => [p.partNumber.toUpperCase(), p])), [parts]);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-2" role="group" aria-label="How the parts came in">
        <Button size="lg" variant={mode === "po" ? "default" : "outline"} aria-pressed={mode === "po"} onClick={() => setMode("po")}>
          Against PO
        </Button>
        <Button size="lg" variant={mode === "manual" ? "default" : "outline"} aria-pressed={mode === "manual"} onClick={() => setMode("manual")}>
          Without PO
        </Button>
      </div>
      {mode === "po" ? <ReceivePo pos={pos} byNumber={byNumber} branchName={branchName} /> : <ManualIn parts={parts} byNumber={byNumber} suppliers={suppliers} branchName={branchName} />}
    </div>
  );
}

/* ---------- Against a purchase order ---------- */

function ReceivePo({ pos, byNumber, branchName }: { pos: ReceivablePo[]; byNumber: Map<string, StockInPart>; branchName: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [poId, setPoId] = useState(pos[0]?.id ?? "");
  const [qty, setQty] = useState<Record<string, string>>({});
  const [batch, setBatch] = useState<Record<string, { batchNo?: string; expiresOn?: string }>>({});
  const po = pos.find((p) => p.id === poId);

  if (!pos.length) {
    return (
      <Card>
        <CardContent className="text-sm text-muted-foreground">No purchase orders are waiting to be received at {branchName}. Use Without PO for parts bought over the counter.</CardContent>
      </Card>
    );
  }

  const left = (l: ReceivablePo["lines"][number]) => Math.max(toMilli(l.quantityOrdered) - toMilli(l.quantityReceived), 0);
  const set = (lineId: string, v: string) => setQty((q) => ({ ...q, [lineId]: v }));
  const bump = (l: ReceivablePo["lines"][number], by: number) => {
    const now = safeMilli(qty[l.id] ?? "") ?? 0;
    const next = Math.min(Math.max(now + by * 1000, 0), left(l));
    set(l.id, next ? fromMilli(next) : "");
    return next > now;
  };

  function scanned(no: string) {
    if (!po) return;
    const line = po.lines.find((l) => l.partNumber.toUpperCase() === no);
    if (!line) {
      toast.error(byNumber.has(no) ? `${byNumber.get(no)!.name} isn't on ${po.number}.` : `No part with number ${no} on ${po.number}.`);
      return;
    }
    if (bump(line, 1)) toast.success(`${line.partName} +1`);
    else toast.error(`All ${formatQty(line.quantityOrdered, line.unit)} of ${line.partName} are already counted.`);
  }

  function save() {
    if (!po) return;
    const lines = po.lines
      .map((l) => ({ lineId: l.id, quantity: qty[l.id] ?? "", unitCost: rupees(l.unitCost), ...batch[l.id] }))
      .filter((l) => (safeMilli(l.quantity) ?? 0) > 0);
    if (!lines.length) {
      toast.error("Enter what arrived, or scan the parts.");
      return;
    }
    start(async () => {
      const r = await receiveItems(po.id, { lines });
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      setQty({});
      setBatch({});
      router.refresh();
    });
  }

  return (
    <Card>
      <CardHeader className="gap-3">
        <CardTitle>Receive a Purchase Order</CardTitle>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="stock-in-po">Purchase Order</Label>
          <SelectInput
            id="stock-in-po"
            value={poId}
            onChange={(v) => {
              setPoId(v);
              setQty({});
            }}
            options={pos.map((p) => ({ value: p.id, label: `${p.number} · ${p.supplier}`, sub: `${p.lines.length} ${p.lines.length === 1 ? "part" : "parts"}` }))}
            className="h-12 text-base"
          />
        </div>
      </CardHeader>
      {po && (
        <CardContent className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">Enter what arrived, or scan each part (adds 1).</p>
            <ScanLarge onScan={scanned} />
          </div>
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {po.lines.map((l) => {
              const remaining = left(l);
              const done = remaining === 0;
              return (
                <li key={l.id} className={cn("flex flex-col gap-2 p-3", done && "opacity-60")}>
                  <div className="min-w-0">
                    <p className="font-medium">{l.partName}</p>
                    <p className="text-xs text-muted-foreground">
                      <span className="font-mono">{l.partNumber}</span> · Ordered {formatQty(l.quantityOrdered, l.unit)} · Received {formatQty(l.quantityReceived, l.unit)}
                    </p>
                  </div>
                  {done ? (
                    <p className="text-sm text-muted-foreground">All received.</p>
                  ) : (
                    <QtyStepper
                      id={`po-${l.id}`}
                      label={`Received now, ${l.partName}`}
                      value={qty[l.id] ?? ""}
                      unit={l.unit}
                      onChange={(v) => set(l.id, v)}
                      onStep={(by) => bump(l, by)}
                      hint={`Up to ${formatQty(fromMilli(remaining), l.unit)}`}
                    />
                  )}
                  {!done && l.keepsBatches && <BatchFields name={l.partName} value={batch[l.id] ?? {}} onChange={(v) => setBatch((b) => ({ ...b, [l.id]: v }))} />}
                </li>
              );
            })}
          </ul>
          <Button size="lg" className="h-12 text-base" disabled={pending} onClick={save}>
            <PackageCheck />
            {pending ? "Saving…" : "Receive Into Stock"}
          </Button>
        </CardContent>
      )}
    </Card>
  );
}

/* ---------- Without a purchase order ---------- */

type ManualLine = { partId: string; quantity: string; unitCost: string; batchNo?: string; expiresOn?: string };

function ManualIn({ parts, byNumber, suppliers, branchName }: { parts: StockInPart[]; byNumber: Map<string, StockInPart>; suppliers: { id: string; name: string }[]; branchName: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [lines, setLines] = useState<ManualLine[]>([]);
  const [supplierId, setSupplierId] = useState("");
  const [billNo, setBillNo] = useState("");
  const [pick, setPick] = useState("");
  const byId = useMemo(() => new Map(parts.map((p) => [p.id, p])), [parts]);
  const options = useMemo(() => parts.map((p) => ({ value: p.id, label: p.name, sub: [p.partNumber, p.fits].filter(Boolean).join(" · ") })), [parts]);

  function add(p: StockInPart) {
    setLines((ls) => {
      const i = ls.findIndex((l) => l.partId === p.id);
      if (i >= 0) return ls.map((l, j) => (j === i ? { ...l, quantity: fromMilli((safeMilli(l.quantity) ?? 0) + 1000) } : l));
      return [...ls, { partId: p.id, quantity: "1", unitCost: rupees(p.purchasePrice) }];
    });
  }

  function scanned(no: string) {
    const p = byNumber.get(no);
    if (!p) {
      toast.error(`No part with number ${no}. Add it under Parts first.`);
      return;
    }
    add(p);
    toast.success(`${p.name} added.`);
  }

  function save() {
    if (!lines.length) {
      toast.error("Add a part, or scan one.");
      return;
    }
    start(async () => {
      const r = await recordPartIn({ supplierId, billNo, lines });
      if (!r.ok) {
        toast.error(r.fieldErrors ? `${r.message} ${Object.values(r.fieldErrors).flat()[0] ?? ""}`.trim() : r.message);
        return;
      }
      toast.success(r.message);
      setLines([]);
      setBillNo("");
      router.refresh();
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Parts In Without a PO</CardTitle>
        <p className="text-sm text-muted-foreground">Over-the-counter or local purchases, into stock at {branchName}.</p>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex items-end gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Label htmlFor="stock-in-part">Add Part</Label>
            <ComboboxInput
              id="stock-in-part"
              value={pick}
              onChange={(id) => {
                const p = byId.get(id);
                if (p) add(p);
                setPick("");
              }}
              options={options}
              placeholder="Search by part name or number"
              emptyText="No part with that name or number."
              className="h-12 text-base"
            />
          </div>
          <ScanLarge onScan={scanned} />
        </div>

        {lines.length > 0 && (
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {lines.map((l, i) => {
              const p = byId.get(l.partId)!;
              return (
                <li key={l.partId} className="flex flex-col gap-2 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium">{p.name}</p>
                      <p className="font-mono text-xs text-muted-foreground">{p.partNumber}</p>
                    </div>
                    <Button size="icon-sm" variant="ghost" aria-label={`Remove ${p.name}`} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                      <Trash2 />
                    </Button>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem] sm:items-start">
                    <QtyStepper
                      id={`manual-${l.partId}`}
                      label={`Quantity, ${p.name}`}
                      value={l.quantity}
                      unit={p.unit}
                      onChange={(v) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, quantity: v } : x)))}
                      onStep={(by) => {
                        const next = Math.max((safeMilli(l.quantity) ?? 0) + by * 1000, 0);
                        setLines((ls) => ls.map((x, j) => (j === i ? { ...x, quantity: next ? fromMilli(next) : "" } : x)));
                        return true;
                      }}
                    />
                    <div className="flex flex-col gap-1">
                      <Label htmlFor={`cost-${l.partId}`} className="text-xs text-muted-foreground">
                        Unit Cost (₹)
                      </Label>
                      <Input
                        id={`cost-${l.partId}`}
                        value={l.unitCost}
                        onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, unitCost: e.target.value } : x)))}
                        inputMode="decimal"
                        className="h-12 text-base tabular-nums"
                        placeholder="0"
                      />
                    </div>
                  </div>
                  {p.keepsBatches && <BatchFields name={p.name} value={l} onChange={(v) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, ...v } : x)))} />}
                </li>
              );
            })}
          </ul>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="stock-in-supplier">Supplier</Label>
            <SelectInput
              id="stock-in-supplier"
              value={supplierId}
              onChange={setSupplierId}
              options={[{ value: "", label: "No supplier" }, ...suppliers.map((s) => ({ value: s.id, label: s.name }))]}
              className="h-12 text-base"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="stock-in-bill">Bill No.</Label>
            <Input id="stock-in-bill" value={billNo} onChange={(e) => setBillNo(e.target.value)} maxLength={40} autoCapitalize="none" className="h-12 font-mono text-base uppercase placeholder:font-sans placeholder:normal-case" placeholder="Optional" />
          </div>
        </div>

        <Button size="lg" className="h-12 text-base" disabled={pending} onClick={save}>
          <PackageCheck />
          {pending ? "Saving…" : lines.length > 1 ? `Add ${lines.length} Parts to Stock` : "Add to Stock"}
        </Button>
      </CardContent>
    </Card>
  );
}

/* ---------- Shared bits ---------- */

/** A big +/- quantity control for thumbs, with the number still typeable. */
function QtyStepper({ id, label, value, unit, onChange, onStep, hint }: { id: string; label: string; value: string; unit: string; onChange: (v: string) => void; onStep: (by: number) => boolean; hint?: string }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Button type="button" size="icon" variant="outline" className="size-12 shrink-0" aria-label={`Less, ${label}`} onClick={() => onStep(-1)}>
          <Minus />
        </Button>
        <Input id={id} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} inputMode="decimal" className="h-12 text-center text-base tabular-nums" placeholder="0" />
        <Button type="button" size="icon" variant="outline" className="size-12 shrink-0" aria-label={`More, ${label}`} onClick={() => onStep(1)}>
          <Plus />
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {unitName(unit)}
        {hint ? ` · ${hint}` : ""}
      </p>
    </div>
  );
}

/** The part number scanner, sized for a thumb. */
function ScanLarge({ onScan }: { onScan: (partNumber: string) => void }) {
  return (
    <div className="shrink-0 [&_button]:size-12 [&_svg]:size-5">
      <ScanPartNumberButton onScan={onScan} />
    </div>
  );
}
