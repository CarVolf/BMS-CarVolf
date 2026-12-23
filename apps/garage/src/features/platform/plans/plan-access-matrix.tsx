"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle, Lock } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Button } from "@bms-carvolf/ui/button";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { ALWAYS_ON, CURRENT_RELEASE, MODULE_GROUPS, MODULES, type ModuleKey } from "@bms-carvolf/config/modules";
import { moduleReleased } from "@bms-carvolf/config/products";
import { cn } from "@bms-carvolf/ui/utils";
import { savePlanAccessAction } from "@bms-carvolf/core/features/platform/plans/actions";
import type { PlanAccessData } from "@bms-carvolf/core/features/platform/plans/queries";
import { useKept } from "@bms-carvolf/ui/presence-for";

type Plan = PlanAccessData["plans"][number];
type Impact = { plan: Plan; removed: { key: ModuleKey; label: string; garages: string[] }[] };

const alwaysOn = new Set<string>(ALWAYS_ON);
/** Modules of a product line that isn't open yet aren't listed, and keep whatever the plan has stored. */
const listed = MODULES.filter((m) => moduleReleased(m.key));
const unlisted = MODULES.filter((m) => !moduleReleased(m.key)).map((m) => m.key);
const groups = MODULE_GROUPS.map((g) => ({ ...g, modules: listed.filter((m) => m.group === g.key) })).filter((g) => g.modules.length);
const editable = listed.filter((m) => !alwaysOn.has(m.key)).map((m) => m.key);
const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((k) => b.has(k));

/** Garages on the plan, without an override for the module, lose it when it's removed. */
function impactOf(plan: Plan, next: Set<string>): Impact | null {
  const removed = plan.modules
    .filter((k) => !next.has(k) && !alwaysOn.has(k))
    .flatMap((k) => {
      const def = MODULES.find((m) => m.key === k);
      if (!def) return [];
      const garages = plan.garages.filter((g) => !g.overrides.includes(k)).map((g) => g.name);
      return garages.length ? [{ key: def.key, label: def.label, garages }] : [];
    });
  return removed.length ? { plan, removed } : null;
}

export function PlanAccessMatrix({ data, canEdit }: { data: PlanAccessData; canEdit: boolean }) {
  const router = useRouter();
  const initial = useMemo(() => Object.fromEntries(data.plans.map((p) => [p.id, new Set([...p.modules, ...ALWAYS_ON])])), [data]);
  const [draft, setDraft] = useState<Record<string, Set<string>>>(initial);
  const [confirming, setConfirming] = useState<Impact[] | null>(null);
  const [pending, startTransition] = useTransition();

  const dirty = data.plans.filter((p) => !sameSet(draft[p.id]!, initial[p.id]!));

  function toggle(planId: string, key: string, on: boolean) {
    setDraft((d) => {
      const next = new Set(d[planId]);
      if (on) next.add(key);
      else next.delete(key);
      return { ...d, [planId]: next };
    });
  }

  /** Ticks or clears every module in the plan. Always On modules stay on. */
  function toggleAll(planId: string, on: boolean) {
    setDraft((d) => ({ ...d, [planId]: new Set<string>([...ALWAYS_ON, ...(on ? editable : []), ...unlisted.filter((k) => d[planId]!.has(k))]) }));
  }

  function save(acknowledge: boolean) {
    const impacts = dirty.map((p) => impactOf(p, draft[p.id]!)).filter((i): i is Impact => i !== null);
    if (impacts.length && !acknowledge) {
      setConfirming(impacts);
      return;
    }
    startTransition(async () => {
      for (const p of dirty) {
        const r = await savePlanAccessAction({ planId: p.id, modules: [...draft[p.id]!], acknowledge });
        if (!r.ok) {
          toast.error(`${p.name}: ${r.message}`);
          router.refresh();
          return;
        }
      }
      toast.success(dirty.length === 1 ? `Plan access for ${dirty[0]!.name} saved. Signed-in staff see it within a minute.` : "Plan access saved. Signed-in staff see it within a minute.");
      setConfirming(null);
      router.refresh();
    });
  }

  // Keep showing the last value while the dialog fades out after it is cleared.
  const keptConfirming = useKept(confirming);

  if (data.plans.length === 0) {
    return <p className="rounded-xl border border-border bg-card px-4 py-12 text-center text-sm text-muted-foreground">Create a plan in Catalogue first.</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full text-sm">
          <thead className="sticky top-0 z-10 bg-card text-left text-muted-foreground">
            <tr className="border-b border-border">
              <th scope="col" className="min-w-56 px-4 py-3 text-sm font-medium">Module</th>
              {data.plans.map((p) => {
                const ticked = editable.filter((k) => draft[p.id]!.has(k)).length;
                return (
                  <th key={p.id} scope="col" className={cn("px-4 py-3 text-center text-sm font-medium", dirty.includes(p) && "text-primary")}>
                    <span className="block whitespace-nowrap">{p.name}</span>
                    <span className="block text-xs font-normal text-muted-foreground">
                      {p.isActive ? `${p.garages.length} ${p.garages.length === 1 ? "garage" : "garages"}` : "Inactive"}
                    </span>
                    <Checkbox
                      className="mx-auto mt-2"
                      checked={ticked === editable.length ? true : ticked === 0 ? false : "indeterminate"}
                      disabled={!canEdit || editable.length === 0}
                      onCheckedChange={(v) => toggleAll(p.id, v === true)}
                      aria-label={`All modules in ${p.name}`}
                    />
                  </th>
                );
              })}
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.key}>
              <tr className="border-b border-border bg-background">
                <th scope="colgroup" colSpan={data.plans.length + 1} className="px-4 py-2 text-left text-sm font-medium text-muted-foreground">
                  {g.label}
                </th>
              </tr>
              {g.modules.map((m) => {
                const locked = alwaysOn.has(m.key);
                return (
                  <tr key={m.key} className="border-b border-border last:border-0">
                    <th scope="row" className="px-4 py-3 text-left font-normal">
                      <span className="flex flex-wrap items-center gap-2">
                        {m.label}
                        {m.release > CURRENT_RELEASE && <StatusBadge>Release {m.release}</StatusBadge>}
                        {locked && (
                          <span className="flex items-center gap-1 text-xs text-muted-foreground">
                            <Lock className="size-3.5" aria-hidden />
                            Always On
                          </span>
                        )}
                      </span>
                    </th>
                    {data.plans.map((p) => {
                      const on = draft[p.id]!.has(m.key);
                      const changed = on !== initial[p.id]!.has(m.key);
                      return (
                        <td key={p.id} className={cn("px-4 py-3 text-center", changed && "bg-info-subtle")}>
                          <Checkbox
                            className="mx-auto"
                            checked={on}
                            disabled={locked || !canEdit}
                            onCheckedChange={(v) => toggle(p.id, m.key, Boolean(v))}
                            aria-label={`${m.label} in ${p.name}`}
                          />
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
      {groups.some((g) => g.modules.some((m) => m.release > CURRENT_RELEASE)) && (
        <p className="text-sm text-muted-foreground">Modules marked Release 2 or 3 are not built yet. A plan can include them now; garages see them only once they are released.</p>
      )}

      {canEdit && dirty.length > 0 && (
        <div className="sticky bottom-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3 shadow-md">
          <p className="text-sm text-muted-foreground">
            Unsaved changes to <span className="text-foreground">{dirty.map((p) => p.name).join(", ")}</span>
          </p>
          <div className="flex gap-2">
            <Button variant="ghost" disabled={pending} onClick={() => setDraft(initial)}>
              Discard
            </Button>
            <Button disabled={pending} onClick={() => save(false)}>
              {pending ? "Saving…" : "Save Plan Access"}
            </Button>
          </div>
        </div>
      )}

      <Dialog open={Boolean(confirming)} onOpenChange={(o) => !o && setConfirming(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Remove modules from garages using them?</DialogTitle>
            <DialogDescription>These garages lose the modules on their next request. Their data is kept, and a Garage Features override can turn a module back on.</DialogDescription>
          </DialogHeader>
          <ul className="flex max-h-72 flex-col gap-3 overflow-y-auto">
            {keptConfirming?.flatMap((i) =>
              i.removed.map((r) => (
                <li key={`${i.plan.id}-${r.key}`} className="flex gap-2 text-sm">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                  <span>
                    <span className="text-sm font-medium text-foreground">
                      {r.label} from {i.plan.name}
                    </span>
                    <span className="block text-muted-foreground">
                      {r.garages.length} {r.garages.length === 1 ? "garage" : "garages"}: {r.garages.slice(0, 5).join(", ")}
                      {r.garages.length > 5 ? ` and ${r.garages.length - 5} more` : ""}
                    </span>
                  </span>
                </li>
              )),
            )}
          </ul>
          <DialogFooter>
            <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
            <Button variant="destructive" disabled={pending} onClick={() => save(true)}>
              {pending ? "Saving…" : "Remove and Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
