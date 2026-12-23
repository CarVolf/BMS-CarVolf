import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { AddInsurerButton, InsurersTable } from "@/features/platform/masters/insurer-ui";
import { MasterTabs } from "@/features/platform/masters/master-tabs";
import { Card } from "@bms-carvolf/ui/card";
import { listInsurers } from "@bms-carvolf/core/features/platform/masters/insurer-queries";
import { requirePlatform } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Insurers" };

/** Insurers and TPAs body shops pick on a claim, and bill. */
export default async function InsurersPage() {
  const ctx = await requirePlatform("insurers");
  const rows = await listInsurers();
  return (
    <>
      <PageHeader title="Insurers" description="Insurers and TPAs for Body Shop claims and bills." />
      <MasterTabs actions={<AddInsurerButton />} />
      <Card className="gap-0 py-0">
        <InsurersTable rows={rows} canDelete={ctx.platform.role === "super_admin"} />
      </Card>
    </>
  );
}
