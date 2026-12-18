import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { NumberingForm } from "@/features/settings/numbering-form";
import { PageTabs } from "@/components/layout/page-tabs";
import { PageHeader } from "@/components/layout/page-header";
import { QueryTabs } from "@/components/layout/query-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { Card } from "@bms-carvolf/ui/card";
import { getSettingsData } from "@bms-carvolf/core/features/settings/queries";
import { AddTaxRateButton, TaxRatesTable } from "@/features/settings/tax-rates";
import { AlertsForm } from "@/features/settings/alerts-form";
import { CarVolfSyncPanel } from "@/features/settings/carvolf-sync";
import { carVolfSync } from "@bms-carvolf/core/features/settings/carvolf-sync";
import { WorkflowForm } from "@/features/settings/workflow-form";
import { can } from "@bms-carvolf/authorization/access";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { listRoles } from "@bms-carvolf/core/features/staff/queries";
import { NewRoleButton, RolesTable } from "@/features/staff/roles-table";
import { BackupsPanel } from "@/features/backup/backups-panel";
import { getBackupsData } from "@bms-carvolf/core/features/backup/queries";
import { DRIVE_RESULTS } from "@bms-carvolf/core/features/backup/constants";
import { SupportCodeCard } from "@/features/settings/support-code-card";

export const metadata: Metadata = { title: "Settings" };

// Backups → Back Up Now and Restore run as server actions of this page and can take minutes.
export const maxDuration = 300;

type Tab = "sync" | "workflow" | "numbering" | "alerts" | "backups" | "support";
/** Sections of Sync With CarVolf that open an editor (?tab=sync&section=…). */
type Section = "roles" | "tax";

/*
 * Settings sub-tabs are links (?tab=), so the open tab's button sits in the same row as the tabs
 * (TabsRow actions) and only that tab's data loads. Company details (legal name, GSTIN, PAN) live
 * in Garage Profile. Workflow, Numbering and Alerts show only in CarVolf support mode. Roles and tax
 * rates (CarVolf's defaults plus the garage's own) are edited in Sync With CarVolf
 * (?tab=sync&section=roles|tax); the old ?tab=roles and ?tab=tax links forward there.
 */
export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const ctx = await requireModule("settings");
  // Roles (what each role can open and change) need the staff Settings right, as before in Staff.
  const canManageRoles = can(ctx.access, "staff", "settings");
  // Backups: the settings right to see and run them (docs/security/rbac-permission-matrix.md).
  const canBackups = can(ctx.access, "settings", "settings");
  // Support Access: the garage's own admin issues the code CarVolf support needs; never in support mode.
  const canSupportCode = can(ctx.access, "settings", "settings") && !ctx.support;
  const canConfigure = can(ctx.access, "settings", "settings");

  const sp = await searchParams;
  if (sp.tab === "roles" || sp.tab === "tax") redirect(`/settings?tab=sync&section=${sp.tab}`);

  const visible: { value: Tab; label: string }[] = [
    { value: "sync", label: "Sync With CarVolf" },
    // Service workflow (Check-In, Inspections, QC) and numbering are set by CarVolf, in support mode only.
    ...(ctx.support ? [{ value: "workflow" as const, label: "Workflow" }] : []),
    ...(ctx.support ? [{ value: "numbering" as const, label: "Numbering" }] : []),
    // Alerts: CarVolf's defaults apply; support mode can still change a garage's own choices.
    ...(ctx.support ? [{ value: "alerts" as const, label: "Alerts" }] : []),
    ...(canBackups ? [{ value: "backups" as const, label: "Backups" }] : []),
    ...(canSupportCode ? [{ value: "support" as const, label: "Support Access" }] : []),
  ];
  // ?tab= opens a tab directly; otherwise the first one.
  const tab = visible.find((t) => t.value === sp.tab)?.value ?? visible[0]!.value;
  const section: Section | null = tab !== "sync" ? null : sp.section === "roles" && canManageRoles ? "roles" : sp.section === "tax" ? "tax" : null;

  const [data, roles, backups, sync] = await Promise.all([
    tab === "workflow" || tab === "numbering" || tab === "alerts" || section === "tax" ? getSettingsData() : Promise.resolve(null),
    section === "roles" ? listRoles() : Promise.resolve([]),
    tab === "backups" ? getBackupsData(ctx.garage.id) : Promise.resolve(null),
    tab === "sync" && !section ? carVolfSync(ctx.garage.id) : Promise.resolve(null),
  ]);

  const action =
    section === "roles" ? <NewRoleButton roles={roles.map((r) => ({ id: r.id, name: r.name }))} /> : section === "tax" && canConfigure ? <AddTaxRateButton /> : undefined;

  return (
    <>
      <PageHeader title="Settings" description="CarVolf data, roles, GST rates and backups." />
      <PageTabs section="settings" access={ctx.access} label="Settings" />
      <TabsRow actions={action}>
        <QueryTabs param="tab" label="Settings sections" value={tab} tabs={visible} className="mb-0" />
      </TabsRow>

      {tab === "workflow" && data && <WorkflowForm defaults={data.workflow} inPlan={data.workflowInPlan} canEdit={canConfigure} />}

      {section && <SyncSectionHeader title={section === "roles" ? "Roles" : "Tax Rates"} />}

      {section === "roles" && (
        <Card className="gap-0 py-0">
          <RolesTable rows={roles} />
        </Card>
      )}

      {section === "tax" && data && <TaxRatesTable rows={data.rates} canEdit={canConfigure} />}

      {tab === "sync" && sync && (
        <CarVolfSyncPanel
          data={sync}
          can={{ importParts: can(ctx.access, "inventory", "create"), addRoles: canManageRoles, addTaxRates: canConfigure, manageRoles: canManageRoles }}
        />
      )}

      {/* CarVolf Super Admin only: each series issues numbers in order and never reuses one. */}
      {tab === "numbering" && data && <NumberingForm rows={data.numbering} garageCode={ctx.garage.code} />}

      {tab === "alerts" && data && <AlertsForm defaults={data.alerts} canEdit={canConfigure} />}

      {tab === "backups" && backups && (
        // CarVolf support mode can look but not change or restore: the garage's own admin decides.
        <BackupsPanel
          data={backups}
          notice={typeof sp.drive === "string" && sp.drive in DRIVE_RESULTS ? DRIVE_RESULTS[sp.drive as keyof typeof DRIVE_RESULTS] : null}
          garageId={ctx.garage.id}
          garageCode={ctx.garage.code}
          canChange={!ctx.support}
          canDownload={!ctx.support && can(ctx.access, "settings", "export")}
          canRestore={!ctx.support && can(ctx.access, "settings", "delete")}
        />
      )}

      {tab === "support" && <SupportCodeCard />}
    </>
  );
}

/** Above an editor opened from Sync With CarVolf: the way back to the list, and what is open. */
function SyncSectionHeader({ title }: { title: string }) {
  return (
    <div className="mb-3 flex items-center gap-2 text-sm">
      <Link href="/settings?tab=sync" className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden />
        Sync With CarVolf
      </Link>
      <span className="text-muted-foreground" aria-hidden>
        /
      </span>
      <h2 className="font-medium text-foreground">{title}</h2>
    </div>
  );
}
