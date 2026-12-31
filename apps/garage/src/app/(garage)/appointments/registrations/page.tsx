import type { Metadata } from "next";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { ListDetailWorkspace } from "@/components/layout/list-detail-workspace";
import { PageHeader } from "@/components/layout/page-header";
import { PageTabs } from "@/components/layout/page-tabs";
import { QueryTabs } from "@/components/layout/query-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { RegistrationPanel } from "@/features/appointments/registration-panel";
import { RegistrationsTable } from "@/features/appointments/tables";
import { can } from "@bms-carvolf/authorization/access";
import { getRegistration, listRegistrations, newRegistrationCount } from "@bms-carvolf/core/features/appointments/queries";
import { APPOINTMENT_PAGES, REGISTRATION_TABS } from "@bms-carvolf/core/features/appointments/schemas";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { Card } from "@bms-carvolf/ui/card";

export const metadata: Metadata = { title: "Registrations" };

const str = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

/** Car owners who chose this garage in the CarVolf app. They belong to the garage, not to one branch. */
export default async function RegistrationsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireModule("appointments");
  const sp = await searchParams;
  const params = parseListParams(sp);
  const tab = REGISTRATION_TABS.find((t) => t.key === str(sp.tab))?.key ?? "new";
  const g = ctx.garage.id;
  const [{ rows, total }, waiting, selected] = await Promise.all([listRegistrations(g, tab, params), newRegistrationCount(g), getRegistration(g, str(sp.registration))]);
  return (
    <>
      <PageHeader title="Registrations" description="Car owners who chose your garage in the CarVolf app." />
      <PageTabs label="Appointments" tabs={APPOINTMENT_PAGES} />
      <TabsRow filters={<TableToolbar inline placeholder="Customer or mobile" />}>
        <QueryTabs param="tab" label="Registration status" value={tab} tabs={REGISTRATION_TABS.map((t) => ({ value: t.key, label: t.label, count: t.key === "new" ? waiting : undefined }))} className="mb-0" />
      </TabsRow>
      <ListDetailWorkspace
        param="registration"
        label="Selected registration"
        panelTitle={selected?.name ?? null}
        panel={
          selected ? (
            <RegistrationPanel
              data={selected}
              can={{
                edit: can(ctx.access, "appointments", "edit"),
                createCustomer: can(ctx.access, "customers", "create"),
                findCustomer: can(ctx.access, "vehicles", "view"),
                customers: can(ctx.access, "customers", "view"),
              }}
            />
          ) : null
        }
      >
        <Card className="gap-0 py-0">
          <RegistrationsTable rows={rows} tab={tab} selectedId={selected?.id ?? null} filtered={Boolean(params.q)} />
          <Pagination total={total} page={params.page} size={params.size} />
        </Card>
      </ListDetailWorkspace>
    </>
  );
}
