import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { asc, sql } from "drizzle-orm";
import { PageHeader } from "@/components/layout/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bms-carvolf/ui/tabs";
import type { PlatformArea } from "@bms-carvolf/config/modules";
import { saveAlertDefaults, savePaymentMethods } from "@bms-carvolf/core/features/platform/console-settings/actions";
import { allConsoleSettings } from "@bms-carvolf/core/features/platform/console-settings/store";
import { SettingsTabs, settingsTabsFor } from "@/features/platform/settings/settings-tabs";
import { DocumentTermsCard, NameListCard, RolesCard, TaxDefaultsCard } from "@/features/platform/console-settings/ui";
import { AlertsForm } from "@/features/settings/alerts-form";
import { EmailPreview } from "@/features/platform/console-settings/email-preview";
import { sampleEmails } from "@bms-carvolf/core/server/email/samples";
import { db } from "@bms-carvolf/core/server/db";
import { platformRole } from "@bms-carvolf/database/schema";
import { requirePlatform } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Console Settings" };

/**
 * Console Settings: Super Admins only. Console team setup, and defaults garages use. Admins who can
 * open another Settings tab (Platform Branding) go to that one.
 */
export default async function ConsoleSettingsPage() {
  const ctx = await requirePlatform();
  if (ctx.platform.role !== "super_admin") redirect(settingsTabsFor(ctx.platform)[0]?.href ?? "/admin");
  const [settings, roles] = await Promise.all([
    allConsoleSettings(),
    db
      .select({
        id: platformRole.id,
        name: platformRole.name,
        description: platformRole.description,
        areas: platformRole.areas,
        admins: sql<number>`(select count(*)::int from platform_admin pa where pa.platform_role_id = "platform_role"."id")`,
      })
      .from(platformRole)
      .orderBy(asc(platformRole.name)),
  ]);

  return (
    <>
      <PageHeader title="Console Settings" description="Your console team's roles, and the defaults garages use. Super Admins only." />
      <SettingsTabs />
      <Tabs defaultValue="roles">
        <TabsList>
          <TabsTrigger value="roles">Roles</TabsTrigger>
          <TabsTrigger value="documents">Document Terms</TabsTrigger>
          <TabsTrigger value="tax">Tax Rates</TabsTrigger>
          <TabsTrigger value="payments">Payment Methods</TabsTrigger>
          <TabsTrigger value="alerts">Alerts</TabsTrigger>
          <TabsTrigger value="emails">Emails</TabsTrigger>
        </TabsList>
        <TabsContent value="roles" className="mt-4">
          <RolesCard rows={roles.map((r) => ({ ...r, areas: r.areas as PlatformArea[] }))} />
        </TabsContent>
        <TabsContent value="documents" className="mt-4">
          <DocumentTermsCard defaults={settings.documentDefaults} />
        </TabsContent>
        <TabsContent value="tax" className="mt-4">
          <TaxDefaultsCard rates={settings.taxDefaults} />
        </TabsContent>
        <TabsContent value="payments" className="mt-4">
          <NameListCard
            title="Payment Methods"
            description="What garages can tick as accepted on a branch's Facilities tab. Removing one takes it off the choices; branches keep it until they next save."
            items={settings.paymentMethods}
            noun="payment method"
            max={20}
            placeholder="UPI"
            save={savePaymentMethods}
          />
        </TabsContent>
        <TabsContent value="alerts" className="mt-4">
          <p className="mb-3 text-sm text-muted-foreground">Used by every garage that hasn&apos;t saved its own alert choices.</p>
          <AlertsForm defaults={settings.alertDefaults} canEdit save={saveAlertDefaults} />
        </TabsContent>
        <TabsContent value="emails" className="mt-4">
          <EmailPreview
            samples={sampleEmails().map((s) => ({ key: s.key, label: s.label, subject: s.email.subject, html: s.email.html }))}
            configured={Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM)}
            myEmail={ctx.user.email}
          />
        </TabsContent>
      </Tabs>
    </>
  );
}
