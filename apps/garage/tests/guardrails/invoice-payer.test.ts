import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { relPath, sourceFiles } from "./files";

/*
 * An invoice can be owed by the customer or by an insurer. A query that works out what is due without
 * asking who owes it would show an insurer's debt as the customer's, so the sum lives in one file
 * (features/invoices/dues.ts), next to `owedBy(payer)`.
 */
const HOME = "packages/core/src/features/invoices/dues.ts";
const BALANCE_IN_SQL = /\$\{\s*invoice\.total\s*\}[\s)]*-\s*(coalesce\()?\$\{\s*invoice\.amountPaid\s*\}/;
const USES_BALANCE = /\bbalanceS(ql|um)\b/;

describe("invoice dues always name the payer", () => {
  const files = sourceFiles().map((f) => ({ path: relPath(f), src: readFileSync(f, "utf8") }));

  it("works the balance out in one place", () => {
    expect(BALANCE_IN_SQL.test(files.find((f) => f.path === HOME)!.src)).toBe(true);
    expect(files.filter((f) => f.path !== HOME && BALANCE_IN_SQL.test(f.src)).map((f) => f.path)).toEqual([]);
  });

  it("never uses the balance without saying who owes it", () => {
    expect(files.filter((f) => f.path !== HOME && USES_BALANCE.test(f.src) && !/\bowedBy\("(customer|insurer)"\)/.test(f.src)).map((f) => f.path)).toEqual([]);
  });

  it("catches the ways it has been written", () => {
    for (const s of ["sum(${invoice.total} - ${invoice.amountPaid})", "(${invoice.total}) - ${ invoice.amountPaid }", "${invoice.total} - coalesce(${invoice.amountPaid}, 0)"]) expect(BALANCE_IN_SQL.test(s), s).toBe(true);
    expect(BALANCE_IN_SQL.test("inv.total - inv.amountPaid")).toBe(false); // one invoice's own balance, on its page
  });
});
