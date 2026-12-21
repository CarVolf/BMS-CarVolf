import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SECURITY_EVENTS } from "@bms-carvolf/authorization/security-event";
import {
  DIRECTORY_MAX_PAGE_SIZE,
  maskPhone,
  openDirectorySchema,
  parseDirectoryFilters,
  parseDirectoryTab,
} from "@bms-carvolf/core/features/platform/directory/schemas";

const CORE = path.resolve(import.meta.dirname, "../../../../packages/core/src/features/platform/directory");

describe("console directory", () => {
  it("masks mobiles in the lists, keeping only the first two and last three digits", () => {
    expect(maskPhone("+919829010007")).toBe("98•••••007");
    expect(maskPhone("9829010007")).toBe("98•••••007");
    expect(maskPhone("01412345678")).toBe("14•••••678");
    expect(maskPhone("12345")).toBe("•••••");
    expect(maskPhone(null)).toBe("");
  });

  it("needs a real reason to open", () => {
    expect(openDirectorySchema.safeParse({ reason: "abc" }).success).toBe(false);
    expect(openDirectorySchema.safeParse({ reason: "Ticket 4821: missing customer" }).success).toBe(true);
    expect(openDirectorySchema.safeParse({ reason: "x".repeat(501) }).success).toBe(false);
  });

  it("reads the tab and garage filter from the URL, ignoring anything else", () => {
    expect(parseDirectoryTab({ tab: "vehicles" })).toBe("vehicles");
    expect(parseDirectoryTab({ tab: "anything" })).toBe("customers");
    expect(parseDirectoryFilters({ garage: "not-a-uuid" })).toEqual({ garageId: undefined });
    const id = "0193f3b2-1c2d-7e8f-9a0b-1c2d3e4f5a6b";
    expect(parseDirectoryFilters({ garage: id })).toEqual({ garageId: id });
  });

  it("never pages more than 50 rows", () => {
    expect(DIRECTORY_MAX_PAGE_SIZE).toBeLessThanOrEqual(50);
  });

  it("records its security events", () => {
    for (const e of ["directory_opened", "directory_closed", "directory_viewed"]) expect(SECURITY_EVENTS).toContain(e);
  });

  it("checks the directory grant in every exported query", () => {
    const src = readFileSync(path.join(CORE, "queries.ts"), "utf8");
    const exported = [...src.matchAll(/export async function (\w+)\([^)]*\)[^{]*\{([\s\S]*?)\n\}/g)];
    expect(exported.length).toBeGreaterThanOrEqual(4);
    for (const [, name, body] of exported) expect(body, `${name} must call assertDirectoryGrant`).toContain("await assertDirectoryGrant()");
  });

  it("logs every list and profile view", () => {
    const src = readFileSync(path.join(CORE, "queries.ts"), "utf8");
    for (const fn of ["listDirectoryCustomers", "listDirectoryVehicles"]) {
      const body = src.slice(src.indexOf(`export async function ${fn}`));
      expect(body.slice(0, body.indexOf("\n}\n")), fn).toContain("await logListView(");
    }
    const profile = src.slice(src.indexOf("export async function getDirectoryCustomer"));
    expect(profile).toContain('event: "directory_viewed"');
    expect(profile).toContain('action: "view"');
  });
});
