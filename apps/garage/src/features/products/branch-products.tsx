"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { PRODUCTS, type ProductKey } from "@bms-carvolf/config/products";
import { Button } from "@bms-carvolf/ui/button";
import { Switch } from "@bms-carvolf/ui/switch";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { changeBranchProducts } from "@bms-carvolf/core/features/products/actions";

export function BranchProducts({ branchId, business, selected, inherit }: { branchId: string; business: ProductKey[]; selected: ProductKey[]; inherit: boolean }) {
  const [inherits, setInherits] = useState(inherit);
  const [products, setProducts] = useState(selected);
  const [pending, start] = useTransition();
  const router = useRouter();
  return <Card>
    <CardHeader><CardTitle>Branch product lines</CardTitle></CardHeader>
    <CardContent className="space-y-4">
      <p className="text-sm text-muted-foreground">Use all product lines enabled by CarVolf, or choose which ones this branch uses. Existing records prevent turning a product line off.</p>
      <div className="flex items-center justify-between gap-4"><span>Use all business product lines</span><Switch aria-label="Use all business product lines" checked={inherits} disabled={pending} onCheckedChange={setInherits} /></div>
      {PRODUCTS.filter((p) => business.includes(p.key)).map((p) => <div key={p.key} className="flex items-center justify-between gap-4"><span>{p.label}</span><Switch aria-label={p.label} disabled={inherits || pending} checked={inherits || products.includes(p.key)} onCheckedChange={(on) => setProducts((old) => on ? [...old, p.key] : old.filter((x) => x !== p.key))} /></div>)}
      <Button disabled={pending} onClick={() => start(async () => {
        const result = await changeBranchProducts({ branchId, products: inherits ? null : products });
        if (!result.ok) toast.error(result.message);
        else { toast.success(result.message); router.refresh(); }
      })}>Save product lines</Button>
    </CardContent>
  </Card>;
}
