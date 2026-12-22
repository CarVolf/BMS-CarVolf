"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Lock, RotateCcw } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { PresenceFor } from "@bms-carvolf/ui/presence-for";
import { Switch } from "@bms-carvolf/ui/switch";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { FormField } from "@/components/forms/form-field";
import { MODULE_DESCRIPTIONS } from "@bms-carvolf/config/module-descriptions";
import { NAV_ICONS } from "@bms-carvolf/ui/module-icons";
import { CURRENT_RELEASE, FEATURE_KEYS, type ModuleKey } from "@bms-carvolf/config/modules";
import { formatDate, formatNumber } from "@bms-carvolf/utils/format";
import { cn } from "@bms-carvolf/ui/utils";
import { applyModuleStateAction, setStockTrackingAction } from "@bms-carvolf/core/features/platform/features/actions";
import { featureMenu } from "@bms-carvolf/core/features/platform/features/menu-tree";
import { useIsSuperAdmin } from "../console-role";
import { openingNote, type OpeningCount } from "@bms-carvolf/core/features/inventory/stock-counts/opening-note";

export type FeatureScope = { kind: "all"; garages: number } | { kind: "garage"; id: string; name: string; code: string; planName: string | null };

/** One module as the page shows it, for one garage or across all garages. */
export type FeatureItem = {
  key: ModuleKey;
  label: string;
  group: string;
  release: number;
  alwaysOn: boolean;
  /** One garage: on or off. All garages: how many have it on. */
  on: boolean;
  count?: number;
  /** One garage: the plan's default and the override, if any. */
  planDefault?: boolean;
  override?: { enabled: boolean; reason: string | null; updatedBy: string | null; updatedAt: Date } | null;
  /** One garage: the product line that is off and would bring this; the switch is locked while it is. */
  lineOff?: string | null;
  /** All garages: how many have an override on it. */
  overridden?: number;
};

type Target = "on" | "off" | "plan";
/** A module switch, or (stock) the garage's Track Inventory setting. */
type Change = { keys: ModuleKey[]; target: Target; label: string; affected: string; stock?: boolean; blocked?: boolean };

const MENU = featureMenu();

/** Not built yet: saved, but garages don't see it until its release ships (ModuleDef.release). */
const unbuilt = (i: { release: number }) => i.release > CURRENT_RELEASE;
const NOT_BUILT = "Not built yet. Garages won't see it until it is released, even when it is on.";

/** "A", "A and B", "A, B and C". */
const names = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

function AlwaysOn() {
  return (
    <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
      <Lock className="size-4" aria-hidden />
      Always On
    </span>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${formatNumber(n)} ${n === 1 ? one : many}`;

/**
 * Garage Features: a list of the garage's side menu sections; picking one shows only the pages and
 * page options inside it, for one garage or every garage at once. A section with several pages has
 * its own switch for all of them. Every change is confirmed with what it affects and asks why
 * (it lands in each garage's activity log); Reset to Plan puts a garage back on its plan.
 */
export function FeaturesPanel({ scope, items, trackQuantity, opening = [] }: { scope: FeatureScope; items: FeatureItem[]; trackQuantity?: boolean; opening?: OpeningCount[] }) {
  const superAdmin = useIsSuperAdmin();
  const [change, setChange] = useState<Change | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const all = scope.kind === "all";
  const n = all ? scope.garages : 1;
  const switchable = items.filter((i) => !i.alwaysOn && !i.lineOff);
  const onCount = switchable.filter((i) => i.on).length;
  const overrides = all ? switchable.reduce((s, i) => s + (i.overridden ?? 0), 0) : switchable.filter((i) => i.override).length;
  const byKey = new Map(items.map((i) => [i.key, i]));
  const menu = MENU.map((g) => ({
    ...g,
    entries: g.entries.map((e) => ({ ...e, items: e.options.flatMap((k) => byKey.get(k) ?? []) })).filter((e) => e.items.length > 0),
  })).filter((g) => g.entries.length > 0);
  const entries = menu.flatMap((g) => g.entries);
  const current = entries.find((e) => e.key === active) ?? entries[0];
  const where = all ? (n === 1 ? "the 1 garage" : `all ${plural(n, "garage")}`) : scope.name;

  function toggle(item: FeatureItem, next: boolean) {
    const affected = all
      ? next
        ? `${plural(n - (item.count ?? 0), "garage")} that have it off get it.`
        : `${plural(item.count ?? 0, "garage")} that have it on lose it. Their data is kept.`
      : next
        ? `Staff at ${where} see it within a minute, if their role allows it.`
        : `It disappears for everyone at ${where} within a minute. Their data is kept.`;
    setChange({
      keys: [item.key],
      target: next ? "on" : "off",
      label: `Turn ${item.label} ${next ? "on" : "off"} for ${where}?`,
      affected: unbuilt(item) && next ? `The setting is saved, but ${item.label} is not built yet: no one sees it until Release ${item.release}.` : affected,
    });
  }

  function resetOne(item: FeatureItem) {
    setChange({
      keys: [item.key],
      target: "plan",
      label: `Reset ${item.label} to the plan${all ? " for every garage" : ""}?`,
      affected: all
        ? `${plural(item.overridden ?? 0, "garage")} with an override go back to what their plan includes.`
        : `${item.label} will be ${item.planDefault ? "on" : "off"}, as ${scope.planName ? `the ${scope.planName} plan` : "the garage's plan"} sets it.`,
    });
  }

  function bulk(target: Target) {
    const keys = switchable.map((i) => i.key);
    setChange({
      keys,
      target,
      label: target === "plan" ? `Reset every feature to the plan for ${where}?` : `Turn every feature ${target} for ${where}?`,
      affected:
        target === "plan"
          ? `${plural(overrides, "override")} ${overrides === 1 ? "is" : "are"} removed; each garage gets what its plan includes.`
          : `All ${switchable.length} switchable features. Overview, Garage Profile, Settings and Plan Details are always on.${target === "off" ? " Data is kept." : switchable.some(unbuilt) ? " Features under Later Releases are not built yet and stay hidden until released." : ""}`,
    });
  }

  /** A section's pages (feature switches aside) and how many are on, for one garage or every garage. */
  function entryState(list: FeatureItem[]) {
    const screens = list.filter((i) => !i.alwaysOn && !i.lineOff && !FEATURE_KEYS.includes(i.key));
    const onN = screens.filter((i) => (all ? (i.count ?? 0) === n && n > 0 : i.on)).length;
    return { screens, onN, someOn: screens.some((i) => (all ? (i.count ?? 0) > 0 : i.on)), allOn: screens.length > 0 && onN === screens.length };
  }

  function isMixed(item: FeatureItem) {
    return all && (item.count ?? 0) > 0 && (item.count ?? 0) < n;
  }

  /** What staff see after turning pages on: built ones appear, unbuilt ones wait for their release. */
  function entryOnNote(screens: FeatureItem[]) {
    const later = screens.filter(unbuilt);
    if (later.length === 0) return "Staff see them within a minute, if their role allows it.";
    if (later.length === screens.length) return "They are not built yet: no one sees them until they are released.";
    return `${names(later.map((i) => i.label))} ${later.length === 1 ? "is" : "are"} not built yet and stay hidden until released.`;
  }

  /** Turn every page of one sidebar item on or off; feature switches inside it keep their own setting. */
  function toggleEntry(label: string, screens: FeatureItem[], next: boolean) {
    const pages = names(screens.map((i) => i.label));
    setChange({
      keys: screens.map((i) => i.key),
      target: next ? "on" : "off",
      label: `Turn ${label} ${next ? "on" : "off"} for ${where}?`,
      affected: next ? `${pages} turn on. ${entryOnNote(screens)}` : `${pages} turn off. Their data is kept.`,
    });
  }

  /** Inventory → Parts Catalogue → Track Inventory, set by CarVolf for one garage. */
  function toggleStock(next: boolean) {
    const start = openingNote(opening);
    setChange({
      keys: [],
      target: next ? "on" : "off",
      stock: true,
      blocked: next && start.blocked,
      label: `Turn Track Inventory ${next ? "on" : "off"} for ${where}?`,
      affected: next
        ? start.text
        : "Stock is no longer counted and quantities are hidden. Stock held for open job cards is released, and staff mark parts In Stock or Out of Stock by hand.",
    });
  }

  /** The Inventory section's extra row: a garage setting, not a plan module. */
  function stockRow() {
    return (
      <li className="flex items-center gap-4 border-b border-border py-4 last:border-0">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
            Track Inventory
            <StatusBadge>Garage Setting</StatusBadge>
          </p>
          <p className="text-sm text-muted-foreground">
            Count stock, reserve parts for job cards and show quantities. When off, staff mark parts In Stock or Out of Stock.
            {all ? " · Set for each garage: pick one to change it" : ` · ${trackQuantity ? "On" : "Off"}${superAdmin ? "" : " · Only a Super Admin can change it"}`}
          </p>
        </div>
        {!all && trackQuantity !== undefined && superAdmin && (
          <Switch checked={trackQuantity} onCheckedChange={toggleStock} aria-label={`Track Inventory: ${trackQuantity ? "on" : "off"}`} />
        )}
      </li>
    );
  }

  /** One switch: the label, what it is, where its setting comes from, and its controls. */
  function featureRow(item: FeatureItem, label: string, note: string | null) {
    const mixed = isMixed(item);
    return (
      <>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
            {label}
            {unbuilt(item) && <StatusBadge>Release {item.release}</StatusBadge>}
            {FEATURE_KEYS.includes(item.key) && <StatusBadge>Page Option</StatusBadge>}
            {item.lineOff && <StatusBadge>Product Line Off</StatusBadge>}
          </p>
          <p className="text-sm text-muted-foreground">
            {MODULE_DESCRIPTIONS[item.key]}
            {" · "}
            {item.alwaysOn ? "Every garage has it" : all ? `On for ${formatNumber(item.count ?? 0)} of ${formatNumber(n)}` : sourceLine(item, scope.kind === "garage" ? scope.planName : null)}
            {note ? ` · ${note}` : ""}
          </p>
          {item.lineOff && <p className="mt-0.5 text-xs text-muted-foreground">Comes with {item.lineOff}, which is off for this garage. A Super Admin switches it on the garage&apos;s Product Lines tab.</p>}
          {unbuilt(item) && <p className="mt-0.5 text-xs text-muted-foreground">{NOT_BUILT}</p>}
          {all && (item.overridden ?? 0) > 0 && <p className="mt-0.5 text-xs text-muted-foreground">{plural(item.overridden ?? 0, "garage")} set apart from their plan</p>}
          {!all && item.override?.reason && <p className="mt-0.5 text-xs text-muted-foreground">Reason: {item.override.reason}</p>}
        </div>
        {item.alwaysOn ? (
          <AlwaysOn />
        ) : (
          <div className="flex items-center gap-3">
            {(all ? (item.overridden ?? 0) > 0 : Boolean(item.override)) && (
              <Button size="sm" variant="ghost" onClick={() => resetOne(item)}>
                <RotateCcw />
                Reset to Plan
              </Button>
            )}
            {mixed && <span className="text-xs text-muted-foreground">Mixed</span>}
            <Switch
              checked={item.on}
              disabled={Boolean(item.lineOff)}
              onCheckedChange={(v) => toggle(item, v)}
              aria-label={`${item.label}: ${all ? `on for ${item.count ?? 0} of ${n} garages` : item.on ? "on" : "off"}`}
            />
          </div>
        )}
      </>
    );
  }

  return (
    <section aria-labelledby="features-heading" className="overflow-hidden rounded-xl border border-border bg-card">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border px-6 py-5">
        <div className="min-w-0">
          <h2 id="features-heading" className="text-lg font-semibold">
            {all ? "All Garages" : scope.name}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {all ? (
              `Changes apply to ${where}.`
            ) : (
              <>
                <span className="font-mono">{scope.code}</span> · {scope.planName ? `${scope.planName} plan` : "No live plan"} · {onCount} of {switchable.length} on
                {overrides ? ` · ${plural(overrides, "override")}` : ""}
              </>
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {overrides > 0 && (
            <Button variant="ghost" onClick={() => bulk("plan")}>
              <RotateCcw />
              Reset All to Plan
            </Button>
          )}
          <Button variant="outline" onClick={() => bulk("off")}>
            Turn All Off
          </Button>
          <Button variant="outline" onClick={() => bulk("on")}>
            Turn All On
          </Button>
        </div>
      </header>

      <div className="grid md:grid-cols-[240px_minmax(0,1fr)]">
        <nav aria-label="Side menu sections" className="border-b border-border py-3 md:border-r md:border-b-0">
          {menu.map((g) => (
            <div key={g.key} className="pb-2">
              <h3 className="px-6 pt-2 pb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase md:px-4">{g.label}</h3>
              <ul>
                {g.entries.map((entry) => {
                  const Icon = NAV_ICONS[entry.icon];
                  const st = entryState(entry.items);
                  const selected = entry.key === current?.key;
                  return (
                    <li key={entry.key}>
                      <button
                        type="button"
                        onClick={() => setActive(entry.key)}
                        aria-current={selected ? "true" : undefined}
                        className={cn("flex w-full items-center gap-3 px-6 py-2 text-left hover:bg-accent md:px-4", selected && "bg-info-subtle hover:bg-info-subtle")}
                      >
                        <Icon className={cn("size-4 shrink-0", selected || st.someOn ? "text-primary" : "text-muted-foreground")} aria-hidden />
                        <span className={cn("min-w-0 flex-1 truncate text-sm", selected && "font-medium text-info-text")}>{entry.label}</span>
                        <span className={cn("shrink-0 text-xs tabular-nums", selected ? "text-info-text" : "text-muted-foreground")}>{st.screens.length ? `${st.onN}/${st.screens.length}` : <Lock className="size-3.5" aria-label={entry.items.some((i) => i.lineOff) ? "Product line off" : "Always on"} />}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        {current && (
          <div className="min-w-0 px-6 py-5">
            {(() => {
              const Icon = NAV_ICONS[current.icon];
              const st = entryState(current.items);
              const also = current.sharedWith ? `Same switch as ${current.sharedWith}` : current.alsoIn.length ? `Also opens ${names(current.alsoIn)}` : null;
              return (
                <div className="flex items-center gap-4 border-b border-border pb-4">
                  <Icon className={cn("size-5 shrink-0", st.someOn ? "text-primary" : "text-muted-foreground")} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <h3 className="text-base font-semibold">{current.label}</h3>
                    <p className="text-sm text-muted-foreground">
                      {st.screens.length === 0 ? (current.items.some((i) => i.lineOff) ? "Product line off for this garage" : "Every garage has these pages") : `${st.onN} of ${st.screens.length} ${st.screens.length === 1 ? "page" : "pages"} on${all ? " for every garage" : ""}`}
                      {also ? ` · ${also}` : ""}
                    </p>
                  </div>
                  {st.screens.length > 1 && (
                    <div className="flex items-center gap-3">
                      {st.someOn && !st.allOn && <span className="text-xs text-muted-foreground">Mixed</span>}
                      <Switch checked={st.allOn} onCheckedChange={(v) => toggleEntry(current.label, st.screens, v)} aria-label={`All ${current.label} pages: ${st.onN} of ${st.screens.length} on`} />
                    </div>
                  )}
                </div>
              );
            })()}
            <ul>
              {current.items.map((item) => (
                <li key={item.key} className="flex items-center gap-4 border-b border-border py-4 last:border-0">
                  {featureRow(item, item.label, null)}
                </li>
              ))}
              {current.key === "inventory" && stockRow()}
            </ul>
          </div>
        )}
      </div>
      <PresenceFor value={change}>{(kept, o) => <ChangeDialog scope={scope} change={kept} open={o} onClose={() => setChange(null)} />}</PresenceFor>
    </section>
  );
}

/** Why a garage has a feature on or off: its plan, or CarVolf's override. */
function sourceLine(item: FeatureItem, planName: string | null): string {
  if (item.override) return `Turned ${item.override.enabled ? "on" : "off"} by ${item.override.updatedBy ?? "CarVolf"} on ${formatDate(item.override.updatedAt)}`;
  if (!planName) return item.on ? "On" : "Off: no live plan";
  return item.planDefault ? `From the ${planName} plan` : `Not in the ${planName} plan`;
}

function ChangeDialog({ scope, change, open, onClose }: { scope: FeatureScope; change: Change; open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  const reset = change.target === "plan";

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!reset && reason.trim().length < 3) {
      setError(change.stock ? "Enter why, for the garage's activity log." : "Enter why, for the garages' activity logs.");
      return;
    }
    startTransition(async () => {
      const r =
        change.stock && scope.kind === "garage"
          ? await setStockTrackingAction({ garageId: scope.id, trackQuantity: change.target === "on", reason })
          : await applyModuleStateAction({
              garageId: scope.kind === "garage" ? scope.id : null,
              moduleKeys: change.keys,
              target: change.target,
              reason: reset ? undefined : reason,
            });
      if (!r.ok) {
        setError(r.fieldErrors?.reason?.[0] ?? r.message);
        return;
      }
      toast.success(r.message);
      onClose();
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="pr-6">{change.label}</DialogTitle>
          <DialogDescription>{change.affected}</DialogDescription>
        </DialogHeader>
        <form id="feature-change-form" method="post" onSubmit={submit} className="flex flex-col gap-4" noValidate>
          {!reset ? (
            <FormField label="Reason" required error={error ?? undefined} help={change.stock ? "Saved in the garage's activity log." : "Saved in each garage's activity log."}>
              {(p) => <Textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} rows={2} placeholder={change.stock ? change.target === "on" ? "Owner wants stock counted" : "Owner asked to stop counting stock" : "Pilot of Workshop Monitor agreed with the owner"} />}
            </FormField>
          ) : (
            error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )
          )}
        </form>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button type="submit" form="feature-change-form" variant={change.target === "off" ? "destructive" : "default"} disabled={busy || change.blocked}>
            {busy ? "Saving…" : reset ? "Reset to Plan" : change.target === "on" ? "Turn On" : "Turn Off"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
