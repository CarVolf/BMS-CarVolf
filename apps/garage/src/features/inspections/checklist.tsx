"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useNextStep } from "@bms-carvolf/core/features/jobs/use-next-step";
import { AlertTriangle, Check, CircleAlert, Plus, Printer, Trash2, Undo2, X } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Button } from "@bms-carvolf/ui/button";
import { Presence } from "@bms-carvolf/ui/presence";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { PageHeader } from "@/components/layout/page-header";
import { ComboboxInput, SelectInput } from "@/components/forms/fields";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import {
  CUSTOM_SECTION,
  INSPECTION_ACTIONS,
  INSPECTION_CONDITIONS,
  INSPECTION_SECTIONS,
  INSPECTION_TYPES,
  type InspectionAction,
  type InspectionCondition,
} from "@bms-carvolf/core/config/checklists";
import { inspectionResult, priorityTag, type TagColor, markerColor } from "@bms-carvolf/core/config/status";
import { RwrDialog } from "@/features/check-in/rwr-dialog";
import { formatINR } from "@bms-carvolf/utils/format";
import { shortfallMilli, stockLabel } from "@bms-carvolf/core/features/inventory/parts/stock-helpers";
import { formatQty, toMilli } from "@bms-carvolf/core/lib/quantity";
import { cn } from "@bms-carvolf/ui/utils";
import { finishInspection, markInspectionRwr, saveInspection } from "@bms-carvolf/core/features/inspections/actions";
import { planJobSheet, planSummary, type PlanPart } from "@bms-carvolf/core/features/inspections/plan";
import { RESULTS, type InspectionItemInput, type InspectionResult, type InspectionType, type Priority } from "@bms-carvolf/core/features/inspections/schemas";
import type { InspectionPartOption } from "@bms-carvolf/core/features/inspections/queries";
import type { CarFit } from "@bms-carvolf/core/features/job-sheets/fitment";
import { usePartFit } from "@/features/inventory/parts/part-fit";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

export type ChecklistItem = {
  section: string;
  component: string;
  result: InspectionResult | null;
  condition: string | null;
  action: string | null;
  partId: string | null;
  remarks: string | null;
};
type Row = ChecklistItem & { key: string };

type Props = {
  inspection: {
    id: string;
    number: string;
    type: InspectionType;
    priority: Priority;
    inspector: string | null;
    completedAt: string | null;
  };
  job: { id: string; jobNumber: string };
  items: ChecklistItem[];
  parts: InspectionPartOption[];
  /** Where the job's car sits in the Vehicle Master, for the parts filter; null when read-only. */
  car: CarFit | null;
  workOrder: { id: string; number: string } | null;
  /** Label of the visit's estimate while the customer hasn't approved it: the job card waits for it. */
  awaitingEstimate: string | null;
  /** Why the checklist can't change (completed, visit closed, no edit right); null when editable. */
  readOnlyReason: string | null;
  can: { edit: boolean; rwr: boolean };
  strip: React.ReactNode;
};

const SECTIONS = [...INSPECTION_SECTIONS.map((s) => ({ key: s.key, label: s.label })), { key: CUSTOM_SECTION.key, label: CUSTOM_SECTION.label }];
const HINTS = new Map(INSPECTION_SECTIONS.flatMap((s) => s.items.map((i) => [`${s.key}:${i.component}`, i.hint] as const)));
const CONDITION_OPTIONS = [
  { value: "", label: "No condition" },
  ...Object.entries(INSPECTION_CONDITIONS).map(([value, c]) => ({
    value,
    label: c.label,
  })),
];
const ACTION_OPTIONS = [
  { value: "", label: "No action chosen" },
  ...Object.entries(INSPECTION_ACTIONS).map(([value, label]) => ({
    value,
    label,
  })),
];
const TONE: Record<TagColor, string> = {
  success: "bg-success-subtle text-success-text border border-success/30",
  warning: "bg-warning-subtle text-warning-text border border-warning/30",
  error: "bg-error-subtle text-error-text border border-error/30",
  info: "bg-info-subtle text-info-text border border-info/30",
  pending: "bg-pending-subtle text-pending-text border border-pending/30",
  neutral: "bg-neutral-subtle text-neutral-text border border-border",
};
const RESULT_ICON = {
  ok: Check,
  attention: CircleAlert,
  issue: AlertTriangle,
} as const;

let seq = 0;
const newKey = () => `row-${++seq}`;
const isDefault = (r: { section: string; component: string }) => HINTS.has(`${r.section}:${r.component}`);

export function InspectionChecklist({ inspection, job, items, parts, car, workOrder, awaitingEstimate, readOnlyReason, can, strip }: Props) {
  const router = useRouter();
  const goNext = useNextStep();
  const readOnly = readOnlyReason !== null;
  const [rows, setRows] = useState<Row[]>(() => items.map((i) => ({ ...i, key: newKey() })));
  const [dirty, setDirty] = useState(false);
  const [showMissing, setShowMissing] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [rwrOpen, setRwrOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  const partsById = useMemo(() => new Map<string, InspectionPartOption>(parts.map((p) => [p.id, p])), [parts]);
  const plan = useMemo(() => planJobSheet(rows, partsById as Map<string, PlanPart>), [rows, partsById]);
  const checked = rows.filter((r) => r.result).length;
  const counts = { ok: 0, attention: 0, issue: 0 };
  for (const r of rows) if (r.result) counts[r.result]++;
  const sections = SECTIONS.filter((s) => s.key !== CUSTOM_SECTION.key || rows.some((r) => r.section === s.key));

  const unsaved = useUnsavedChanges(dirty);

  function patch(key: string, next: Partial<ChecklistItem>) {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...next } : r)));
    setDirty(true);
  }
  function addRow(section: string, component: string) {
    setRows((rs) => {
      let at = -1;
      rs.forEach((r, i) => {
        if (r.section === section) at = i;
      });
      const row: Row = {
        key: newKey(),
        section,
        component,
        result: null,
        condition: null,
        action: null,
        partId: null,
        remarks: null,
      };
      return at === -1 ? [...rs, row] : [...rs.slice(0, at + 1), row, ...rs.slice(at + 1)];
    });
    setDirty(true);
  }
  function removeRow(key: string) {
    setRows((rs) => rs.filter((r) => r.key !== key));
    setDirty(true);
  }

  const payload = (): { items: InspectionItemInput[] } => ({
    items: rows.map((r) => ({
      section: r.section,
      component: r.component,
      result: r.result,
      condition: r.condition as InspectionCondition | null,
      action: r.action as InspectionAction | null,
      partId: r.partId,
      remarks: r.remarks ?? "",
    })),
  });

  function save() {
    startTransition(async () => {
      const r = await saveInspection(inspection.id, payload());
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      setDirty(false);
      router.refresh();
    });
  }

  function askComplete() {
    const missing = rows.filter((r) => !r.result);
    if (missing.length) {
      setShowMissing(true);
      toast.error(`${missing.length} ${missing.length === 1 ? "item has" : "items have"} no result. Mark each one OK, Attention or Issue.`);
      document.getElementById(missing[0]!.key)?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    setConfirmOpen(true);
  }

  function complete() {
    startTransition(async () => {
      const r = await finishInspection(inspection.id, payload());
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      setConfirmOpen(false);
      setDirty(false);
      // The visit's estimate isn't approved yet: go there, no job card opens until it is.
      if (r.data.estimateId) {
        router.push(`/estimates/${r.data.estimateId}`);
        return;
      }
      // Finishing the inspection opens the job card.
      await goNext({ jobId: job.id });
    });
  }

  const actions = (
    <>
      <Button variant="outline" asChild><Link href={`/inspections/${inspection.id}/print`} {...NEW_TAB}><Printer />Print</Link></Button>
      {!readOnly && can.rwr && (
        <Button variant="ghost" onClick={() => setRwrOpen(true)} disabled={pending}>
          <Undo2 />
          Mark RWR
        </Button>
      )}
      {!readOnly && (
        <>
          <Button variant="outline" onClick={save} disabled={pending}>
            {pending ? "Saving…" : "Save as Draft"}
          </Button>
          <Button onClick={askComplete} disabled={pending}>
            Complete Inspection
          </Button>
        </>
      )}
    </>
  );

  return (
    <>
      <PageHeader back="/inspections"
        title={inspection.number}
        description={[
          `${INSPECTION_TYPES[inspection.type]} inspection`,
          `${priorityTag[inspection.priority].label} priority`,
          inspection.inspector ? `Inspector ${inspection.inspector}` : "No inspector assigned",
        ].join(" · ")}
        actions={actions}
      />
      <div className="flex flex-col gap-4">
        {strip}
        {readOnlyReason && (
          <p className="rounded-md border border-border bg-background px-3 py-2 text-sm text-muted-foreground" role="status">
            {readOnlyReason}
          </p>
        )}

        <div className="grid items-start gap-4 xl:grid-cols-[200px_minmax(0,1fr)_300px]">
          <SectionRail sections={sections} rows={rows} showMissing={showMissing} />

          <div className="order-3 flex min-w-0 flex-col gap-4 xl:order-none">
            {sections.map((s) => (
              <SectionCard
                key={s.key}
                section={s}
                rows={rows.filter((r) => r.section === s.key)}
                readOnly={readOnly}
                showMissing={showMissing}
                parts={parts}
                car={car}
                partsById={partsById}
                onPatch={patch}
                onAdd={(name) => addRow(s.key, name)}
                onRemove={removeRow}
              />
            ))}
          </div>

          <aside
            aria-label="Job card preview"
            className="order-2 flex flex-col gap-4 rounded-xl border border-border bg-card p-5 xl:sticky xl:top-4 xl:order-none"
          >
            <div className="flex flex-col gap-2">
              <p className="text-sm text-muted-foreground">
                <span className="tabular-nums text-foreground">{checked}</span> of <span className="tabular-nums">{rows.length}</span> checked
              </p>
              <div
                className="h-1.5 overflow-hidden rounded-md bg-muted"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={rows.length}
                aria-valuenow={checked}
                aria-label="Items checked"
              >
                <div
                  className="h-full bg-primary"
                  style={{
                    width: `${rows.length ? (checked / rows.length) * 100 : 0}%`,
                  }}
                />
              </div>
              <div className="flex flex-wrap gap-2">
                {RESULTS.map((r) => (
                  <StatusBadge key={r} tone={inspectionResult[r].color}>
                    {inspectionResult[r].label} <span className="tabular-nums">{counts[r]}</span>
                  </StatusBadge>
                ))}
              </div>
            </div>
            <JobSheetPreview plan={plan} partsById={partsById} workOrder={workOrder} awaitingEstimate={awaitingEstimate} completed={inspection.completedAt !== null} />
          </aside>
        </div>
      </div>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Complete {inspection.number}?</DialogTitle>
            <DialogDescription>
              {workOrder
                ? `Job card ${workOrder.number} already exists for ${job.jobNumber} and stays as it is. The checklist can't be changed afterwards.`
                : awaitingEstimate
                  ? `The customer hasn't approved estimate ${awaitingEstimate}, so no job card opens yet. Add these findings to the estimate; approving it opens the job card. The checklist can't be changed afterwards.`
                  : `Opens the job card for ${job.jobNumber} with ${planSummary(plan)} and holds the parts in stock. The checklist can't be changed afterwards.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
            <Button onClick={complete} disabled={pending}>
              {pending ? "Completing…" : "Complete Inspection"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Presence open={rwrOpen}>
        {(o) => (
          <RwrDialog
            open={o}
            onOpenChange={setRwrOpen}
            jobNumber={job.jobNumber}
            onSubmit={(input) => markInspectionRwr(inspection.id, input)}
            onDone={() => router.refresh()}
          />
        )}
      </Presence>
      {unsaved.dialog}
    </>
  );
}

function SectionRail({ sections, rows, showMissing }: { sections: { key: string; label: string }[]; rows: Row[]; showMissing: boolean }) {
  return (
    <nav
      aria-label="Checklist sections"
      className="sticky top-0 z-10 order-1 -mx-5 flex gap-1 overflow-x-auto bg-background px-5 py-2 xl:order-none xl:top-4 xl:col-span-1 xl:mx-0 xl:flex-col xl:rounded-xl xl:border xl:border-border xl:bg-card xl:p-2"
    >
      {sections.map((s) => {
        const inSection = rows.filter((r) => r.section === s.key);
        const done = inSection.filter((r) => r.result).length;
        const complete = inSection.length > 0 && done === inSection.length;
        const flagged = showMissing && done < inSection.length;
        return (
          <a
            key={s.key}
            href={`#section-${s.key}`}
            className="flex h-10 shrink-0 items-center justify-between gap-3 rounded-lg px-3 text-sm font-medium whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <span>{s.label}</span>
            <span className={cn("tabular-nums text-xs", complete ? "text-success-text" : flagged ? "text-destructive" : "text-muted-foreground")}>
              {complete && <Check className="mr-0.5 inline size-3" aria-hidden />}
              {done}/{inSection.length}
            </span>
          </a>
        );
      })}
    </nav>
  );
}

function SectionCard({
  section,
  rows,
  readOnly,
  showMissing,
  parts,
  car,
  partsById,
  onPatch,
  onAdd,
  onRemove,
}: {
  section: { key: string; label: string };
  rows: Row[];
  readOnly: boolean;
  showMissing: boolean;
  parts: InspectionPartOption[];
  car: CarFit | null;
  partsById: Map<string, InspectionPartOption>;
  onPatch: (key: string, next: Partial<ChecklistItem>) => void;
  onAdd: (name: string) => void;
  onRemove: (key: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const hint = INSPECTION_SECTIONS.find((s) => s.key === section.key)?.hint;

  function add() {
    const n = name.trim();
    if (!n) return;
    onAdd(n.slice(0, 120));
    setName("");
    setAdding(false);
  }

  return (
    <section
      id={`section-${section.key}`}
      aria-labelledby={`section-${section.key}-title`}
      className="scroll-mt-16 rounded-xl border border-border bg-card"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-2 px-4 pt-4 pb-2">
        <h2 id={`section-${section.key}-title`} className="text-base font-semibold text-foreground">
          {section.label}
        </h2>
        {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
      </header>
      {rows.length === 0 && <p className="px-4 pb-4 text-sm text-muted-foreground">No items in this section.</p>}
      <ul>
        {rows.map((r) => (
          <ItemRow
            key={r.key}
            row={r}
            readOnly={readOnly}
            missing={showMissing && !r.result}
            parts={parts}
            car={car}
            partsById={partsById}
            onPatch={(next) => onPatch(r.key, next)}
            onRemove={!readOnly && !isDefault(r) ? () => onRemove(r.key) : undefined}
          />
        ))}
      </ul>
      {!readOnly && (
        <div className="border-t border-border px-4 py-3">
          {adding ? (
            <div className="flex flex-wrap gap-2">
              <Input
                aria-label={`New item in ${section.label}`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    add();
                  }
                  if (e.key === "Escape") setAdding(false);
                }}
                placeholder="Roof rails"
                maxLength={120}
                autoFocus
                className="max-w-xs flex-1"
              />
              <Button type="button" variant="outline" onClick={add}>
                Add
              </Button>
              <Button type="button" variant="ghost" size="icon" aria-label="Cancel" onClick={() => setAdding(false)}>
                <X />
              </Button>
            </div>
          ) : (
            <Button type="button" variant="ghost" onClick={() => setAdding(true)}>
              <Plus />
              Add Item
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function ItemRow({
  row,
  readOnly,
  missing,
  parts,
  car,
  partsById,
  onPatch,
  onRemove,
}: {
  row: Row;
  readOnly: boolean;
  missing: boolean;
  parts: InspectionPartOption[];
  car: CarFit | null;
  partsById: Map<string, InspectionPartOption>;
  onPatch: (next: Partial<ChecklistItem>) => void;
  onRemove?: () => void;
}) {
  const hint = HINTS.get(`${row.section}:${row.component}`);
  const part = row.partId ? partsById.get(row.partId) : undefined;
  // Parts that fit the job's car and universal parts; the row's chosen part stays listed.
  const fit = usePartFit(parts, car, row.partId ? [row.partId] : []);
  const partOptions = useMemo(
    () =>
      fit.shown.map((p) => ({
        value: p.id,
        label: p.name,
        group: p.category || "Other Parts",
        sub: [p.partNumber, p.fits, p.brand, stockLabel(p, (q) => formatQty(q, p.unit))].filter(Boolean).join(" · "),
      })),
    [fit.shown],
  );

  if (readOnly) {
    return (
      <li id={row.key} className="flex flex-col gap-1 border-t border-border px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">{row.component}</p>
          <p className="text-sm text-muted-foreground">
            {[
              row.condition ? INSPECTION_CONDITIONS[row.condition as InspectionCondition]?.label : null,
              row.action ? INSPECTION_ACTIONS[row.action as InspectionAction] : null,
              part ? `${part.name} (${part.partNumber})` : null,
            ]
              .filter(Boolean)
              .join(" · ") || "No condition recorded"}
          </p>
          {row.remarks && <p className="text-sm text-muted-foreground">{row.remarks}</p>}
        </div>
        {row.result ? (
          <StatusBadge tone={inspectionResult[row.result].color}>{inspectionResult[row.result].label}</StatusBadge>
        ) : (
          <StatusBadge tone={markerColor}>Not checked</StatusBadge>
        )}
      </li>
    );
  }

  function setCondition(value: string) {
    if (!value) return onPatch({ condition: null });
    const c = INSPECTION_CONDITIONS[value as InspectionCondition];
    onPatch({
      condition: value,
      result: c.result,
      action: c.action,
      partId: c.action === "replace" ? row.partId : null,
    });
  }
  function setAction(value: string) {
    onPatch({
      action: value || null,
      partId: value === "replace" ? row.partId : null,
    });
  }
  function setResult(value: InspectionResult | null) {
    // OK on an untouched row means nothing to do.
    onPatch(value === "ok" && !row.action ? { result: value, action: "no_action" } : { result: value });
  }

  const short = part ? shortfallMilli(part, 1000) > 0 : false;

  return (
    <li id={row.key} className={cn("flex scroll-mt-20 flex-col gap-3 border-t border-border px-4 py-4")}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-sm font-medium text-foreground">
            {row.component}
            {onRemove && (
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${row.component}`} onClick={onRemove}>
                <Trash2 />
              </Button>
            )}
          </p>
          {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
          {missing && <p className="text-sm text-destructive">Choose a result.</p>}
        </div>
        <ResultSegment value={row.result} onChange={setResult} label={`Result for ${row.component}`} invalid={missing} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <SelectInput aria-label={`Condition of ${row.component}`} value={row.condition ?? ""} onChange={setCondition} options={CONDITION_OPTIONS} />
        <SelectInput aria-label={`Action for ${row.component}`} value={row.action ?? ""} onChange={setAction} options={ACTION_OPTIONS} />
        {row.action === "replace" && (
          <ComboboxInput
            aria-label={`Part for ${row.component}`}
            value={row.partId ?? ""}
            onChange={(v) => onPatch({ partId: v || null })}
            options={partOptions}
            searchFirst
            footer={fit.footer}
            placeholder="Search part no., name or car"
            emptyText="No part matches. Add it in Inventory first."
          />
        )}
        <Input
          aria-label={`Remarks for ${row.component}`}
          value={row.remarks ?? ""}
          onChange={(e) => onPatch({ remarks: e.target.value })}
          placeholder="Remarks"
          maxLength={500}
          className={cn(row.action === "replace" ? "" : "xl:col-span-2")}
        />
      </div>
      {part && (
        <p className={cn("text-sm", short ? "text-warning-text" : "text-muted-foreground")}>
          {formatINR(part.sellingPrice / 100)} · {stockLabel(part, (q) => formatQty(q, part.unit))}
          {short ? " at this branch; the job card will mark it pending." : ""}
        </p>
      )}
    </li>
  );
}

function ResultSegment({
  value,
  onChange,
  label,
  invalid,
}: {
  value: InspectionResult | null;
  onChange: (v: InspectionResult | null) => void;
  label: string;
  invalid: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-invalid={invalid || undefined}
      className={cn("inline-flex gap-1 rounded-lg bg-muted p-1", invalid && "ring ring-destructive")}
    >
      {RESULTS.map((r) => {
        const selected = value === r;
        const Icon = RESULT_ICON[r];
        return (
          <button
            key={r}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(selected ? null : r)}
            className={cn(
              "inline-flex h-10 min-w-24 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-medium text-foreground/80 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
              selected && TONE[inspectionResult[r].color],
            )}
          >
            <Icon className="size-4" aria-hidden />
            {inspectionResult[r].label}
          </button>
        );
      })}
    </div>
  );
}

function JobSheetPreview({
  plan,
  partsById,
  workOrder,
  awaitingEstimate,
  completed,
}: {
  plan: ReturnType<typeof planJobSheet>;
  partsById: Map<string, InspectionPartOption>;
  workOrder: { id: string; number: string } | null;
  awaitingEstimate: string | null;
  completed: boolean;
}) {
  if (workOrder) {
    return (
      <div className="flex flex-col gap-2 border-t border-border pt-4">
        <p className="text-sm font-medium text-foreground">{completed ? "Job card" : "Job card already open"}</p>
        <p className="text-sm text-muted-foreground">
          <Link href={`/job-sheets/${workOrder.id}`} {...NEW_TAB} className="font-mono text-primary hover:underline">
            {workOrder.number}
          </Link>
          {completed ? " holds the work from this visit." : " exists for this visit. Completing this inspection won't create another."}
        </p>
      </div>
    );
  }
  if (completed) return null;
  return (
    <div className="flex flex-col gap-3 border-t border-border pt-4">
      <p className="text-sm font-medium text-foreground">{awaitingEstimate ? "Findings" : "Will create job card"}: {planSummary(plan)}</p>
      {awaitingEstimate && <p className="text-sm text-muted-foreground">Add these to estimate {awaitingEstimate}. The job card opens when the customer approves it.</p>}

      {plan.tasks.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing to do yet. Items with an action other than No Action or Monitor become tasks.</p>
      ) : (
        <ol className="flex flex-col gap-1.5 text-sm text-foreground">
          {plan.tasks.map((t) => (
            <li key={`${t.itemIndex}`}>{t.title}</li>
          ))}
        </ol>
      )}
      {plan.parts.length > 0 && (
        <ul className="flex flex-col gap-2 border-t border-border pt-3">
          {plan.parts.map((p) => {
            const option = partsById.get(p.partId);
            const short = option ? shortfallMilli(option, toMilli(p.quantity)) > 0 : false;
            return (
              <li key={p.partId} className="flex items-start justify-between gap-3 text-sm">
                <span className="min-w-0">
                  <span className="block truncate text-foreground">{p.name}</span>
                  <span className={cn("block text-xs", short ? "text-warning-text" : "text-muted-foreground")}>
                    <span className="font-mono">{p.partNumber}</span> · {short ? "short, will be pending" : option ? stockLabel(option, (q) => formatQty(q, p.unit)) : ""}
                  </span>
                </span>
                <span className="shrink-0 text-right tabular-nums">
                  {formatQty(p.quantity, p.unit)}
                  <span className="block text-xs text-muted-foreground">{formatINR(p.unitPrice / 100)}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">Monitor items are noted on the report and don&apos;t become tasks.</p>
    </div>
  );
}
