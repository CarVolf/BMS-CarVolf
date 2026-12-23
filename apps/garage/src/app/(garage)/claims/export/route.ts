import { CLAIM_SORT, listClaims } from "@bms-carvolf/core/features/claims/queries";
import { CLAIM_KINDS, CLAIM_STATUSES, isClaimKind, isClaimStatus } from "@bms-carvolf/core/features/claims/schemas";
import { paiseToCsv } from "@bms-carvolf/core/lib/csv";
import { exportCsv, exportedCount, exportListParams, isoDateIST, param } from "@bms-carvolf/core/server/export";

/** GET /claims/export: the list's claims with its search, filters and sort (?q=&status=&insurer=&type=&sort=). */
export function GET(request: Request) {
  return exportCsv({
    module: "claims",
    request,
    filename: (ctx) => `insurance-claims-${ctx.garage.code}`,
    build: async (ctx, sp) => {
      const status = param(sp, "status");
      const kind = param(sp, "type");
      const { rows, total } = await listClaims(
        exportListParams(sp, CLAIM_SORT),
        { status: isClaimStatus(status) ? status : undefined, kind: isClaimKind(kind) ? kind : undefined, insurer: param(sp, "insurer") },
        ctx,
      );
      return {
        header: ["Claim No.", "Job ID", "Branch", "Customer", "Vehicle", "Registration", "Insurer", "TPA", "Insurer's Claim No.", "Policy No.", "Type", "Status", "Accident Date", "Survey Date", "Excess", "Opened"],
        rows: rows.map((r) => [
          r.number,
          r.jobNumber,
          r.branchName,
          r.customerName,
          r.vehicle,
          r.registrationNo,
          r.insurerName,
          r.tpaName,
          r.insurerClaimNo,
          r.policyNo,
          CLAIM_KINDS[r.kind],
          CLAIM_STATUSES[r.status].label,
          r.accidentOn,
          r.surveyOn,
          paiseToCsv(r.excess),
          isoDateIST(r.openedAt),
        ]),
        audit: { entityType: "insurance_claim", summary: `Exported ${exportedCount(rows.length, total, "insurance claim")}` },
      };
    },
  });
}
