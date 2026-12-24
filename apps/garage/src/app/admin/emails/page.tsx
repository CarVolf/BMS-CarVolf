import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { asc, eq, isNull } from "drizzle-orm";
import { PageHeader } from "@/components/layout/page-header";
import { PageTabs } from "@/components/layout/page-tabs";
import { countOwnerRecipients, previewOwnerEmail } from "@bms-carvolf/core/features/platform/owner-emails/actions";
import { OwnerEmailComposer } from "@/features/platform/owner-emails/composer";
import { startingEmail } from "@bms-carvolf/core/features/platform/owner-emails/defaults";
import { readSignatures } from "@bms-carvolf/core/features/platform/owner-emails/signature";
import { garageAppUrl } from "@bms-carvolf/core/env";
import { db } from "@bms-carvolf/core/server/db";
import { garage, plan } from "@bms-carvolf/database/schema";
import { requirePlatform } from "@bms-carvolf/core/server/auth/session";
import { blobStorageOn } from "@bms-carvolf/core/server/storage";
import { EMAIL_TABS } from "./tabs";
import { planOrder } from "@bms-carvolf/core/features/subscription/plan-order";

export const metadata: Metadata = { title: "Emails" };

/** Super Admin: write an email from CarVolf to Garage Admins or to addresses typed in. */
export default async function EmailsPage() {
  const ctx = await requirePlatform("garages");
  if (ctx.platform.role !== "super_admin") redirect("/admin");
  const [garages, plans, signatures] = await Promise.all([
    db.select({ id: garage.id, name: garage.name, code: garage.code, status: garage.status }).from(garage).where(isNull(garage.deletedAt)).orderBy(asc(garage.name)),
    db.select({ id: plan.id, name: plan.name }).from(plan).where(eq(plan.isActive, true)).orderBy(...planOrder),
    readSignatures(ctx.user.id),
  ]);
  // The opening count and preview, so the page doesn't call back for them while it loads.
  const start = startingEmail(garageAppUrl(), signatures[0] ?? null);
  const [count, preview] = await Promise.all([countOwnerRecipients({ kind: start.kind, audience: start.audience }), previewOwnerEmail(start)]);

  return (
    <>
      <PageHeader title="Emails" description="Updates, notices and offers from CarVolf." />
      <PageTabs tabs={EMAIL_TABS} label="Emails" />
      <OwnerEmailComposer
        garages={garages}
        plans={plans}
        appUrl={garageAppUrl()}
        signatures={signatures}
        blob={blobStorageOn()}
        initial={{ count: count.ok ? count.data : null, preview: preview.ok ? preview.data : null }}
      />
    </>
  );
}
