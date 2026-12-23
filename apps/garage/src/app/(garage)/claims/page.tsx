import type { Metadata } from "next";
import Link from "next/link";
import { Plus } from "lucide-react";
import { ExportCsvButton } from "@/components/data-table/export-button";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { UrlSelectFilter } from "@/components/data-table/url-select-filter";
import { PageHeader } from "@/components/layout/page-header";
import { PageTabs } from "@/components/layout/page-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { ClaimsTable } from "@/features/claims/claims-table";
import { Button } from "@bms-carvolf/ui/button";
import { Card } from "@bms-carvolf/ui/card";
import { can } from "@bms-carvolf/authorization/access";
import { CLAIM_SORT, claimInsurerOptions, listClaims } from "@bms-carvolf/core/features/claims/queries";
import { CLAIM_KINDS, CLAIM_STATUSES, isClaimKind, isClaimStatus } from "@bms-carvolf/core/features/claims/schemas";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Insurance Claims" };

const STATUS_OPTIONS = Object.entries(CLAIM_STATUSES).map(([value, s]) => ({ value, label: s.label }));
const KIND_OPTIONS = Object.entries(CLAIM_KINDS).map(([value, label]) => ({ value, label }));

export default async function ClaimsPage({ searchParams }: PageProps<"/claims">) {
  const ctx = await requireModule("claims");
  const sp = await searchParams;
  const params = parseListParams(sp, CLAIM_SORT);
  const one = (key: string) => (typeof sp[key] === "string" ? sp[key] : undefined);
  const [statusParam, kindParam, insurer] = [one("status"), one("type"), one("insurer")];
  const status = isClaimStatus(statusParam) ? statusParam : undefined;
  const kind = isClaimKind(kindParam) ? kindParam : undefined;
  const [{ rows, total }, insurers] = await Promise.all([listClaims(params, { status, kind, insurer }), claimInsurerOptions()]);
  const canCreate = can(ctx.access, "claims", "create");
  return (
    <>
      <PageHeader title="Insurance Claims" description="Body Shop jobs an insurer pays for, and how far each claim has got." />
      <PageTabs
        section="claims"
        access={ctx.access}
        label="Insurance claims"
        actions={
          <>
            <ExportCsvButton href="/claims/export" params={sp} access={ctx.access} module="claims" />
            {canCreate && (
              <Button asChild>
                <Link href="/claims/new">
                  <Plus />
                  New Claim
                </Link>
              </Button>
            )}
          </>
        }
      />
      <TabsRow
        filters={
          <TableToolbar inline placeholder="Claim, policy, registration or customer">
            <UrlSelectFilter param="status" label="Status" options={STATUS_OPTIONS} />
            <UrlSelectFilter param="insurer" label="Insurer" options={insurers} />
            <UrlSelectFilter param="type" label="Type" options={KIND_OPTIONS} />
          </TableToolbar>
        }
      />
      <Card className="gap-0 py-0">
        <ClaimsTable rows={rows} filtered={Boolean(params.q || status || kind || insurer)} canCreate={canCreate} />
        <Pagination total={total} page={params.page} size={params.size} />
      </Card>
    </>
  );
}
