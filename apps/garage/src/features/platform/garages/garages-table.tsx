"use client";

import { useMemo } from "react";
import { useRouter } from "next/navigation";
import { Archive, Building2 } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { columnHelper, DataTable, type Columns } from "@/components/data-table/data-table";
import { EmptyState } from "@/components/layout/empty-state";
import { productDef } from "@bms-carvolf/config/products";
import { formatDate, formatNumber } from "@bms-carvolf/utils/format";
import { CYCLE_LABELS } from "@bms-carvolf/core/features/subscription/rules";
import { GarageActionsMenu } from "./garage-actions";
import type { ConsolePlan, GarageRow } from "@bms-carvolf/core/features/platform/garages/queries";
import { archivedTag, garageStatus } from "@bms-carvolf/core/config/status";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import Link from "next/link";
import { Button } from "@bms-carvolf/ui/button";

const col = columnHelper<GarageRow>();

export function GaragesTable({
  rows,
  plans,
  filtered,
  superAdmin = false,
  archived = false,
}: {
  rows: GarageRow[];
  plans: ConsolePlan[];
  filtered: boolean;
  superAdmin?: boolean;
  /** Listing archived garages: no detail page to open, Restore and Erase in the menu. */
  archived?: boolean;
}) {
  const router = useRouter();
  const columns = useMemo<Columns<GarageRow>>(
    () => [
      col.accessor("name", {
        header: "Garage",
        cell: ({ row }) => (
          <div>
            <div className="text-sm font-medium">{row.original.name}</div>
            <div className="font-mono text-xs text-muted-foreground">{row.original.code}</div>
          </div>
        ),
      }),
      col.accessor("ownerName", {
        header: "Owner",
        cell: ({ row }) => (
          <div className="min-w-0">
            <div className="text-sm">{row.original.ownerName ?? "—"}</div>
            {row.original.ownerEmail && <div className="truncate text-xs text-muted-foreground">{row.original.ownerEmail}</div>}
          </div>
        ),
      }),
      col.accessor("city", {
        header: "Location",
        cell: ({ row }) => [row.original.city, row.original.state].filter(Boolean).join(", ") || "—",
      }),
      col.accessor("planName", {
        header: "Plan",
        cell: ({ row }) =>
          row.original.planName ? (
            <span>
              {row.original.planName}
              {row.original.cycle && <span className="text-muted-foreground"> · {CYCLE_LABELS[row.original.cycle]}</span>}
            </span>
          ) : (
            <span className="text-muted-foreground">No live plan</span>
          ),
      }),
      col.accessor("products", {
        header: "Product Lines",
        cell: ({ row }) => row.original.products.map((k) => productDef(k).label).join(", ") || <span className="text-muted-foreground">None</span>,
      }),
      col.accessor("status", {
        header: "Status",
        cell: ({ row }) => {
          const t = garageStatus[row.original.status];
          if (row.original.archivedAt) {
            return (
              <div className="flex flex-col items-start gap-1">
                <StatusBadge tone={archivedTag.color}>{archivedTag.label}</StatusBadge>
                <span className="text-xs whitespace-nowrap text-muted-foreground">
                  {formatDate(row.original.archivedAt)} · was {t.label}
                </span>
              </div>
            );
          }
          return <StatusBadge tone={t.color}>{t.label}</StatusBadge>;
        },
      }),
      col.accessor("vehicles", { header: "Vehicles", cell: ({ row }) => <span className="tabular-nums">{formatNumber(row.original.vehicles)}</span> }),
      col.accessor("createdAt", { header: "Joined", cell: ({ row }) => formatDate(row.original.createdAt) }),
      col.display({
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        cell: ({ row }) => (
          <div className="flex justify-end" onClick={(e) => e.stopPropagation()}>
            <GarageActionsMenu garage={row.original} plans={plans} superAdmin={superAdmin} />
          </div>
        ),
      }),
    ],
    [plans, superAdmin],
  );
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      onRowClick={archived ? undefined : (r) => router.push(`/admin/garages/${r.id}`)}
      caption="Garages"
      meta={{
        name: { sortKey: "name" },
        status: { sortKey: "status" },
        vehicles: { align: "right", sortKey: "vehicles" },
        createdAt: { sortKey: "joined" },
      }}
      empty={
        archived ? (
          <EmptyState icon={Archive} title="No archived garages" description="Garages archived from the Actions menu appear here, ready to restore or erase." />
        ) : filtered ? (
          <EmptyState icon={Building2} title="No garages match" description="Try a garage name, code, GSTIN or owner email, or clear the filters." action={<ClearFiltersButton />} />
        ) : (
          <EmptyState
            icon={Building2}
            title="No garages yet"
            description="Onboard the first garage with its owner, plan and primary branch."
            action={
              <Button variant="outline" asChild><Link href="/admin/garages/new">Add Garage</Link></Button>
            }
          />
        )
      }
    />
  );
}
