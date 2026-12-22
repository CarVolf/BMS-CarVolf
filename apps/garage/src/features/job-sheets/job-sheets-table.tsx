"use client";

import { useRouter } from "next/navigation";
import { Wrench } from "lucide-react";
import { columnHelper, DataTable, type Columns } from "@/components/data-table/data-table";
import { EmptyState } from "@/components/layout/empty-state";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { workOrderStatus } from "@bms-carvolf/core/config/status";
import { formatDate, formatDateTime, formatINR } from "@bms-carvolf/utils/format";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import type { JobSheetRow } from "@bms-carvolf/core/features/job-sheets/queries";
import { isProductKey, productDef } from "@bms-carvolf/config/products";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";

const col = columnHelper<JobSheetRow>();

// Columns follow the reference flow: Job ID · Customer · Vehicle · Status · Assigned To · Start Date · Amount.
const columns: Columns<JobSheetRow> = [
  col.accessor("jobNumber", {
    header: "Job Card No.",
    cell: ({ row }) => (
      <div className="whitespace-nowrap">
        <div className="font-mono">{row.original.number}</div>
        <div className="font-mono text-xs text-muted-foreground">{row.original.jobNumber}</div>
      </div>
    ),
  }),
  col.accessor("customerName", {
    header: "Customer",
    cell: ({ row }) => (
      <div className="min-w-32">
        <div>{row.original.customerName}</div>
        <div className="text-xs tabular-nums text-muted-foreground">{formatMobile(row.original.customerPhone)}</div>
      </div>
    ),
  }),
  col.accessor("vehicle", {
    header: "Vehicle",
    cell: ({ row }) => (
      <div className="min-w-36">
        <div>{row.original.vehicle}</div>
        <div className="font-mono text-xs text-muted-foreground">{row.original.registrationNo}</div>
      </div>
    ),
  }),
  col.accessor("status", {
    header: "Status",
    cell: ({ row }) => {
      const tag = workOrderStatus[row.original.status];
      return (
        <div className="flex flex-col items-start gap-1">
          <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>
          {row.original.overdue && <span className="text-xs whitespace-nowrap text-destructive">Overdue{row.original.expectedDeliveryAt ? ` · due ${formatDate(row.original.expectedDeliveryAt)}` : ""}</span>}
        </div>
      );
    },
  }),
  col.accessor("engineer", { header: "Assigned To", cell: ({ row }) => row.original.engineer ?? <span className="whitespace-nowrap text-muted-foreground">Not assigned</span> }),
  col.accessor("startedAt", {
    header: "Start Date",
    cell: ({ row }) => <span className="whitespace-nowrap">{row.original.startedAt ? formatDateTime(row.original.startedAt) : <span className="text-muted-foreground">Not started</span>}</span>,
  }),
  col.accessor("estimatedTotal", { header: "Amount", cell: ({ row }) => <span className="tabular-nums whitespace-nowrap">{formatINR(row.original.estimatedTotal / 100)}</span> }),
];

/** Shown only where the branch has more than one line with job cards. */
const lineColumn: Columns<JobSheetRow>[number] = col.accessor("productKey", {
  header: "Product Line",
  cell: ({ row }) => <span className="whitespace-nowrap">{isProductKey(row.original.productKey) ? productDef(row.original.productKey).label : row.original.productKey}</span>,
});
const columnsWithLine: Columns<JobSheetRow> = [...columns.slice(0, 3), lineColumn, ...columns.slice(3)];

export function JobSheetsTable({ rows, filtered, mine, canCreate = false, showLine = false }: { rows: JobSheetRow[]; filtered: boolean; mine: boolean; canCreate?: boolean; showLine?: boolean }) {
  const router = useRouter();
  return (
    <DataTable
      columns={showLine ? columnsWithLine : columns}
      data={rows}
      getRowId={(r) => r.id}
      onRowClick={(r) => router.push(`/job-sheets/${r.id}`)}
      caption="Job Cards"
      meta={{
        jobNumber: { sortKey: "number" },
        startedAt: { sortKey: "started" },
        estimatedTotal: { align: "right", sortKey: "total" },
      }}
      empty={
        filtered ? (
          <EmptyState
            icon={Wrench}
            title={mine ? "None of your Job Cards match" : "No Job Cards match"}
            description="Try a job card number, Job ID, registration number or customer name, or clear the filters." action={<ClearFiltersButton />}
          />
        ) : (
          <EmptyState
            icon={Wrench}
            title="No Job Cards here"
            description={canCreate ? "Use Create Job Card for a vehicle in the workshop. Completed inspections and approved estimates open one too." : "A Job Card opens when one is created, an inspection is completed or an estimate is approved."}
          />
        )
      }
    />
  );
}
