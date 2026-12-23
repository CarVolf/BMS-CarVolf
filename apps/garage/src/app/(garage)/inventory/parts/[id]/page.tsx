import type { Metadata } from "next";
import Link from "next/link";
import { BatchesCard } from "@/features/inventory/batches/batches-card";
import { notFound } from "next/navigation";
import { History, Warehouse } from "lucide-react";
import { DetailList } from "@/components/layout/detail-list";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { archivedTag, stockStatus } from "@bms-carvolf/core/config/status";
import { PartDetailActions } from "@/features/inventory/parts/part-detail-actions";
import { getPart, partFormOptions } from "@bms-carvolf/core/features/inventory/parts/queries";
import { PART_TYPE_LABELS, partToInput, STOCK_REASON_LABELS } from "@bms-carvolf/core/features/inventory/parts/schemas";
import { formatDateTime, signedQty, stockView } from "@bms-carvolf/core/features/inventory/parts/stock-helpers";
import { can, hasModule } from "@bms-carvolf/authorization/access";
import { formatDate, formatINR } from "@bms-carvolf/utils/format";
import { unitName, formatQty, toMilli } from "@bms-carvolf/core/lib/quantity";
import { cn } from "@bms-carvolf/ui/utils";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

export const metadata: Metadata = { title: "Part" };

const money = (paise: number | null) => (paise == null ? null : formatINR(paise / 100));

/** Where a stock card reference opens, under /inventory. */
const LEDGER_LINKS = { purchase_order: "purchase-orders", stock_count: "counts", supplier_return: "returns", stock_transfer: "transfers" } as const;

export default async function PartPage({ params }: PageProps<"/inventory/parts/[id]">) {
  const ctx = await requireModule("inventory");
  const { id } = await params;
  const rights = { edit: can(ctx.access, "inventory", "edit"), delete: can(ctx.access, "inventory", "delete") };
  const [data, options] = await Promise.all([
    getPart(id),
    rights.edit ? partFormOptions() : Promise.resolve({ categories: [], brands: [], models: [] }),
  ]);
  if (!data) notFound();
  const p = data.part;
  // Archived (deleted with history kept): read-only, with Restore for anyone who can delete parts.
  const archivedAt = p.deletedAt;
  const here = data.levels.find((l) => l.branchId === data.activeBranch.id);
  const available = here?.available ?? "0";
  const track = data.trackQuantity;
  // Job cards reserve stock. Without them the column goes, unless some is still held by older ones.
  const hasJobs = hasModule(ctx.access, "job_sheets");
  const showReserved = hasJobs || data.levels.some((l) => toMilli(l.reserved) !== 0);
  const status = stockStatus[stockView({ available, reorderLevel: p.reorderLevel, isAvailable: p.isAvailable }, track).status];
  const fits = p.isUniversal ? "Universal" : data.models.map((m) => `${m.make} ${m.model}`).join(", ");

  return (
    <>
      <PageHeader back="/inventory/parts"
        title={p.name}
        description={[p.partNumber, p.category, p.brand].filter(Boolean).join(" · ")}
      />

      {/* Stock status and the part's actions share one row: status left, buttons right. */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {archivedAt ? (
            <>
              <StatusBadge tone={archivedTag.color}>{archivedTag.label}</StatusBadge>
              <span>Archived on {formatDate(archivedAt)}. Hidden from the catalogue and every part picker; its history is kept.</span>
            </>
          ) : (
          <>
          <StatusBadge tone={status.color}>{status.label}</StatusBadge>
          {track ? (
            <span className="tabular-nums">
              {formatQty(available, p.unit)} available at {data.activeBranch.name}
              {p.reorderLevel ? ` · reorder at ${formatQty(p.reorderLevel, p.unit)}` : ""}
            </span>
          ) : (
            <span>Marked by hand; this garage doesn&rsquo;t count stock.</span>
          )}
          </>
          )}
        </div>
        {(archivedAt ? rights.delete : rights.edit || rights.delete) && (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <PartDetailActions
              partId={p.id}
              name={p.name}
              partNumber={p.partNumber}
              defaults={partToInput(p, data.models.map((m) => m.id), here ?? null)}
              options={options}
              isAvailable={track ? null : p.isAvailable}
              adjustable={track ? { id: p.id, name: p.name, partNumber: p.partNumber, category: p.category ?? null, unit: p.unit, onHand: here?.onHand ?? "0", reserved: here?.reserved ?? "0" } : null}
              branchName={data.activeBranch.name}
              hasJobs={hasJobs}
              can={rights}
              archived={archivedAt != null}
            />
          </div>
        )}
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle>Details</CardTitle>
          </CardHeader>
          <CardContent>
            <DetailList
              items={[
                ["Part No.", <span key="n" className="font-mono">{p.partNumber}</span>],
                ["Type", PART_TYPE_LABELS[p.type]],
                ["Category", p.category],
                ["Brand", p.brand],
                ["Unit", unitName(p.unit)],
                ["HSN", p.hsnCode ? <span key="h" className="font-mono">{p.hsnCode}</span> : null],
                ["GST Rate", `${p.taxRate / 100}%`],
                ["Purchase Price", money(p.purchasePrice)],
                ["Selling Price", money(p.sellingPrice)],
                ["MRP", money(p.mrp)],
                ["Reorder Level", track && p.reorderLevel ? formatQty(p.reorderLevel, p.unit) : null],
                ["Max Level", track && p.maxLevel ? formatQty(p.maxLevel, p.unit) : null],
                ["Added On", formatDate(p.createdAt)],
                ["Last Updated", formatDate(p.updatedAt)],
                ["Archived On", archivedAt ? formatDate(archivedAt) : null],
              ]}
            />
            <div className="mt-4">
              <p className="text-xs text-muted-foreground">Fits</p>
              <p className="mt-0.5 text-sm text-foreground">{fits || "No models linked"}</p>
            </div>
            {p.description && <p className="mt-4 rounded-md bg-background p-3 text-sm whitespace-pre-line text-muted-foreground">{p.description}</p>}
          </CardContent>
        </Card>

        <Card className="gap-0 pb-0">
          <CardHeader className="pb-4">
            <CardTitle>{track ? "Stock by Branch" : "Store Location"}</CardTitle>
          </CardHeader>
          {!track ? (
            data.levels.some((l) => l.rack || l.shelf) ? (
              <Table label="Store location">
                <TableHeader>
                  <TableRow className="border-t">
                    <TableHead>Branch</TableHead>
                    <TableHead>Rack / Shelf</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.levels.filter((l) => l.rack || l.shelf).map((l) => (
                    <TableRow key={l.branchId}>
                      <TableCell className="whitespace-nowrap">{l.branchName}</TableCell>
                      <TableCell>{[l.rack, l.shelf].filter(Boolean).join(" / ")}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <EmptyState icon={Warehouse} title="No rack or shelf set" description="Set where the part sits with Edit." />
            )
          ) : data.levels.length === 0 ? (
            <EmptyState icon={Warehouse} title="No stock recorded" description="Stock appears here after an opening entry, a receipt or an adjustment." />
          ) : (
            <Table label="Stock by branch">
              <TableHeader>
                <TableRow className="border-t">
                  <TableHead>Branch</TableHead>
                  <TableHead className="text-right">On Hand</TableHead>
                  {showReserved && <TableHead className="text-right">Reserved</TableHead>}
                  {showReserved && <TableHead className="text-right">Available</TableHead>}
                  <TableHead>Rack / Shelf</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.levels.map((l) => (
                  <TableRow key={l.branchId}>
                    <TableCell className="whitespace-nowrap">
                      {l.branchName}
                      {l.branchId === data.activeBranch.id && <span className="ml-1.5 text-xs text-muted-foreground">(current)</span>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">{formatQty(l.onHand, p.unit)}</TableCell>
                    {showReserved && <TableCell className="text-right tabular-nums whitespace-nowrap">{formatQty(l.reserved, p.unit)}</TableCell>}
                    {showReserved && <TableCell className="text-right tabular-nums whitespace-nowrap">{formatQty(l.available, p.unit)}</TableCell>}
                    <TableCell>{[l.rack, l.shelf].filter(Boolean).join(" / ") || "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>
      </div>

      {data.batches && <BatchesCard partId={p.id} name={p.name} unit={p.unit} branchName={data.activeBranch.name} onHand={here?.onHand ?? "0"} batches={data.batches} canEdit={rights.edit && !archivedAt} />}

      {track && (
      <Card id="stock-card" className="mt-4 scroll-mt-4 gap-0 pb-0">
        <CardHeader className="pb-4">
          <CardTitle>Stock Card</CardTitle>
          <CardDescription>Every movement at {data.activeBranch.name}, newest first, with the balance after each.</CardDescription>
        </CardHeader>
        {data.ledger.length === 0 ? (
          <EmptyState icon={History} title="No movements yet" description={hasJobs ? "Opening stock, receipts, adjustments and job card issues are recorded here." : "Opening stock, receipts, adjustments and counter sales are recorded here."} />
        ) : (
          <Table label="Stock card">
            <TableHeader>
              <TableRow className="border-t">
                <TableHead>When</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Reference</TableHead>
                <TableHead className="text-right">Qty</TableHead>
                <TableHead className="text-right">Balance</TableHead>
                <TableHead>By</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
                {data.ledger.map((m) => (
                  <TableRow key={m.id} className="[&>td]:align-top">
                    <TableCell className="tabular-nums whitespace-nowrap">{formatDateTime(m.createdAt)}</TableCell>
                    <TableCell className="min-w-40">
                      {STOCK_REASON_LABELS[m.reason]}
                      {m.note && m.note !== m.ref?.label && <p className="text-xs text-muted-foreground">{m.note}</p>}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {m.ref && m.ref.kind in LEDGER_LINKS && "id" in m.ref ? (
                        <Link href={`/inventory/${LEDGER_LINKS[m.ref.kind]}/${m.ref.id}`} {...NEW_TAB} className="font-mono text-primary hover:underline">
                          {m.ref.label}
                        </Link>
                      ) : m.ref ? (
                        <span className={cn(m.ref.kind === "work_order" && "font-mono")}>{m.ref.label}</span>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className={cn("text-right tabular-nums whitespace-nowrap", toMilli(m.quantity) < 0 ? "text-destructive" : "text-foreground")}>
                      {signedQty(m.quantity)} {unitName(p.unit).toLowerCase()}
                    </TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">{formatQty(m.balance, p.unit)}</TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">{m.by ?? "System"}</TableCell>
                  </TableRow>
                ))}
            </TableBody>
          </Table>
        )}
      </Card>
      )}
    </>
  );
}
