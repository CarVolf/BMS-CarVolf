"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Car, FileText, MapPin, Package, Percent, ShieldCheck, Tags, Wrench, type LucideIcon } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { carVolfSyncStatus, type CarVolfSyncStatus } from "@bms-carvolf/core/config/status";
import { formatNumber } from "@bms-carvolf/utils/format";
import type { ActionResult } from "@bms-carvolf/core/lib/action";
import { importAllInventoryItems } from "@bms-carvolf/core/features/inventory/parts/import-actions";
import { addMissingDefaultRoles, addMissingTaxRates } from "@bms-carvolf/core/features/settings/carvolf-sync-actions";
import type { CarVolfSync } from "@bms-carvolf/core/features/settings/carvolf-sync";

const plural = (n: number, one: string, many = `${one}s`) => `${formatNumber(n)} ${n === 1 ? one : many}`;
const names = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

type Row = {
  key: string;
  icon: LucideIcon;
  title: string;
  how: string;
  facts: string;
  status: CarVolfSyncStatus;
  note?: React.ReactNode;
  action?: { label: string; run: () => Promise<ActionResult<unknown>> };
  /** Where this list is edited: its section of this tab, or the Parts Catalogue. */
  manage?: { label: string; href: string };
};

/**
 * Settings → Sync With CarVolf: one row per kind of data CarVolf shares, saying how it reaches
 * this garage, what the garage has, and (where the garage copies it) a button to pull in what's new.
 */
export function CarVolfSyncPanel({ data, can }: { data: CarVolfSync; can: { importParts: boolean; addRoles: boolean; addTaxRates: boolean; manageRoles: boolean } }) {
  const p = data.parts;
  const rows: Row[] = [
    {
      key: "parts",
      icon: Package,
      title: "Parts Catalogue",
      how: "CarVolf's parts, linked to the car makes and models they fit. Imported parts become yours: later CarVolf changes don't update them, and your prices stay.",
      facts: `${formatNumber(p.inCatalogue)} of ${plural(p.offered, "CarVolf part")} in your catalogue`,
      status: p.toImport ? "new" : "up_to_date",
      note: p.toImport ? `${plural(p.toImport, "part")} not in your catalogue yet.` : undefined,
      action: p.toImport && can.importParts ? { label: "Import New Parts", run: importAllInventoryItems } : undefined,
      manage: { label: "Open Parts Catalogue", href: "/inventory/parts" },
    },
    {
      key: "services",
      icon: Wrench,
      title: "Services",
      how: "Service names, prices, times and GST come from CarVolf and stay in step automatically. Your plan decides which ones you offer.",
      facts: `${plural(data.services.active, "service")} offered, of ${formatNumber(data.services.offered)} at CarVolf`,
      status: "automatic",
    },
    {
      key: "vehicles",
      icon: Car,
      title: "Vehicle Makes & Models",
      how: "Read straight from CarVolf when you add a vehicle or a part, so new makes, models and variants appear as soon as CarVolf adds them.",
      facts: `${plural(data.vehicles.makes, "make")} · ${plural(data.vehicles.models, "model")} · ${plural(data.vehicles.variants, "variant")}`,
      status: "live",
    },
    {
      key: "part-lists",
      icon: Tags,
      title: "Part Categories & Brands",
      how: "The category and brand lists offered when you add or edit a part.",
      facts: `${plural(data.partLists.categories, "category", "categories")} · ${plural(data.partLists.brands, "brand")}`,
      status: "live",
    },
    {
      key: "roles",
      icon: ShieldCheck,
      title: "Roles",
      how: "CarVolf's default roles and your own, with what each can open and change. Missing defaults can be added; roles you've changed keep your changes.",
      facts: `${formatNumber(data.roles.rows.length - data.roles.missing.length)} of ${formatNumber(data.roles.rows.length)} in your garage: ${names(data.roles.rows.map((r) => r.name))}`,
      status: data.roles.missing.length ? "new" : "up_to_date",
      note: (
        <>
          {data.roles.missing.length > 0 && <span className="block">Missing: {names(data.roles.missing)}.</span>}
          {data.roles.changed.length > 0 && (
            <span className="block">
              {names(data.roles.changed)} {data.roles.changed.length === 1 ? "differs" : "differ"} from CarVolf&rsquo;s rights.{" "}
              Open Manage Roles to reset them.
            </span>
          )}
        </>
      ),
      action: data.roles.missing.length && can.addRoles ? { label: "Add Missing Roles", run: addMissingDefaultRoles } : undefined,
      manage: can.manageRoles ? { label: "Manage Roles", href: "/settings?tab=sync&section=roles" } : undefined,
    },
    {
      key: "tax",
      icon: Percent,
      title: "Tax Rates",
      how: "GST rates by category, copied from CarVolf when your garage was set up. Missing categories can be added; your rates are never changed.",
      facts: `${formatNumber(data.taxRates.defaults - data.taxRates.missing.length)} of ${plural(data.taxRates.defaults, "CarVolf category", "CarVolf categories")} in Tax`,
      status: data.taxRates.missing.length ? "new" : "up_to_date",
      note: data.taxRates.missing.length ? `Missing: ${names(data.taxRates.missing)}.` : undefined,
      action: data.taxRates.missing.length && can.addTaxRates ? { label: "Add Missing Tax Rates", run: addMissingTaxRates } : undefined,
      manage: { label: "Manage Tax Rates", href: "/settings?tab=sync&section=tax" },
    },
    {
      key: "documents",
      icon: FileText,
      title: "Document Terms & Alerts",
      how: "Terms printed on estimates and invoices, and which events send alerts. CarVolf's defaults apply until your garage saves its own.",
      facts: `Terms: ${data.documents.own ? "your own" : "CarVolf's defaults"} · Alerts: ${data.alerts.own ? "your own" : "CarVolf's defaults"}`,
      status: data.documents.own && data.alerts.own ? "own" : "live",
    },
    {
      key: "places",
      icon: MapPin,
      title: "Locations, Facilities & Payment Methods",
      how: "States and cities for addresses, the facilities a branch can list, and the payment methods you can accept.",
      facts: `${plural(data.places.states, "state")} · ${plural(data.places.cities, "city", "cities")} · ${plural(data.places.facilities, "facility", "facilities")} · ${plural(data.places.paymentMethods, "payment method")}`,
      status: "live",
    },
  ];

  return (
    <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
      {rows.map((r) => (
        <SyncRow key={r.key} row={r} />
      ))}
    </ul>
  );
}

function SyncRow({ row: r }: { row: Row }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const s = carVolfSyncStatus[r.status];
  const Icon = r.icon;

  function run() {
    if (!r.action) return;
    const { run } = r.action;
    startTransition(async () => {
      const result = await run();
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      toast.success(result.message);
      router.refresh();
    });
  }

  return (
    <li className="flex flex-wrap items-start gap-4 px-5 py-4 sm:flex-nowrap">
      <Icon className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
          {r.title}
          <StatusBadge tone={s.color}>{s.label}</StatusBadge>
        </p>
        <p className="mt-0.5 text-sm text-muted-foreground">{r.how}</p>
        <p className="mt-1.5 text-sm text-foreground tabular-nums">{r.facts}</p>
        {r.note && <div className="mt-0.5 text-sm text-muted-foreground">{r.note}</div>}
      </div>
      {(r.action || r.manage) && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {r.manage && (
            <Button variant="ghost" asChild>
              <Link href={r.manage.href}>{r.manage.label}</Link>
            </Button>
          )}
          {r.action && (
            <Button variant="outline" onClick={run} disabled={pending}>
              {pending ? "Working…" : r.action.label}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}
