import type { Metadata } from "next";
import { Home, SlidersHorizontal } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { PageTabs } from "@/components/layout/page-tabs";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bms-carvolf/ui/tabs";
import { EditGarageProfileButton } from "@/features/garage-profile/profile-form";
import { ProfileHero, ProfileOverview, ProfilePreferences } from "@/features/garage-profile/profile-details";
import { SOCIAL_LINKS, socialHandle, type SocialKey } from "@bms-carvolf/core/features/garage-profile/schemas";
import { garageStats, getGarageProfile, isStatRange, STAT_RANGES, type StatRange } from "@bms-carvolf/core/features/garage-profile/queries";
import { DEFAULT_GARAGE_COVER } from "@bms-carvolf/core/features/platform/branding/assets";
import { getBrandAssets } from "@bms-carvolf/core/features/platform/branding/queries";
import { can } from "@bms-carvolf/authorization/access";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { garageRatingStats } from "@bms-carvolf/core/features/ratings/service";
import { neverEnds } from "@bms-carvolf/core/features/subscription/rules";

export const metadata: Metadata = { title: "Garage Profile" };

export default async function GarageProfilePage({ searchParams }: PageProps<"/garage">) {
  const ctx = await requireModule("garage_profile");
  const sp = await searchParams;
  const range: StatRange = isStatRange(sp.range) ? sp.range : "7d";
  const [data, brand, stats, rating] = await Promise.all([getGarageProfile(), getBrandAssets(), garageStats(range), garageRatingStats(ctx.garage.id, null)]);
  const g = data.garage;
  const p = data.profile;
  const sub = data.subscription;
  const nameReq = data.pending.name;
  const validTill = sub ? (sub.status === "trialing" && sub.trialEndsAt ? sub.trialEndsAt : neverEnds(sub.currentPeriodEnd) ? null : sub.currentPeriodEnd) : null;
  const pb = data.primaryBranch;
  const canEdit = can(ctx.access, "garage_profile", "edit");
  const pendingName = nameReq ? { requested: String(nameReq.requestedValue ?? ""), since: nameReq.createdAt } : null;
  const gstinReq = data.pending.gstin;
  const pendingGstin = gstinReq ? { requested: String(gstinReq.requestedValue ?? ""), since: gstinReq.createdAt } : null;
  const defaults = {
    name: g.name,
    tagline: g.tagline ?? "",
    description: g.description ?? "",
    phone: g.phone ? formatMobile(g.phone) : "",
    email: g.email ?? "",
    website: g.website ?? "",
    establishedYear: g.establishedYear ? String(g.establishedYear) : "",
    businessType: g.type,
    legalName: g.legalName ?? "",
    gstin: g.gstin ?? "",
    pan: g.pan ?? "",
    owner: { name: p.owner.name ?? "", phone: p.owner.phone ? formatMobile(p.owner.phone) : "", email: p.owner.email ?? "", designation: p.owner.designation ?? "" },
    // The form edits usernames; the profile stores full links.
    social: Object.fromEntries(SOCIAL_LINKS.map(({ key, base }) => [key, socialHandle(base, p.social[key])])) as Record<SocialKey, string>,
    preferences: p.preferences,
  };

  return (
    <>
      <PageHeader title="Garage Profile" description="How this garage appears to customers on CarVolf." />
      <PageTabs
        section="settings"
        access={ctx.access}
        label="Settings"
        actions={
          canEdit ? (
            <EditGarageProfileButton
              defaults={defaults}
              pendingName={pendingName}
              pendingGstin={pendingGstin}
              images={{ icon: g.logoKey, defaultIcon: brand.garageIcon ?? "/brand/carvolf-logo.svg" }}
            />
          ) : undefined
        }
      />
      <div className="flex flex-col gap-4">
        <ProfileHero
          garage={g}
          cover={g.coverKey ?? brand.garageCover ?? DEFAULT_GARAGE_COVER}
          icon={g.logoKey ?? brand.garageIcon ?? "/brand/carvolf-logo.svg"}
          city={pb ? [pb.cityName, pb.stateName].filter(Boolean).join(", ") || null : null}
          plan={sub ? { name: sub.planName, validTill, trial: sub.status === "trialing" } : null}
          canSeePlan={can(ctx.access, "subscription")}
          rating={rating}
        />
        <Tabs defaultValue="overview">
          <TabsList>
            <TabsTrigger value="overview">
              <Home />
              Overview
            </TabsTrigger>
            <TabsTrigger value="preferences">
              <SlidersHorizontal />
              Preferences
            </TabsTrigger>
          </TabsList>
          <TabsContent value="overview" className="mt-4">
            <ProfileOverview
              garage={g}
              profile={p}
              pendingName={nameReq ? String(nameReq.requestedValue ?? "") : null}
              pendingGstin={gstinReq ? String(gstinReq.requestedValue ?? "") : null}
              payments={pb ? { upiId: pb.upiId, branchName: pb.name, branchId: pb.id, bank: pb.payments.bank, methods: pb.payments.methods } : null}
              canEditPayments={can(ctx.access, "branches", "edit")}
              stats={stats}
              range={range}
              ranges={Object.entries(STAT_RANGES).map(([value, r]) => ({ value, label: r.label }))}
            />
          </TabsContent>
          <TabsContent value="preferences" className="mt-4 flex flex-col gap-4">
            <ProfilePreferences profile={p} />
          </TabsContent>
        </Tabs>
      </div>
    </>
  );
}
