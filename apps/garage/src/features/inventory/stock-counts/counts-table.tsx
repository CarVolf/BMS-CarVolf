"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ClipboardCheck } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import { columnHelper, DataTable, type Columns } from "@/components/data-table/data-table";
import { EmptyState } from "@/components/layout/empty-state";
import type { CountRow } from "@bms-carvolf/core/features/inventory/stock-counts/queries";
import { COUNT_KIND_LABELS, countTag } from "@bms-carvolf/core/features/inventory/stock-counts/schemas";
import { formatDate, formatNumber } from "@bms-carvolf/utils/format";

const col = columnHelper<CountRow>();

const columns: Columns<CountRow> = [
  col.accessor("number", {
    header: "Count No.",
    cell: ({ row }) => (
      <Link href={`/inventory/counts/${row.original.id}`} className="font-mono hover:underline">
        {row.original.number}
      </Link>
    ),
  }),
  col.accessor("startedAt", {
    header: "Started",
    cell: ({ row }) => (
      <div>
        <div className="whitespace-nowrap">{formatDate(row.original.startedAt)}</div>
        {row.original.startedBy && <div className="text-xs text-muted-foreground">{row.original.startedBy}</div>}
      </div>
    ),
  }),
  col.accessor("kind", {
    header: "Covers",
    cell: ({ row }) => <span className="line-clamp-2">{row.original.categories?.join(", ") ?? COUNT_KIND_LABELS[row.original.kind]}</span>,
  }),
  col.accessor("counted", { header: "Counted", cell: ({ row }) => formatNumber(row.original.counted) }),
  col.accessor("differences", { header: "Differences", cell: ({ row }) => (row.original.kind === "opening" ? <span className="text-muted-foreground">—</span> : formatNumber(row.original.differences)) }),
  col.accessor("status", {
    header: "Status",
    cell: ({ row }) => {
      const tag = countTag(row.original);
      return <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>;
    },
  }),
];

export function CountsTable({ rows, filtered, opening }: { rows: CountRow[]; filtered: boolean; opening: boolean }) {
  const router = useRouter();
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      onRowClick={(r) => router.push(`/inventory/counts/${r.id}`)}
      caption="Stock counts"
      meta={{ counted: { align: "right", className: "tabular-nums" }, differences: { align: "right", className: "tabular-nums" } }}
      empty={
        filtered ? (
          <EmptyState icon={ClipboardCheck} title="No counts match" description="Try another count number, or clear the filters." action={<ClearFiltersButton />} />
        ) : (
          <EmptyState icon={ClipboardCheck} title="No stock counts yet" description={opening ? "Count every part on the shelves. Work can go on meanwhile." : "Count the shelves and correct the difference. Stock changes only when a count is approved."} />
        )
      }
    />
  );
}
