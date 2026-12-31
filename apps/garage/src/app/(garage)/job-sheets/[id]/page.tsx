import { PointsText } from "@/components/forms/points-input";
import { BROUGHT_BY_LABELS, type BroughtByRelation } from "@bms-carvolf/core/features/job-sheets/create-schema";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ClipboardCheck, Lock } from "lucide-react";
import { DetailList } from "@/components/layout/detail-list";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { lineStock, partAvailability, purchaseOrderStatus, warrantyTag, workOrderStatus } from "@bms-carvolf/core/config/status";
import { lineStockOf } from "@bms-carvolf/core/features/job-sheets/line-stock";
import { JobStrip } from "@/features/jobs/job-strip";
import { JobTimeline } from "@/features/jobs/job-timeline";
import { CreatePoButton, RemoveLineButton } from "@/features/job-sheets/line-controls";
import { getJobSheet, jobSheetEditOptions, type JobSheetDetail } from "@bms-carvolf/core/features/job-sheets/queries";
import { AddLineButton } from "@/features/job-sheets/quick-actions";
import { repairTimes, type Span } from "@bms-carvolf/core/features/job-sheets/repair-time";
import { SheetActions } from "@/features/job-sheets/sheet-actions";
import { AssignButton, InstructionsForm, Recommendations } from "@/features/job-sheets/sheet-forms";
import { SheetProgress } from "@/features/job-sheets/sheet-progress";
import { InspectionCardActions, InspectionPointList } from "@/features/job-sheets/inspection-points";
import { CarSizeSelect } from "@/features/job-sheets/car-size-select";
import { ConditionPhotos } from "@/features/job-sheets/condition-photos";
import { splitPoints } from "@bms-carvolf/core/features/job-sheets/photos";
import { jobProducts, productLabel, type ProductKey } from "@bms-carvolf/config/products";
import { qrSvg } from "@bms-carvolf/core/features/vehicles/qr";
import { garageAppUrl } from "@bms-carvolf/core/env";
import { AddRequestButton } from "@/features/job-sheets/add-request";
import { TaskList } from "@/features/job-sheets/task-list";
import { formatRateBp } from "@bms-carvolf/core/features/settings/settings-schemas";
import { can, hasFeature } from "@bms-carvolf/authorization/access";
import { formatDate, formatDateTime, formatDuration, formatINR } from "@bms-carvolf/utils/format";
import { documentTotals } from "@bms-carvolf/core/lib/money";
import { formatQty, toMilli } from "@bms-carvolf/core/lib/quantity";
import { SuperAdminDeleteButton } from "@/features/platform/support/erase-ui";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

export const metadata: Metadata = { title: "Job Card" };

type Line = JobSheetDetail["lines"][number];

/** "2 hr 10 min" with its start and end, or "45 min so far" while the span is still running. */
function spanValue(span: Span | null, none: string) {
  if (!span) return <span className="text-muted-foreground">{none}</span>;
  return (
    <span className="flex flex-col">
      <span className="tabular-nums font-medium">
        {formatDuration(span.minutes)}
        {span.running && " so far"}
      </span>
      <span className="text-xs text-muted-foreground">
        {formatDateTime(span.from)} → {span.to ? formatDateTime(span.to) : "now"}
      </span>
    </span>
  );
}

const OPEN_STATUSES = ["received", "in_progress", "awaiting_parts", "paused"];
const OPEN_PO = ["draft", "pending", "partially_received"];

/** "2026-11-14" and "17:30" in India time, for the assign form. */
function indiaParts(d: Date | string | null) {
  if (!d) return { date: "", time: "" };
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(d));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const mins = Number(get("minute"));
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${mins < 30 ? "00" : "30"}` };
}

export default async function JobSheetPage({ params }: PageProps<"/job-sheets/[id]">) {
  const ctx = await requireModule("job_sheets");
  const { id } = await params;
  await connection(); // elapsed time is relative to now
  const data = await getJobSheet(id);
  if (!data) notFound();
  const { wo, job } = data;
  const options = await jobSheetEditOptions(job.branchId, wo.jobId);
  const now = new Date();
  const photos = splitPoints(data.inspectionPoints);
  const detailing = data.productKey === "detailing";
  const twoLines = jobProducts(ctx.branchProducts ?? []).length > 1;

  const canEdit = can(ctx.access, "job_sheets", "edit");
  const canInspect = canEdit && !wo.isLocked && !["delivered", "rwr", "cancelled"].includes(wo.status);
  const inspectUrl = new URL(`/job-sheets/${wo.id}/inspect`, garageAppUrl()).toString();
  const inspectQr = await qrSvg(inspectUrl);
  const qcOn = ctx.access.modules.includes("qc");
  const editable = canEdit && !wo.isLocked && OPEN_STATUSES.includes(wo.status);
  const canCreatePo = can(ctx.access, "inventory", "create");
  const canSeePo = can(ctx.access, "inventory", "view");

  const tasksDone = data.tasks.filter((t) => t.status === "done" || t.status === "skipped").length;
  const openTasks = data.tasks.length - tasksDone;
  const remainingMinutes = data.tasks.filter((t) => t.status === "pending" || t.status === "in_progress").reduce((n, t) => n + (t.estimatedMinutes ?? 0), 0);
  const elapsed = wo.startedAt ? (new Date(wo.completedAt ?? now).getTime() - new Date(wo.startedAt).getTime()) / 60_000 : null;
  const times = repairTimes({
    createdAt: wo.createdAt,
    completedAt: wo.completedAt,
    closedWithoutWork: wo.status === "rwr" || wo.status === "cancelled",
    readyAt: data.readyAt,
    deliveredAt: data.deliveredAt,
    stage: job.stage,
    now,
  });
  const overdue = !!wo.expectedDeliveryAt && new Date(wo.expectedDeliveryAt) < now && OPEN_STATUSES.concat("awaiting_qc").includes(wo.status);

  const partLines = data.lines.filter((l) => l.kind === "part");
  const serviceLines = data.lines.filter((l) => l.kind === "service");
  const servicesOn = hasFeature(ctx.access, "job_services");
  const showServices = servicesOn || serviceLines.length > 0;
  const otherLines = data.lines.filter((l) => l.kind === "labour" || l.kind === "other");
  const pendingParts = partLines.filter((l) => l.availability === "pending").length;
  const openPos = data.purchaseOrders.filter((p) => OPEN_PO.includes(p.status));
  // Every stocked part gets a PO; this counts the ones not on any (the automatic PO could not be written, e.g. a part since deleted).
  const unordered = partLines.filter((l) => l.partId && l.availability && !data.purchaseOrders.some((p) => p.status !== "cancelled" && p.partIds.includes(l.partId!))).length;
  const totals = documentTotals(data.lines.map((l) => ({ quantity: toMilli(l.quantity) / 1000, unitPrice: l.unitPrice, discount: l.discount, taxRate: l.taxRate })));
  const tag = workOrderStatus[wo.status];
  const expected = indiaParts(wo.expectedDeliveryAt);

  const poFor = (l: Line) => (l.partId ? data.purchaseOrders.filter((p) => p.partIds.includes(l.partId!)) : []);

  // Labour is one price per line, so its table drops Qty, unless an older line was billed by the hour.
  const amountTable = (lines: Line[], opts: { parts?: boolean; single?: boolean; empty: string }) => {
    const showQty = !opts.single || lines.some((l) => toMilli(l.quantity) !== 1000);
    return lines.length === 0 ? (
      <p className="px-4 pb-4 text-sm text-muted-foreground">{opts.empty}</p>
    ) : (
      <Table label={opts.parts ? "Parts" : "Services and labour"}>
          <TableHeader>
            <TableRow className="border-t">
              <TableHead>{opts.parts ? "Part" : "Description"}</TableHead>
              {opts.parts && <TableHead>Availability</TableHead>}
              {showQty && <TableHead className="text-right">Qty</TableHead>}
              <TableHead className="text-right">{showQty ? "Rate" : "Price"}</TableHead>
              <TableHead className="text-right">GST</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              {editable && (
                <TableHead className="w-12 px-2">
                  <span className="sr-only">Actions</span>
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.map((l) => {
              const av = l.availability ? partAvailability[l.availability] : null;
              const stock = lineStockOf(l);
              const pos = poFor(l);
              return (
                <TableRow key={l.id}>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                      {l.description}
                      {l.underWarranty && <StatusBadge tone={warrantyTag.color}>{warrantyTag.label}</StatusBadge>}
                    </div>
                    {(l.partNumber || l.hsnSac) && (
                      <div className="text-xs text-muted-foreground">
                        {l.partNumber && <span className="font-mono">{l.partNumber}</span>}
                        {l.partNumber && l.hsnSac && " · "}
                        {l.hsnSac && <>HSN/SAC <span className="font-mono">{l.hsnSac}</span></>}
                      </div>
                    )}
                  </TableCell>
                  {opts.parts && (
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {stock && <StatusBadge tone={lineStock[stock].color}>{lineStock[stock].label}</StatusBadge>}
                        {av ? (
                          <StatusBadge tone={av.color}>{av.label}</StatusBadge>
                        ) : (
                          // No stock held: an outside part (billed, never from stock) or an inventory part whose hold was let go.
                          <span className="text-muted-foreground">{l.partId ? "Released" : "Outside Part"}</span>
                        )}
                        {pos.map((p) =>
                          canSeePo ? (
                            <StatusBadge key={p.id} tone={purchaseOrderStatus[p.status].color} asChild><Link href={`/inventory/purchase-orders/${p.id}`} {...NEW_TAB}>{p.number}</Link></StatusBadge>
                          ) : (
                            <StatusBadge key={p.id} tone={purchaseOrderStatus[p.status].color}>
                              {p.number}
                            </StatusBadge>
                          ),
                        )}
                      </div>
                      {l.availability === "pending" && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          Reserved {formatQty(l.reservedQuantity)} of {formatQty(l.quantity, l.unit)}
                        </p>
                      )}
                    </TableCell>
                  )}
                  {showQty && <TableCell className="text-right tabular-nums whitespace-nowrap">{formatQty(l.quantity, l.unit)}</TableCell>}
                  <TableCell className="text-right tabular-nums whitespace-nowrap">{formatINR(l.unitPrice / 100)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatRateBp(l.taxRate)}</TableCell>
                  <TableCell className="text-right tabular-nums whitespace-nowrap">
                    {formatINR(l.total / 100)}
                    {l.discount > 0 && <div className="text-xs text-muted-foreground">incl. −{formatINR(l.discount / 100)}</div>}
                  </TableCell>
                  {editable && (
                    <TableCell className="px-2 py-1 text-right">{l.availability !== "issued" && <RemoveLineButton woId={wo.id} lineId={l.id} description={l.description} />}</TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
      </Table>
    );
  };

  return (
    <>
      <PageHeader back="/job-sheets"
        title={wo.number}
        description={
          <>
            <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>
            <span>
              {job.vehicle.make} {job.vehicle.model} · {job.vehicle.registrationNo} · {job.customer.name}
              {job.broughtBy && (
                <>
                  {" "}
                  · Brought by {job.broughtBy.name}
                  {job.broughtBy.relation ? ` (${BROUGHT_BY_LABELS[job.broughtBy.relation as BroughtByRelation] ?? job.broughtBy.relation})` : ""}
                </>
              )}
            </span>
          </>
        }
        actions={
          <>
          <SheetActions
            woId={wo.id}
            number={wo.number}
            status={wo.status}
            isLocked={wo.isLocked}
            openTasks={openTasks}
            pendingParts={pendingParts}
            qc={qcOn}
            can={{ edit: canEdit, reopen: can(ctx.access, "job_sheets", "settings"), rwr: can(ctx.access, "rwr", "create"), forceClose: canEdit && can(ctx.access, "job_sheets", "settings") }}
          />
            {ctx.support && <SuperAdminDeleteButton kind="service_order" id={wo.id} number={wo.number} />}
          </>
        }
      />

      <div className="mb-4 flex flex-col gap-4">
        <Card>
          <CardContent className="flex flex-col gap-4">
            <SheetProgress status={wo.status} qc={qcOn} />
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:grid-cols-5">
              <div>
                <dt className="text-xs text-muted-foreground">Elapsed</dt>
                <dd className="text-sm font-medium tabular-nums">{elapsed != null ? formatDuration(elapsed) : "Not started"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Est. Remaining</dt>
                <dd className="text-sm font-medium tabular-nums">{openTasks === 0 ? "—" : remainingMinutes > 0 ? formatDuration(remainingMinutes) : "Not estimated"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Requested Service</dt>
                <dd className="text-sm font-medium tabular-nums">
                  {tasksDone}/{data.tasks.length} done
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Bay</dt>
                <dd className="text-sm font-medium">{data.bayName ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Engineer</dt>
                <dd className="text-sm font-medium">{data.engineer ?? "Not assigned"}</dd>
              </div>
            </dl>
          </CardContent>
        </Card>
        <JobStrip job={job} call />
        {wo.isLocked && (
          <p className="flex items-center gap-2 rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
            <Lock className="size-4 text-muted-foreground" aria-hidden />
            Completed {wo.completedAt ? formatDateTime(wo.completedAt) : ""} and locked. Reopening needs the Job Cards settings right.
          </p>
        )}
        {wo.status === "awaiting_qc" && (
          <p className="flex items-center gap-2 rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
            <ClipboardCheck className="size-4 text-muted-foreground" aria-hidden />
            Work is complete and waiting for the QC inspector.
          </p>
        )}
      </div>

      {/* Layout follows the reference: the work on the left, assignment and notes on the right. */}
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card className="gap-0 py-0">
            <CardHeader className="py-4">
              <CardTitle>Requested Service</CardTitle>
              {canEdit && !wo.isLocked && OPEN_STATUSES.includes(wo.status) && (
                <CardAction>
                  <AddRequestButton woId={wo.id} />
                </CardAction>
              )}
            </CardHeader>
            <TaskList
              woId={wo.id}
              tasks={data.tasks}
              editable={canEdit && !wo.isLocked && OPEN_STATUSES.includes(wo.status) && wo.status !== "paused"}
              hint={wo.status === "paused" ? "Paused. Resume to tick off the requested service." : wo.status === "received" && canEdit ? "Ticking the first item done starts the work." : null}
            />
          </Card>
          {/* Off unless the garage has Services on (Garage Features); a card that already has services keeps showing them. */}
          {showServices && (
          <Card className="gap-0 py-0">
            <CardHeader className="py-4">
              <CardTitle>Services</CardTitle>
              {editable && servicesOn && (
                <CardAction>
                  <AddLineButton kind="service" woId={wo.id} services={options.services} parts={options.parts} car={options.car} />
                </CardAction>
              )}
            </CardHeader>
            {servicesOn && options.carSize && (options.pricedBySize || detailing) && <CarSizeSelect woId={wo.id} size={options.carSize.size} suggested={options.carSize.suggested} editable={editable} />}
            {amountTable(serviceLines, { empty: editable && servicesOn ? "No services. Use Add Service." : "No services." })}
          </Card>
          )}
          {(detailing || photos.before.length + photos.after.length > 0) && (
            <Card>
              <CardHeader>
                <CardTitle>Condition Photos</CardTitle>
              </CardHeader>
              <CardContent>
                <ConditionPhotos woId={wo.id} before={photos.before} after={photos.after} canEdit={canInspect} />
              </CardContent>
            </Card>
          )}
          <Card className="gap-0 py-0">
            <CardHeader className="py-4">
              <CardTitle>Parts Used</CardTitle>
              {editable && (
                <CardAction className="flex gap-2">
                  {unordered > 0 && canCreatePo && <CreatePoButton woId={wo.id} pendingCount={unordered} />}
                  <AddLineButton kind="part" woId={wo.id} services={options.services} parts={options.parts} car={options.car} />
                </CardAction>
              )}
            </CardHeader>
            {pendingParts > 0 && (
              <p className="mx-4 mb-3 rounded-md bg-background px-3 py-2 text-sm text-muted-foreground">
                {pendingParts} {pendingParts === 1 ? "part is" : "parts are"} short. {openPos.length ? `On order: ${openPos.map((p) => p.number).join(", ")}. ` : ""}
                Parts received against a PO are reserved for this Job Card automatically.
              </p>
            )}
            {amountTable(partLines, { parts: true, empty: editable ? "No parts. Use Add Part." : "No parts." })}
          </Card>
          <Card className="gap-0 py-0">
            <CardHeader className="py-4">
              <CardTitle>Service & Other Charges</CardTitle>
              {editable && (
                <CardAction>
                  <AddLineButton kind="labour" woId={wo.id} services={options.services} parts={options.parts} car={options.car} />
                </CardAction>
              )}
            </CardHeader>
            {amountTable(otherLines, { single: true, empty: editable ? "No labour lines. Use Add Labour." : "No labour lines." })}
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Payment Summary</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <dl className="flex flex-col gap-2 text-sm">
                {[
                  ...(showServices ? [["Services", serviceLines] as const] : []),
                  ["Parts", partLines],
                  ["Service & Other", otherLines],
                ].map(([label, ls]) => (
                  <div key={label as string} className="flex justify-between">
                    <dt className="text-muted-foreground">{label as string}</dt>
                    <dd className="tabular-nums">{formatINR((ls as Line[]).reduce((n, l) => n + l.taxableAmount, 0) / 100)}</dd>
                  </div>
                ))}
                {totals.discount > 0 && (
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">Discounts (included)</dt>
                    <dd className="tabular-nums">−{formatINR(totals.discount / 100)}</dd>
                  </div>
                )}
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">GST</dt>
                  <dd className="tabular-nums">{formatINR(totals.taxTotal / 100)}</dd>
                </div>
                {totals.roundOff !== 0 && (
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">Round Off</dt>
                    <dd className="tabular-nums">{formatINR(totals.roundOff / 100)}</dd>
                  </div>
                )}
                <div className="flex justify-between border-t border-border pt-2 text-sm font-medium">
                  <dt>Estimated Total</dt>
                  <dd className="tabular-nums">{formatINR(totals.total / 100)}</dd>
                </div>
              </dl>
              <p className="text-xs text-muted-foreground">GST shown as CGST + SGST on the invoice, or IGST for an inter-state customer.</p>
              <DetailList
                columns={1}
                items={[
                  [
                    "Billing",
                    data.invoice ? (data.invoice.status === "issued" ? `Invoice${data.invoice.number ? ` ${data.invoice.number}` : ""} issued` : "Draft invoice ready") : "Not billed",
                  ],
                ]}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Timeline</CardTitle>
            </CardHeader>
            <CardContent>
              <JobTimeline events={data.timeline} />
            </CardContent>
          </Card>
        </div>

        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Assign To</CardTitle>
              {canEdit && !["delivered", "rwr", "cancelled"].includes(wo.status) && (
                <CardAction>
                  <AssignButton
                    woId={wo.id}
                    number={wo.number}
                    engineers={options.engineers}
                    bays={options.bays}
                    defaults={{ engineerStaffId: wo.engineerStaffId ?? "", bayId: wo.bayId ?? "", expectedDate: expected.date, expectedTime: expected.time }}
                  />
                </CardAction>
              )}
            </CardHeader>
            <CardContent>
              <DetailList
                columns={1}
                items={[
                  ["Product Line", twoLines || detailing ? productLabel(data.productKey as ProductKey) : null],
                  ["Engineer", data.engineer ?? "Not assigned"],
                  ["Bay", data.bayName ?? "—"],
                  [
                    "Expected Delivery",
                    wo.expectedDeliveryAt ? (
                      <span key="e" className={overdue ? "text-destructive" : undefined}>
                        {formatDateTime(wo.expectedDeliveryAt)}
                        {overdue && " · Overdue"}
                      </span>
                    ) : (
                      "Not set"
                    ),
                  ],
                  ["Started", wo.startedAt ? formatDateTime(wo.startedAt) : "Not started"],
                  ["Opened", formatDate(wo.createdAt)],
                  ["Reopened", wo.reopenCount > 0 ? `${wo.reopenCount} ${wo.reopenCount === 1 ? "time" : "times"}` : null],
                ]}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Repair Time</CardTitle>
            </CardHeader>
            <CardContent>
              <DetailList
                columns={1}
                items={[
                  ["Job Card to Completed", spanValue(times.repair, "Closed without repair")],
                  ["Ready for Delivery to Delivered", spanValue(times.handover, "Not ready for delivery yet")],
                ]}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Inspection ({photos.checks.length})</CardTitle>
              <CardAction>
                <InspectionCardActions woId={wo.id} number={wo.number} url={inspectUrl} qrSvg={inspectQr} canAdd={canInspect} />
              </CardAction>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {photos.checks.length > 0 ? (
                <InspectionPointList woId={wo.id} points={photos.checks} canRemove={canInspect} />
              ) : (
                !data.inspection && (
                  <EmptyState
                    icon={ClipboardCheck}
                    title="No inspection points"
                    description={canInspect ? "Scan the QR on the engineer's phone to add points with photos, or add one here." : "Points the engineer records appear here."}
                  />
                )
              )}
              {data.inspection && (
                <p className="text-sm">
                  Opened from inspection{" "}
                  <Link href={`/inspections/${data.inspection.id}`} {...NEW_TAB} className="font-mono text-primary hover:underline">
                    {data.inspection.number}
                  </Link>
                  . Tasks marked with an action there became tasks on this Job Card.
                </p>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Recommendations</CardTitle>
            </CardHeader>
            <CardContent>
              <Recommendations
                woId={wo.id}
                editable={canEdit && !["rwr", "cancelled"].includes(wo.status)}
                items={data.recommendations.map((r) => ({ id: r.id, text: r.text, priority: r.priority, dueKm: r.dueKm, dueDate: r.dueDate, author: r.author, resolved: !!r.resolvedJobId }))}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Notes</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div>
                <p className="text-xs text-muted-foreground">Work Requested</p>
                <PointsText value={job.complaint} empty="Not recorded." className="mt-0.5 text-sm" />
              </div>
              <InstructionsForm woId={wo.id} value={wo.instructions ?? ""} editable={canEdit && !wo.isLocked && !["delivered", "rwr", "cancelled"].includes(wo.status)} />
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}
