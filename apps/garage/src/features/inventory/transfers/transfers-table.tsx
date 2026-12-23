"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeftRight } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import { columnHelper, DataTable, type Columns } from "@/components/data-table/data-table";
import { EmptyState } from "@/components/layout/empty-state";
import { transferTag } from "@bms-carvolf/core/config/status";
import type { TransferRow } from "@bms-carvolf/core/features/inventory/transfers/queries";
import { formatDate, formatNumber } from "@bms-carvolf/utils/format";

const col = columnHelper<TransferRow>();

const columns: Columns<TransferRow> = [
  col.accessor("number", {
    header: "Transfer No.",
    cell: ({ row }) => (
      <Link href={`/inventory/transfers/${row.original.id}`} className="font-mono hover:underline">
        {row.original.number}
      </Link>
    ),
  }),
  col.accessor("date", { header: "Date", cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.date)}</span> }),
  col.accessor("from", { header: "From" }),
  col.accessor("to", { header: "To" }),
  col.accessor("items", { header: "Parts", cell: ({ row }) => formatNumber(row.original.items) }),
  col.accessor("status", {
    header: "Status",
    cell: ({ row }) => {
      const tag = transferTag(row.original);
      return <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>;
    },
  }),
];

export function TransfersTable({ rows, filtered }: { rows: TransferRow[]; filtered: boolean }) {
  const router = useRouter();
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      onRowClick={(r) => router.push(`/inventory/transfers/${r.id}`)}
      caption="Branch transfers"
      meta={{ items: { align: "right" } }}
      empty={
        filtered ? (
          <EmptyState icon={ArrowLeftRight} title="No transfers match" description="Try another transfer number or part, or clear the filters." action={<ClearFiltersButton />} />
        ) : (
          <EmptyState icon={ArrowLeftRight} title="No transfers yet" description="Send parts from one branch to another. They show as on the way until the other branch receives them." />
        )
      }
    />
  );
}
