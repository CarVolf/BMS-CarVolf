import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { NumberingForm } from "@/features/settings/numbering-form";
import { PageTabs } from "@/components/layout/page-tabs";
import { PageHeader } from "@/components/layout/page-header";
import { QueryTabs } from "@/components/layout/query-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { Card } from "@bms-carvolf/ui/card";
import { getSettingsData } from "@bms-carvolf/core/features/settings/queries";
import { AddTaxRateButton, TaxRatesTable } from "@/features/settings/tax-rates";
import { AlertsForm } from "@/features/settings/alerts-form";
import { WorkflowForm } from "@/features/settings/workflow-form";
import { can, hasFeature } from "@bms-carvolf/authorization/access";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { listRoles } from "@bms-carvolf/core/features/staff/queries";
import { NewRoleButton, RolesTable } from "@/features/staff/roles-table";
import { BackupsPanel } from "@/features/backup/backups-panel";
import { getBackupsData } from "@bms-carvolf/core/features/backup/queries";
import { DRIVE_RESULTS } from "@bms-carvolf/core/features/backup/constants";
import { AddServiceButton, ServicesTable } from "@/features/settings/services";
import { listOwnServices, servicePartOptions } from "@bms-carvolf/core/features/services/queries";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { SupportCodeCard } from "@/features/settings/support-code-card";

export const metadata: Metadata = { title: "Settings" };

// Backups → Back Up Now and Restore run as server actions of this page and can take minutes.
export const maxDuration = 300;

type Tab = "workflow" | "roles" | "services" | "tax" | "numbering" | "alerts" | "backups" | "support";

/*
 * Settings sub-tabs are links (?tab=), so the open tab's button sits in the same row as the tabs
 * (TabsRow actions) and only that tab's data loads. Company details (legal name, GSTIN, PAN) live
 * in Garage Profile. Workflow, Numbering and Alerts show only in CarVolf support mode. The Sync With
 * CarVolf tab is gone (18 Dec 2026): its old ?tab=sync links land on Roles or Tax, or the first tab.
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
  // Services: only while a Super Admin has them on (Garage Features). CarVolf support looks, the garage edits.
  const servicesOn = hasFeature(ctx.access, "job_services");
  const canEditServices = canConfigure && !ctx.support;

  const sp = await searchParams;
  if (sp.tab === "sync") redirect(sp.section === "roles" || sp.section === "tax" ? `/settings?tab=${sp.section}` : "/settings");

  const visible: { value: Tab; label: string }[] = [
    // Service workflow (Check-In, Inspections, QC) and numbering are set by CarVolf, in support mode only.
    ...(ctx.support ? [{ value: "workflow" as const, label: "Workflow" }] : []),
    ...(canManageRoles ? [{ value: "roles" as const, label: "Roles" }] : []),
    ...(servicesOn ? [{ value: "services" as const, label: "Services" }] : []),
    { value: "tax", label: "Tax" },
    ...(ctx.support ? [{ value: "numbering" as const, label: "Numbering" }] : []),
    // Alerts: CarVolf's defaults apply; support mode can still change a garage's own choices.
    ...(ctx.support ? [{ value: "alerts" as const, label: "Alerts" }] : []),
    ...(canBackups ? [{ value: "backups" as const, label: "Backups" }] : []),
    ...(canSupportCode ? [{ value: "support" as const, label: "Support Access" }] : []),
  ];
  // ?tab= opens a tab directly; otherwise the first one.
  const tab = visible.find((t) => t.value === sp.tab)?.value ?? visible[0]!.value;

  const [data, roles, backups, services, partOptions] = await Promise.all([
    tab === "workflow" || tab === "tax" || tab === "numbering" || tab === "alerts" ? getSettingsData() : Promise.resolve(null),
    tab === "roles" ? listRoles() : Promise.resolve([]),
    tab === "backups" ? getBackupsData(ctx.garage.id) : Promise.resolve(null),
    tab === "services" ? listOwnServices() : Promise.resolve([]),
    tab === "services" && canEditServices ? servicePartOptions() : Promise.resolve([]),
  ]);

  const q = tab === "services" && typeof sp.q === "string" ? sp.q.trim().toLowerCase() : "";
  const shownServices = q ? services.filter((s) => [s.name, s.category, s.sacCode].some((x) => x?.toLowerCase().includes(q))) : services;
  const serviceCategories = [...new Set(services.flatMap((s) => (s.category ? [s.category] : [])))];

  // Detailing is priced by car size; other garages see the size prices only once a service has some.
  const bySize = (ctx.products?.includes("detailing") ?? false) || services.some((s) => s.sizePrices);

  const action =
    tab === "roles" ? <NewRoleButton roles={roles.map((r) => ({ id: r.id, name: r.name }))} /> : tab === "services" && canEditServices && services.length > 0 ? (
      <AddServiceButton categories={serviceCategories} parts={partOptions} bySize={bySize} />
    ) : tab === "tax" && canConfigure ? <AddTaxRateButton /> : undefined;

  return (
    <>
      <PageHeader title="Settings" description={servicesOn ? "Roles, services, GST rates and backups." : "Roles, GST rates and backups."} />
      <PageTabs section="settings" access={ctx.access} label="Settings" />
      <TabsRow actions={action} filters={services.length > 0 ? <TableToolbar inline placeholder="Service, category or SAC" /> : undefined}>
        <QueryTabs param="tab" label="Settings sections" value={tab} tabs={visible} className="mb-0" />
      </TabsRow>

      {tab === "workflow" && data && <WorkflowForm defaults={data.workflow} inPlan={data.workflowInPlan} canEdit={canConfigure} />}

      {tab === "roles" && (
        <Card className="gap-0 py-0">
          <RolesTable rows={roles} />
        </Card>
      )}

      {tab === "services" && (
        <Card className="gap-0 py-0">
          <ServicesTable rows={shownServices} all={services} parts={partOptions} canEdit={canEditServices} bySize={bySize} />
        </Card>
      )}

      {tab === "tax" && data && <TaxRatesTable rows={data.rates} canEdit={canConfigure} />}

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
