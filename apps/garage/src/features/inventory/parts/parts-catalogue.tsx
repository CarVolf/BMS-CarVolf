"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Archive, ArchiveRestore, CircleCheck, CircleSlash, Download, MoreHorizontal, Package, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Button } from "@bms-carvolf/ui/button";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@bms-carvolf/ui/dropdown-menu";
import { columnHelper, DataTable, type Columns } from "@/components/data-table/data-table";
import { ExportCsvButton } from "@/components/data-table/export-button";
import { EmptyState } from "@/components/layout/empty-state";
import { stockStatus } from "@bms-carvolf/core/config/status";
import { formatDate, formatINR, formatNumber } from "@bms-carvolf/utils/format";
import { formatQty } from "@bms-carvolf/core/lib/quantity";
import { loadPartForEdit, restoreParts, setPartAvailability, type BulkDeleteInput } from "@bms-carvolf/core/features/inventory/parts/actions";
import { AdjustStockDialog } from "./adjust-stock-dialog";
import { ImportFromMasterDialog } from "./import-dialog";
import { PartForm } from "./part-form";
import { RemovePartsDialog } from "./remove-parts-dialog";
import type { AdjustablePart, PartFormOptions, PartRow } from "@bms-carvolf/core/features/inventory/parts/queries";
import type { PartInput } from "@bms-carvolf/core/features/inventory/parts/schemas";
import { fitsLabel, stockView } from "@bms-carvolf/core/features/inventory/parts/stock-helpers";
import { Presence } from "@bms-carvolf/ui/presence";
import { PresenceFor } from "@bms-carvolf/ui/presence-for";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";

type Rights = { create: boolean; edit: boolean; export: boolean; delete: boolean };
/** trackQuantity off (Track Inventory on the Parts Catalogue): no quantities, no Adjust Stock; parts are marked In Stock / Out of Stock by hand. */
type Shared = { options: PartFormOptions; parts: AdjustablePart[]; branchName: string; can: Rights; trackQuantity: boolean; hasJobs: boolean };

const col = columnHelper<PartRow>();

/** Header buttons: Export, Adjust Stock, Add Part (each only with its right). */
export function PartsHeaderActions({ options, parts, branchName, can, trackQuantity, hasJobs }: Shared) {
  const params = useSearchParams();
  const [addOpen, setAddOpen] = useState(false);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  return (
    <>
      {can.export && <ExportCsvButton href="/inventory/parts/export" params={params} />}
      {can.edit && trackQuantity && (
        <Button variant="outline" onClick={() => setAdjustOpen(true)}>
          <SlidersHorizontal />
          Adjust Stock
        </Button>
      )}
      {can.create && (
        <Button variant="outline" onClick={() => setImportOpen(true)}>
          <Download />
          Import from CarVolf
        </Button>
      )}
      {can.create && (
        <Button onClick={() => setAddOpen(true)}>
          <Plus />
          Add Part
        </Button>
      )}
      <Presence open={addOpen}>{(o) => <PartForm open={o} onOpenChange={setAddOpen} options={options} branchName={branchName} trackQuantity={trackQuantity} />}</Presence>
      <Presence open={importOpen}>{(o) => <ImportFromMasterDialog open={o} onOpenChange={setImportOpen} branchName={branchName} />}</Presence>
      <Presence open={adjustOpen}>{(o) => <AdjustStockDialog open={o} onOpenChange={setAdjustOpen} parts={parts} branchName={branchName} hasJobs={hasJobs} />}</Presence>
    </>
  );
}

/** Rows picked for a bulk action. Tied to the rows it was made on, so paging, filtering or a refresh clears it. */
type Selection = { rows: PartRow[]; ids: ReadonlySet<string>; allMatching: boolean };

const EMPTY_SELECTION: BulkDeleteInput = { ids: [] };

const partsLabel = (n: number) => `${formatNumber(n)} ${n === 1 ? "part" : "parts"}`;

/** `archived`: the Archived view, where parts can only be restored. */
export function PartsTable({
  rows,
  total,
  filtered,
  archived = false,
  options,
  parts,
  branchName,
  can,
  trackQuantity,
  hasJobs,
}: Shared & { rows: PartRow[]; total: number; filtered: boolean; archived?: boolean }) {
  const router = useRouter();
  const params = useSearchParams();
  const [selection, setSelection] = useState<Selection>({ rows, ids: new Set(), allMatching: false });
  const current = selection.rows === rows ? selection : { rows, ids: new Set<string>(), allMatching: false };
  const selectedIds = current.ids;
  const allOnPage = rows.length > 0 && rows.every((r) => selectedIds.has(r.id));
  const someOnPage = rows.some((r) => selectedIds.has(r.id));
  const selectedCount = current.allMatching ? total : selectedIds.size;
  // Kept after closing so the dialog doesn't change while it animates out.
  const [removal, setRemoval] = useState<{ open: boolean; input: BulkDeleteInput; count: number }>({ open: false, input: EMPTY_SELECTION, count: 0 });
  const [restoring, startRestore] = useTransition();
  const [marking, startMark] = useTransition();
  const canMark = can.edit && !trackQuantity && !archived;

  const markAvailability = (ids: string[], available: boolean, after?: () => void) =>
    startMark(async () => {
      const r = await setPartAvailability({ ids, available });
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      after?.();
      router.refresh();
    });

  const toggleRow = (id: string, on: boolean) => {
    const ids = new Set(selectedIds);
    if (on) ids.add(id);
    else ids.delete(id);
    setSelection({ rows, ids, allMatching: false });
  };
  const togglePage = (on: boolean) => setSelection({ rows, ids: on ? new Set(rows.map((r) => r.id)) : new Set(), allMatching: false });
  const clear = () => setSelection({ rows, ids: new Set(), allMatching: false });

  const openDelete = () => {
    const get = (k: string) => params.get(k) ?? undefined;
    setRemoval({
      open: true,
      count: selectedCount,
      input: current.allMatching
        ? { matching: { q: get("q"), category: get("category"), brand: get("brand"), make: get("make"), model: get("model"), stock: get("stock") } }
        : { ids: [...selectedIds] },
    });
  };
  const restore = (ids: string[]) =>
    startRestore(async () => {
      const r = await restoreParts({ ids });
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      clear();
      router.refresh();
    });
  const [editing, setEditing] = useState<{ id: string; defaults: PartInput } | null>(null);
  const [adjusting, setAdjusting] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [, startTransition] = useTransition();

  const columns = useMemo<Columns<PartRow>>(() => {
    function openEdit(id: string) {
      startTransition(async () => {
        const r = await loadPartForEdit(id);
        if (!r.ok) {
          toast.error(r.message);
          return;
        }
        setEditing({ id, defaults: r.data });
      });
    }
    const select = col.display({
      id: "select",
      header: () => (
        <Checkbox
          aria-label="Select all parts on this page"
          checked={allOnPage ? true : someOnPage ? "indeterminate" : false}
          disabled={rows.length === 0}
          onCheckedChange={(v) => togglePage(v === true)}
        />
      ),
      cell: ({ row }) => (
        <Checkbox aria-label={`Select ${row.original.name}`} checked={selectedIds.has(row.original.id)} onCheckedChange={(v) => toggleRow(row.original.id, v === true)} />
      ),
    });
    return [
      ...(can.delete || canMark ? [select] : []),
      col.accessor("name", {
        header: "Part",
        cell: ({ row }) => (
          <div className="min-w-48">
            <Link href={`/inventory/parts/${row.original.id}`} className="text-sm font-medium text-foreground hover:underline">
              {row.original.name}
            </Link>
            <div className="text-xs text-muted-foreground">{fitsLabel(row.original.isUniversal, row.original.models)}</div>
          </div>
        ),
      }),
      col.accessor("category", { header: "Category", cell: ({ row }) => row.original.category ?? "—" }),
      col.accessor("brand", { header: "Brand", cell: ({ row }) => row.original.brand ?? "—" }),
      col.accessor("partNumber", { header: "Part No.", cell: ({ row }) => <span className="font-mono text-sm">{row.original.partNumber}</span> }),
      col.accessor("sellingPrice", { header: "Price", cell: ({ row }) => formatINR(row.original.sellingPrice / 100) }),
      ...(trackQuantity && !archived
        ? [col.accessor("available", { header: "Available", cell: ({ row }) => formatQty(row.original.available, row.original.unit) })]
        : []),
      archived
        ? col.accessor("archivedAt", { header: "Archived", cell: ({ row }) => (row.original.archivedAt ? formatDate(row.original.archivedAt) : "—") })
        : col.display({
            id: "status",
            header: "Status",
            cell: ({ row }) => {
              const s = stockStatus[stockView(row.original, trackQuantity).status];
              return <StatusBadge tone={s.color}>{s.label}</StatusBadge>;
            },
          }),
      col.display({
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        cell: ({ row }) => (
          <div className="flex justify-end" onClick={(e) => e.stopPropagation()}>
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${row.original.name}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {archived ? (
                  <>
                    {can.delete && <DropdownMenuItem onClick={() => restore([row.original.id])}>Restore</DropdownMenuItem>}
                    {trackQuantity && <DropdownMenuItem onClick={() => router.push(`/inventory/parts/${row.original.id}#stock-card`)}>Stock Card</DropdownMenuItem>}
                  </>
                ) : (
                <>
                {can.edit && <DropdownMenuItem onClick={() => openEdit(row.original.id)}>Edit</DropdownMenuItem>}
                {trackQuantity ? (
                  <>
                    {can.edit && <DropdownMenuItem onClick={() => setAdjusting(row.original.id)}>Adjust Stock</DropdownMenuItem>}
                    <DropdownMenuItem onClick={() => router.push(`/inventory/parts/${row.original.id}#stock-card`)}>Stock Card</DropdownMenuItem>
                  </>
                ) : (
                  canMark && (
                    <DropdownMenuItem onClick={() => markAvailability([row.original.id], !row.original.isAvailable)}>
                      {row.original.isAvailable ? "Mark Out of Stock" : "Mark In Stock"}
                    </DropdownMenuItem>
                  )
                )}
                </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ),
      }),
    ];
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the toggles read the selection deps below
  }, [can.edit, can.delete, canMark, trackQuantity, archived, router, rows, selectedIds, allOnPage, someOnPage]);

  // Restore works on picked rows only, so the Archived view never offers "select all matching".
  const pageOnly = !archived && allOnPage && !current.allMatching && total > rows.length;
  return (
    <>
      {(can.delete || canMark) && selectedCount > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-ui-border-base px-4 py-2 text-sm">
          <span className="font-medium">{partsLabel(selectedCount)} selected</span>
          {pageOnly && (
            <Button variant="link" size="sm" className="h-auto px-0" onClick={() => setSelection({ rows, ids: selectedIds, allMatching: true })}>
              {`Select All ${formatNumber(total)} ${filtered ? "Matching " : ""}${total === 1 ? "Part" : "Parts"}`}
            </Button>
          )}
          {current.allMatching && <span className="text-muted-foreground">Includes every {filtered ? "matching " : ""}part on all pages.</span>}
          <div className="ml-auto flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={clear}>
              Clear
            </Button>
            {canMark && !current.allMatching && (
              <>
                <Button variant="outline" size="sm" disabled={marking} onClick={() => markAvailability([...selectedIds], true, clear)}>
                  <CircleCheck />
                  Mark In Stock
                </Button>
                <Button variant="outline" size="sm" disabled={marking} onClick={() => markAvailability([...selectedIds], false, clear)}>
                  <CircleSlash />
                  Mark Out of Stock
                </Button>
              </>
            )}
            {can.delete && archived && (
              <Button variant="outline" size="sm" disabled={restoring} onClick={() => restore([...selectedIds])}>
                <ArchiveRestore />
                {restoring ? "Restoring\u2026" : "Restore Selected"}
              </Button>
            )}
            {can.delete && !archived && (
              <Button variant="outline" size="sm" onClick={openDelete}>
                <Trash2 />
                Delete Selected
              </Button>
            )}
          </div>
        </div>
      )}
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => r.id}
        onRowClick={(r) => router.push(`/inventory/parts/${r.id}`)}
        caption="Parts"
        meta={{
          name: { sortKey: "name" },
          partNumber: { sortKey: "number", className: "whitespace-nowrap" },
          sellingPrice: { align: "right", sortKey: "price", className: "whitespace-nowrap" },
          available: { align: "right", sortKey: "available", className: "whitespace-nowrap" },
          status: trackQuantity ? {} : { sortKey: "available" },
          select: { className: "w-10" },
          actions: { className: "w-12" },
        }}
        empty={
          archived ? (
            filtered ? (
              <EmptyState icon={Archive} title="No archived parts match" description="Try another name, part number or brand, or clear a filter." action={<ClearFiltersButton />} />
            ) : (
              <EmptyState icon={Archive} title="No archived parts" description="Deleted parts that have stock movements, purchase orders or documents are kept here, ready to restore." />
            )
          ) : filtered ? (
            <EmptyState icon={Package} title="No parts match these filters" description="Try another name, part number or brand, or clear a filter." action={<ClearFiltersButton />} />
          ) : (
            <EmptyState
              icon={Package}
              title="No parts yet"
              description={can.create ? (trackQuantity ? "Add your first part with its opening stock." : "Add your first part, or import parts from CarVolf.") : "Parts appear here once the store keeper adds them."}
              action={
                can.create ? (
                  <Button variant="outline" onClick={() => setAdding(true)}>
                    <Plus />
                    Add Part
                  </Button>
                ) : undefined
              }
            />
          )
        }
      />
      <RemovePartsDialog
        open={removal.open}
        onOpenChange={(open) => setRemoval((r) => ({ ...r, open }))}
        input={removal.input}
        count={removal.count}
        onDone={() => {
          clear();
          router.refresh();
        }}
      />
      <Presence open={adding}>{(o) => <PartForm open={o} onOpenChange={setAdding} options={options} branchName={branchName} trackQuantity={trackQuantity} />}</Presence>
      <PresenceFor value={editing}>
        {(row, o) => (
          <PartForm
            open={o}
            onOpenChange={(next) => !next && setEditing(null)}
            options={options}
            partId={row.id}
            defaults={row.defaults}
            branchName={branchName}
            trackQuantity={trackQuantity}
          />
        )}
      </PresenceFor>
      <PresenceFor value={adjusting}>
        {(id, o) => <AdjustStockDialog open={o} onOpenChange={(next) => !next && setAdjusting(null)} parts={parts} partId={id} branchName={branchName} hasJobs={hasJobs} />}
      </PresenceFor>
    </>
  );
}
