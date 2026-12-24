"use client";

import { useRouter } from "next/navigation";
import { FileText } from "lucide-react";
import { columnHelper, DataTable, type Columns } from "@/components/data-table/data-table";
import { EmptyState } from "@/components/layout/empty-state";
import { formatDate, formatINR } from "@bms-carvolf/utils/format";
import { EstimateStatusBadge } from "./status-badge";
import type { EstimateListRow } from "@bms-carvolf/core/features/estimates/queries";
import type { EstimateView } from "@bms-carvolf/core/features/estimates/schemas";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import Link from "next/link";
import { Button } from "@bms-carvolf/ui/button";

const col = columnHelper<EstimateListRow>();

const columns: Columns<EstimateListRow> = [
  col.accessor("number", {
    header: "Estimate No.",
    cell: ({ row }) => (
      <span className="whitespace-nowrap">
        <span className="font-mono">{row.original.number}</span>
        {row.original.version > 1 && <span className="ml-1 text-xs text-muted-foreground">v{row.original.version}</span>}
      </span>
    ),
  }),
  col.accessor("jobNumber", { header: "Job ID", cell: ({ row }) => <span className="font-mono whitespace-nowrap">{row.original.jobNumber}</span> }),
  col.accessor("customerName", {
    header: "Customer & Vehicle",
    cell: ({ row }) => (
      <div className="min-w-0">
        <div>{row.original.customerName}</div>
        <div className="text-xs text-muted-foreground">
          {row.original.vehicle} · <span className="font-mono">{row.original.registrationNo}</span>
        </div>
      </div>
    ),
  }),
  col.accessor("labour", { header: "Labour", cell: ({ row }) => formatINR(row.original.labour / 100) }),
  col.accessor("parts", { header: "Parts", cell: ({ row }) => formatINR(row.original.parts / 100) }),
  col.accessor("total", { header: "Total", cell: ({ row }) => formatINR(row.original.total / 100) }),
  col.accessor("display", { header: "Status", cell: ({ row }) => <EstimateStatusBadge status={row.original.display} /> }),
  col.accessor("validUntil", {
    header: "Valid Until",
    cell: ({ row }) => <span className="whitespace-nowrap">{row.original.validUntil ? formatDate(row.original.validUntil) : "—"}</span>,
  }),
];

export function EstimatesTable({ rows, view, searching, canCreate }: { rows: EstimateListRow[]; view: EstimateView; searching: boolean; canCreate: boolean }) {
  const router = useRouter();
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      onRowClick={(r) => router.push(`/estimates/${r.id}`)}
      caption="Estimates"
      meta={{
        number: { sortKey: "number" },
        labour: { align: "right" },
        parts: { align: "right" },
        total: { align: "right", sortKey: "total" },
        validUntil: { sortKey: "valid" },
      }}
      empty={
        searching ? (
          <EmptyState icon={FileText} title="No estimates match" description="Try an estimate number, Job ID, customer, mobile or registration, or look under All." action={<ClearFiltersButton keep={["status"]} />} />
        ) : view !== "open" && view !== "all" ? (
          <EmptyState icon={FileText} title="No estimates with this status" description="Choose another tab to see the rest." />
        ) : (
          <EmptyState
            icon={FileText}
            title={view === "open" ? "No open estimates" : "No estimates yet"}
            description={
              view === "open"
                ? "Estimates stay here until the customer decides. Approved ones are on Job Cards and under Approved."
                : canCreate
                  ? "Create one for a checked-in vehicle, or use Send to Estimate on the check-in."
                  : "Estimates appear here once service advisors raise them."
            }
            action={
              canCreate ? (
                <Button variant="outline" asChild><Link href="/estimates/new">Create Estimate</Link></Button>
              ) : undefined
            }
          />
        )
      }
    />
  );
}
