import type { Metadata } from "next";
import { Building2 } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { MODULES } from "@bms-carvolf/config/modules";
import { moduleReleased } from "@bms-carvolf/config/products";
import { requirePlatform } from "@bms-carvolf/core/server/auth/session";
import { FeaturesPanel, type FeatureItem } from "@/features/platform/features/features-panel";
import { GaragePicker } from "@/features/platform/features/garage-list";
import { featureMatrix, garageFeatures, TOGGLEABLE } from "@bms-carvolf/core/features/platform/features/queries";

export const metadata: Metadata = { title: "Garage Features" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function FeaturesPage({ searchParams }: PageProps<"/admin/features">) {
  await requirePlatform("features");
  const sp = await searchParams;
  const garageId = typeof sp.garage === "string" && UUID.test(sp.garage) ? sp.garage : null;
  const [matrix, selected] = await Promise.all([featureMatrix(), garageId ? garageFeatures(garageId) : Promise.resolve(null)]);

  const allItems: FeatureItem[] = MODULES.filter((m) => moduleReleased(m.key)).map((m) => {
    const alwaysOn = "alwaysOn" in m && Boolean(m.alwaysOn);
    const s = matrix.modules[m.key];
    const count = alwaysOn ? matrix.garages.length : (s?.on ?? 0);
    return { key: m.key, label: m.label, group: m.group, release: m.release, alwaysOn, on: count === matrix.garages.length && count > 0, count, overridden: s?.overridden ?? 0 };
  });

  return (
    <>
      <PageHeader title="Garage Features" description="Switch features on or off for one garage, or for every garage at once. Garages follow their plan unless set apart here." />
      <div className="flex flex-col gap-4">
        {matrix.garages.length > 0 && <GaragePicker garages={matrix.garages} selectedId={selected ? selected.garage.id : null} total={TOGGLEABLE.length} />}
        <div className="min-w-0">
          {garageId && !selected ? (
            <div className="rounded-xl border border-border bg-card">
              <EmptyState icon={Building2} title="Garage not found" description="It may have been archived. Pick another garage from the list." />
            </div>
          ) : selected ? (
            <FeaturesPanel
              trackQuantity={selected.trackQuantity}
              opening={selected.opening}
              scope={{ kind: "garage", id: selected.garage.id, name: selected.garage.name, code: selected.garage.code, planName: selected.plan?.name ?? null }}
              items={selected.rows.map((r) => ({
                key: r.key,
                label: r.label,
                group: MODULES.find((m) => m.key === r.key)!.group,
                release: r.release,
                alwaysOn: r.alwaysOn,
                on: r.effective,
                planDefault: r.planDefault,
                override: r.override,
                lineOff: r.lineOff,
              }))}
            />
          ) : matrix.garages.length === 0 ? (
            <div className="rounded-xl border border-border bg-card">
              <EmptyState icon={Building2} title="No garages yet" description="Garages appear here once they are onboarded in Garages." />
            </div>
          ) : (
            <FeaturesPanel scope={{ kind: "all", garages: matrix.garages.length }} items={allItems} />
          )}
        </div>
      </div>
    </>
  );
}
