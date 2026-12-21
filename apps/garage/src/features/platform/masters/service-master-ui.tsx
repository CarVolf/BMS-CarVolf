"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { ChevronDown, ChevronUp, GripVertical, Pencil, Plus, RotateCcw, Search, Trash2, Wrench } from "lucide-react";
import { ComboboxInput } from "@/components/forms/fields";
import { EmptyState } from "@/components/layout/empty-state";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Button } from "@bms-carvolf/ui/button";
import { Input } from "@bms-carvolf/ui/input";
import { Label } from "@bms-carvolf/ui/label";
import { PresenceFor } from "@bms-carvolf/ui/presence-for";
import { Switch } from "@bms-carvolf/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { masterStatus } from "@bms-carvolf/core/config/status";
import { formatDuration, formatNumber, formatPricePaise } from "@bms-carvolf/utils/format";
import { cn } from "@bms-carvolf/ui/utils";
import { deleteService, deleteServiceCategory, moveService, moveServiceCategory, resetGarageOverrides, setCategoryActive } from "@bms-carvolf/core/features/platform/masters/service-actions";
import type { CatalogueRow, CategoryRow, ScopeOption } from "@bms-carvolf/core/features/platform/masters/service-queries";
import { CategoryDialog, ServiceDialog, type PartTypeOption } from "./service-ui";
import { DeleteDialog, useEditing } from "./ui-kit";

function useUrlParams() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const set = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };
  return { params, set };
}

function useRun() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const run = (action: () => Promise<{ ok: boolean; message?: string }>, onError?: () => void) =>
    startTransition(async () => {
      const r = await action();
      if (!r.ok) {
        toast.error(r.message ?? "That didn't work. Try again.");
        onError?.();
      } else if (r.message) toast.success(r.message);
      router.refresh();
    });
  return { pending, run };
}

// ---------- Geography and garage ----------

/**
 * Which garages the page looks at. Editing a service always changes the master default; the scope
 * only decides whose numbers are shown next to it (and which garage Reset applies to).
 */
export function ScopeFilters({
  states,
  garages,
  summary,
}: {
  states: ScopeOption[];
  garages: ScopeOption[];
  summary: string;
}) {
  const { params, set } = useUrlParams();
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-4 sm:grid-cols-2 lg:max-w-2xl">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="scope-state">Geography</Label>
          <ComboboxInput
            id="scope-state"
            value={params.get("state") ?? ""}
            options={[{ value: "", label: "All States" }, ...states]}
            placeholder="All States"
            onChange={(v) => set({ state: v || null, garage: null })}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="scope-garage">Garage</Label>
          <ComboboxInput
            id="scope-garage"
            value={params.get("garage") ?? ""}
            options={[{ value: "", label: "All Garages" }, ...garages]}
            placeholder="All Garages"
            onChange={(v) => set({ garage: v || null })}
          />
        </div>
      </div>
      <p className="text-sm text-muted-foreground">{summary}</p>
    </div>
  );
}

// ---------- Categories ----------

const pad = (n: number) => String(n).padStart(2, "0");

export function CategoryList({ categories, activeId }: { categories: CategoryRow[]; activeId?: string }) {
  const { params } = useUrlParams();
  const { pending, run } = useRun();
  const { editing, setEditing, removing, setRemoving } = useEditing<CategoryRow>();
  const [announce, setAnnounce] = useState("");
  const total = categories.reduce((n, c) => n + c.services, 0);
  const active = categories.reduce((n, c) => n + c.active, 0);

  // Keep the scope (state, garage) when switching category.
  const hrefFor = (categoryId?: string) => {
    const next = new URLSearchParams(params.toString());
    next.delete("q");
    if (categoryId) next.set("category", categoryId);
    else next.delete("category");
    const qs = next.toString();
    return qs ? `/admin/master/services?${qs}` : "/admin/master/services";
  };

  const rowClass = (on: boolean) =>
    cn("flex min-w-0 flex-1 items-center gap-3 rounded-md px-3 py-2.5 text-sm hover:bg-accent", on ? "bg-info-subtle text-info-text" : "text-foreground [&_.tabular-nums]:text-muted-foreground");

  return (
    <div className="flex flex-col gap-1">
      <h2 className="px-3 pb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">Categories</h2>
      <Link href={hrefFor()} className={rowClass(!activeId)} aria-current={!activeId ? "page" : undefined}>
        <span className="w-6 shrink-0" aria-hidden />
        <span className="flex-1 font-medium">All Services</span>
        <span className="text-xs tabular-nums" title={`${active} active of ${total}`}>
          {formatNumber(active)}/{formatNumber(total)}
        </span>
      </Link>
      <ol className="flex flex-col gap-0.5">
        {categories.map((c, i) => (
          <li key={c.id} className="group flex items-center gap-1">
            <Link href={hrefFor(c.id)} className={rowClass(activeId === c.id)} aria-current={activeId === c.id ? "page" : undefined}>
              <span className="w-6 shrink-0 text-xs tabular-nums">{pad(i + 1)}</span>
              <span className="min-w-0 flex-1 truncate">{c.name}</span>
              <span className="text-xs tabular-nums" title={`${c.active} active of ${c.services}`}>
                {c.active}/{c.services}
              </span>
            </Link>
            <span className="flex flex-col">
              <button
                type="button"
                className="flex h-4 w-6 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground disabled:opacity-30"
                aria-label={`Move ${c.name} up`}
                disabled={pending || i === 0}
                onClick={() => {
                  setAnnounce(`${c.name} moved to position ${i}.`);
                  run(() => moveServiceCategory(c.id, "up"));
                }}
              >
                <ChevronUp className="size-3.5" />
              </button>
              <button
                type="button"
                className="flex h-4 w-6 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground disabled:opacity-30"
                aria-label={`Move ${c.name} down`}
                disabled={pending || i === categories.length - 1}
                onClick={() => {
                  setAnnounce(`${c.name} moved to position ${i + 2}.`);
                  run(() => moveServiceCategory(c.id, "down"));
                }}
              >
                <ChevronDown className="size-3.5" />
              </button>
            </span>
            <Switch
              checked={c.active > 0}
              disabled={pending || c.services === 0}
              aria-label={`${c.name}: ${c.active > 0 ? "turn off its services" : "turn on its services"}`}
              onCheckedChange={(on) => run(() => setCategoryActive(c.id, on))}
              className="mx-1"
            />
            <Button
              size="icon-sm"
              variant="ghost"
              className="hidden group-focus-within:inline-flex group-hover:inline-flex"
              aria-label={`Rename ${c.name}`}
              onClick={() => setEditing(c)}
            >
              <Pencil />
            </Button>
            {c.services === 0 && (
              <Button size="icon-sm" variant="ghost" aria-label={`Delete ${c.name}`} onClick={() => setRemoving({ id: c.id, label: c.name })}>
                <Trash2 />
              </Button>
            )}
          </li>
        ))}
      </ol>
      {categories.length === 0 && <p className="px-3 text-sm text-muted-foreground">No categories yet. Add one to start the catalogue.</p>}
      <Button variant="ghost" size="sm" className="mt-2 self-start" onClick={() => setEditing("new")}>
        <Plus />
        Add Category
      </Button>
      <p className="sr-only" aria-live="polite">
        {announce}
      </p>
      <PresenceFor value={editing}>{(row, o) => <CategoryDialog row={row === "new" ? null : row} open={o} onClose={() => setEditing(null)} />}</PresenceFor>
      <DeleteDialog
        target={removing}
        noun="category"
        description="It has no services, so nothing else changes. This can't be undone."
        onClose={() => setRemoving(null)}
        action={deleteServiceCategory}
      />
    </div>
  );
}

// ---------- Services ----------

function SearchBox() {
  const { params, set } = useUrlParams();
  const [value, setValue] = useState(params.get("q") ?? "");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return (
    <div className="relative w-full sm:w-72">
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input
        type="search"
        aria-label="Search services or categories"
        placeholder="Search services or categories"
        className="pl-9"
        value={value}
        onChange={(e) => {
          const v = e.target.value;
          setValue(v);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => set({ q: v.trim() || null }), 250);
        }}
      />
    </div>
  );
}

type ScopeKind = { kind: "all" | "state"; label: string } | { kind: "garage"; id: string; label: string };

/**
 * The master catalogue in category order, then drag order. Drag a row by its handle (or focus the
 * handle and press ↑/↓) to move it within its category. Search turns ordering off.
 */
export function CatalogueTable({
  rows: initial,
  categories,
  partTypes,
  scope,
  heading,
  caption,
  searching,
  oneCategory,
}: {
  rows: CatalogueRow[];
  categories: CategoryRow[];
  partTypes: PartTypeOption[];
  scope: ScopeKind;
  heading: string;
  caption: string;
  searching: boolean;
  /** Showing a single category: no Category column. */
  oneCategory: boolean;
}) {
  const { pending, run } = useRun();
  // A drag shows its new order at once; fresh rows from the server replace it.
  const [optimistic, setOptimistic] = useState<{ from: CatalogueRow[]; rows: CatalogueRow[] } | null>(null);
  const rows = optimistic?.from === initial ? optimistic.rows : initial;
  const { editing, setEditing, removing, setRemoving } = useEditing<CatalogueRow>();
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const canOrder = !searching && !pending;

  // Position of a row within its own category.
  const positionIn = (list: CatalogueRow[], id: string) => {
    const row = list.find((r) => r.id === id)!;
    const siblings = list.filter((r) => r.categoryId === row.categoryId);
    return { row, siblings, index: siblings.findIndex((r) => r.id === id) };
  };

  function move(id: string, toIndex: number) {
    const { row, siblings, index } = positionIn(rows, id);
    if (toIndex < 0 || toIndex >= siblings.length || toIndex === index) return;
    const reordered = [...siblings];
    reordered.splice(index, 1);
    reordered.splice(toIndex, 0, row);
    let k = 0;
    setOptimistic({ from: initial, rows: rows.map((r) => (r.categoryId === row.categoryId ? reordered[k++]! : r)) });
    setAnnounce(`${row.name} moved to position ${toIndex + 1} in ${row.categoryName}.`);
    run(() => moveService(id, toIndex), () => setOptimistic(null));
  }

  const differs = (r: CatalogueRow) => r.garagePrice != null && (r.garagePrice !== r.defaultPrice || r.garageMinutes !== r.defaultMinutes);

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4 px-6 pt-6 pb-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-primary">{caption}</p>
          <h2 className="mt-1 text-lg font-semibold">{heading}</h2>
        </div>
        <SearchBox />
      </div>
      {rows.length === 0 ? (
        <div className="px-6 pb-6">
          {searching ? (
            <EmptyState icon={Wrench} title="No services match" description="Try another service, SAC or category name." />
          ) : (
            <EmptyState icon={Wrench} title="No services in this category" description="Add a service with its default price and time." />
          )}
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10 pl-6">
                <span className="sr-only">Order</span>
              </TableHead>
              <TableHead className="w-10">#</TableHead>
              <TableHead>Service</TableHead>
              {!oneCategory && <TableHead>Category</TableHead>}
              <TableHead className="text-right whitespace-nowrap">Price (₹)</TableHead>
              <TableHead className="text-right whitespace-nowrap">Est. Time</TableHead>
              <TableHead className="pr-6 text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r, i) => {
              const { siblings, index } = positionIn(rows, r.id);
              const inactive = r.status !== "active";
              return (
                <TableRow
                  key={r.id}
                  onDragOver={(e) => {
                    if (!dragId) return;
                    const dragged = rows.find((x) => x.id === dragId);
                    if (dragged?.categoryId !== r.categoryId) return; // within the category only
                    e.preventDefault();
                    setOverId(r.id);
                  }}
                  onDragLeave={() => setOverId((o) => (o === r.id ? null : o))}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragId && dragId !== r.id) move(dragId, index);
                    setDragId(null);
                    setOverId(null);
                  }}
                  className={cn(dragId === r.id && "opacity-50", overId === r.id && dragId !== r.id && "bg-info-subtle")}
                >
                  <TableCell className="pl-6">
                    <button
                      type="button"
                      draggable={canOrder}
                      disabled={!canOrder}
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", r.id);
                        setDragId(r.id);
                      }}
                      onDragEnd={() => {
                        setDragId(null);
                        setOverId(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                          e.preventDefault();
                          move(r.id, index + (e.key === "ArrowUp" ? -1 : 1));
                        }
                      }}
                      aria-label={`Reorder ${r.name}: drag, or press up or down. Position ${index + 1} of ${siblings.length} in ${r.categoryName}.`}
                      title={searching ? "Clear the search to reorder" : "Drag to reorder within the category"}
                      className="flex size-6 cursor-grab items-center justify-center rounded-sm text-muted-foreground hover:text-foreground disabled:cursor-default disabled:opacity-30"
                    >
                      <GripVertical className="size-4" aria-hidden />
                    </button>
                  </TableCell>
                  <TableCell className="tabular-nums text-muted-foreground">{i + 1}</TableCell>
                  <TableCell>
                    <span className="flex min-w-40 flex-wrap items-center gap-x-2 gap-y-1">
                      <Link href={`/admin/master/services/${r.id}`} className={cn("hover:underline", inactive && "text-muted-foreground")}>
                        {r.name}
                      </Link>
                      {inactive && <StatusBadge tone={masterStatus[r.status].color}>{masterStatus[r.status].label}</StatusBadge>}
                    </span>
                    {r.parts.length > 0 && (
                      <span className="block text-xs text-muted-foreground">Parts: {r.parts.map((p) => `${p.name} × ${p.quantity.replace(/\.?0+$/, "")}`).join(", ")}</span>
                    )}
                    {scope.kind !== "garage" && r.customised > 0 && (
                      <Link href={`/admin/master/services/${r.id}?changed=1`} className="text-xs text-primary hover:underline">
                        Own price or time at {formatNumber(r.customised)} {r.customised === 1 ? "garage" : "garages"}
                      </Link>
                    )}
                  </TableCell>
                  {!oneCategory && <TableCell className="text-muted-foreground">{r.categoryName}</TableCell>}
                  <TableCell className="text-right whitespace-nowrap tabular-nums">
                    {scope.kind === "garage" ? (
                      r.garagePrice == null ? (
                        <span className="text-muted-foreground">Not offered</span>
                      ) : (
                        <span className="flex flex-col items-end">
                          <span>{formatPricePaise(r.garagePrice)}</span>
                          {r.garagePrice !== r.defaultPrice && <span className="text-xs text-muted-foreground">Master {formatPricePaise(r.defaultPrice)}</span>}
                        </span>
                      )
                    ) : (
                      formatPricePaise(r.defaultPrice)
                    )}
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap tabular-nums">
                    {scope.kind === "garage" && r.garageMinutes != null ? (
                      <span className="flex flex-col items-end">
                        <span>{formatDuration(r.garageMinutes)}</span>
                        {r.garageMinutes !== r.defaultMinutes && <span className="text-xs text-muted-foreground">Master {formatDuration(r.defaultMinutes)}</span>}
                      </span>
                    ) : (
                      formatDuration(r.defaultMinutes)
                    )}
                  </TableCell>
                  <TableCell className="pr-6">
                    <span className="flex justify-end gap-1">
                      {scope.kind === "garage" && differs(r) && (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Reset ${r.name} at ${scope.label} to the master price and time`}
                          title="Reset to master"
                          disabled={pending}
                          onClick={() => run(() => resetGarageOverrides({ serviceId: r.id, garageIds: [scope.id], fields: ["price", "minutes"] }))}
                        >
                          <RotateCcw />
                        </Button>
                      )}
                      <Button size="icon-sm" variant="ghost" aria-label={`Edit ${r.name}`} onClick={() => setEditing(r)}>
                        <Pencil />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        className="text-error-text hover:text-error-text"
                        aria-label={`Delete ${r.name}`}
                        onClick={() =>
                          setRemoving(
                            r.garages > 0
                              ? { id: r.id, label: r.name, blocked: `${formatNumber(r.garages)} ${r.garages === 1 ? "garage offers" : "garages offer"} it. Set it to Inactive instead.` }
                              : { id: r.id, label: r.name },
                          )
                        }
                      >
                        <Trash2 />
                      </Button>
                    </span>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      <p className="sr-only" aria-live="polite">
        {announce}
      </p>
      <PresenceFor value={editing}>{(row, o) => <ServiceDialog row={row === "new" ? null : row} categories={categories} partTypes={partTypes} open={o} onClose={() => setEditing(null)} />}</PresenceFor>
      <DeleteDialog
        target={removing}
        noun="service"
        description="No garage offers it. Plan availability for it is removed too. This can't be undone."
        onClose={() => setRemoving(null)}
        action={deleteService}
      />
    </>
  );
}

export type { ScopeKind };
