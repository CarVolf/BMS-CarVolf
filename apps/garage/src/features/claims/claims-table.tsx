"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ShieldCheck } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import { columnHelper, DataTable, type Columns } from "@/components/data-table/data-table";
import { EmptyState } from "@/components/layout/empty-state";
import { Button } from "@bms-carvolf/ui/button";
import type { ClaimRow } from "@bms-carvolf/core/features/claims/queries";
import { CLAIM_KINDS, CLAIM_STATUSES } from "@bms-carvolf/core/features/claims/schemas";
import { formatDate } from "@bms-carvolf/utils/format";

const col = columnHelper<ClaimRow>();

const columns: Columns<ClaimRow> = [
  col.accessor("number", {
    header: "Claim",
    cell: ({ row }) => (
      <div className="flex flex-col whitespace-nowrap">
        <Link href={`/claims/${row.original.id}`} className="font-mono hover:underline">
          {row.original.number}
        </Link>
        <span className="font-mono text-xs text-muted-foreground">{row.original.jobNumber}</span>
      </div>
    ),
  }),
  col.accessor("customerName", {
    header: "Customer & Vehicle",
    cell: ({ row }) => (
      <div className="flex flex-col">
        <span>{row.original.customerName}</span>
        <span className="text-xs text-muted-foreground">
          {row.original.vehicle} · <span className="font-mono">{row.original.registrationNo}</span>
        </span>
      </div>
    ),
  }),
  col.accessor("insurerName", {
    header: "Insurer",
    cell: ({ row }) => (
      <div className="flex flex-col">
        <span>{row.original.insurerName}</span>
        {row.original.insurerClaimNo && <span className="font-mono text-xs text-muted-foreground">{row.original.insurerClaimNo}</span>}
      </div>
    ),
  }),
  col.accessor("kind", { header: "Type", cell: ({ row }) => CLAIM_KINDS[row.original.kind] }),
  col.accessor("accidentOn", { header: "Accident", cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.accidentOn)}</span> }),
  col.accessor("openedAt", { header: "Opened", cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.openedAt)}</span> }),
  col.accessor("branchName", { header: "Branch" }),
  col.accessor("status", { header: "Status", cell: ({ row }) => <StatusBadge tone={CLAIM_STATUSES[row.original.status].tone}>{CLAIM_STATUSES[row.original.status].label}</StatusBadge> }),
];

export function ClaimsTable({ rows, filtered, canCreate }: { rows: ClaimRow[]; filtered: boolean; canCreate: boolean }) {
  const router = useRouter();
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      onRowClick={(r) => router.push(`/claims/${r.id}`)}
      caption="Insurance claims"
      meta={{ accidentOn: { sortKey: "accident" }, openedAt: { sortKey: "opened" } }}
      empty={
        filtered ? (
          <EmptyState icon={ShieldCheck} title="No claims match" description="Try a claim, policy or registration number, or clear the filters." action={<ClearFiltersButton />} />
        ) : (
          <EmptyState
            icon={ShieldCheck}
            title="No insurance claims yet"
            description="Open one when a customer brings in an accident car their insurer will pay for."
            action={canCreate ? <Button variant="outline" asChild><Link href="/claims/new">New Claim</Link></Button> : undefined}
          />
        )
      }
    />
  );
}
