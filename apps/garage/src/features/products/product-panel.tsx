"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { PRODUCTS, type ProductKey } from "@bms-carvolf/config/products";
import { Button } from "@bms-carvolf/ui/button";
import { Input } from "@bms-carvolf/ui/input";
import { Switch } from "@bms-carvolf/ui/switch";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { changeBusinessProduct } from "@bms-carvolf/core/features/products/actions";

export function ProductPanel({ garageId, products, editable }: { garageId: string; products: ProductKey[]; editable: boolean }) {
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();
  return <Card>
    <CardHeader><CardTitle>Product lines</CardTitle></CardHeader>
    <CardContent className="space-y-4">
      <p className="text-sm text-muted-foreground">Product lines limit the modules available through the plan and feature overrides. Existing records prevent turning a product line off so work and history stay accessible.</p>
      {editable && <Input aria-label="Reason for changing product lines" placeholder="Reason for the change" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />}
      {PRODUCTS.map((p) => <div key={p.key} className="flex items-center justify-between gap-4">
        <span>{p.label}</span>
        <Switch aria-label={p.label} checked={products.includes(p.key)} disabled={!editable || pending || reason.trim().length < 3} onCheckedChange={(enabled) => start(async () => {
          const result = await changeBusinessProduct({ garageId, product: p.key, enabled, reason });
          if (!result.ok) toast.error(result.message);
          else { toast.success(result.message); router.refresh(); }
        })} />
      </div>)}
      {editable && <Button variant="ghost" size="sm" disabled={pending || !reason} onClick={() => setReason("")}>Clear reason</Button>}
    </CardContent>
  </Card>;
}
