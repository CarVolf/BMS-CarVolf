"use client";

import { useRouter } from "next/navigation";
import { Layers } from "lucide-react";
import { CatalogPicker } from "@/components/forms/catalog-picker";
import { Button } from "@bms-carvolf/ui/button";
import { formatNumber } from "@bms-carvolf/utils/format";
import { cn } from "@bms-carvolf/ui/utils";
import type { MatrixGarage } from "@bms-carvolf/core/features/platform/features/queries";

const STATUS_LABEL: Record<string, string> = { pending: "Pending", trial: "Trial", active: "Active", inactive: "Inactive", suspended: "Suspended" };

/**
 * The row above the features table: All Garages, or one garage picked from a searchable list
 * (name, code or city), each with how many switchable features it has on.
 */
export function GaragePicker({ garages, selectedId, total }: { garages: MatrixGarage[]; selectedId: string | null; total: number }) {
  const router = useRouter();
  const all = !selectedId;
  const selected = garages.find((g) => g.id === selectedId);
  const items = garages.map((g) => ({
    value: g.id,
    label: g.name,
    sub: [g.code, g.city, g.planName ?? "No live plan", STATUS_LABEL[g.status] ?? g.status, `${formatNumber(g.on)}/${formatNumber(total)} on`].filter(Boolean).join(" · "),
    keywords: [g.code, g.city ?? ""].join(" "),
  }));

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        variant="outline"
        aria-pressed={all}
        onClick={() => router.push("/admin/features")}
        className={cn(all && "border-primary bg-info-subtle text-info-text hover:bg-info-subtle")}
      >
        <Layers />
        All Garages
      </Button>
      <CatalogPicker
        value={selectedId ?? ""}
        display={selected?.name}
        groups={[{ label: "", items }]}
        onChange={(id) => router.push(id ? `/admin/features?garage=${id}` : "/admin/features")}
        placeholder="Search garage, code or city"
        searchPlaceholder="Search garage, code or city"
        emptyText="No garages match."
        className="w-full sm:w-80"
      />
    </div>
  );
}
