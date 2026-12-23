import { describe, expect, it } from "vitest";
import { MODULE_KEYS, RIGHTS } from "@bms-carvolf/config/modules";
import { roleTemplate, type Permissions } from "@bms-carvolf/config/role-templates";
import { hashInviteToken, inviteIdentifier, newInviteToken, setPasswordUrl } from "@bms-carvolf/core/features/staff/invite-token";
import {
  ADMIN_ONLY,
  adminChangeRefusal,
  roleEditRefusal,
  atStaffLimit,
  breaksLastAdmin,
  canManageRole,
  isWorkingAdmin,
  maxEmployeeNumber,
  normalizePermissions,
  removedRights,
  roleKeyFrom,
  type AdminCandidate,
  copiedRights,
} from "@bms-carvolf/core/features/staff/rules";
import { staffSchema } from "@bms-carvolf/core/features/staff/schemas";

const admin = (id: string, over: Partial<AdminCandidate> = {}): AdminCandidate => ({ id, roleKey: "garage_admin", status: "active", hasLogin: true, ...over });

describe("last Garage Admin rule", () => {
  it("counts only active admins who can sign in", () => {
    expect(isWorkingAdmin(admin("a"))).toBe(true);
    expect(isWorkingAdmin(admin("a", { hasLogin: false }))).toBe(false);
    expect(isWorkingAdmin(admin("a", { status: "disabled" }))).toBe(false);
    expect(isWorkingAdmin(admin("a", { roleKey: "manager" }))).toBe(false);
  });

  it("blocks deactivating or demoting the only admin", () => {
    const team = [admin("a"), admin("b", { roleKey: "manager" })];
    expect(breaksLastAdmin(team, "a", { status: "disabled" })).toBe(true);
    expect(breaksLastAdmin(team, "a", { roleKey: "manager" })).toBe(true);
  });

  it("allows it when another working admin remains", () => {
    const team = [admin("a"), admin("b")];
    expect(breaksLastAdmin(team, "a", { status: "disabled" })).toBe(false);
  });

  it("does not count an admin without a login as the one that remains", () => {
    const team = [admin("a"), admin("b", { hasLogin: false })];
    expect(breaksLastAdmin(team, "a", { roleKey: "technician" })).toBe(true);
  });

  it("ignores changes to people who aren't working admins", () => {
    const team = [admin("a"), admin("b", { roleKey: "technician" })];
    expect(breaksLastAdmin(team, "b", { status: "disabled" })).toBe(false);
    expect(breaksLastAdmin(team, "missing", { status: "disabled" })).toBe(false);
  });
});

describe("permissions", () => {
  it("adds view when any other right is granted and drops unknown keys", () => {
    expect(normalizePermissions({ customers: ["edit"], bogus: ["view"], invoices: ["fly"] })).toEqual({ customers: ["view", "edit"] });
  });

  it("finds removed rights", () => {
    const full = Object.fromEntries(MODULE_KEYS.map((k) => [k, [...RIGHTS]]));
    const next = { ...full, staff: ["view"] as const };
    const removed = removedRights(full, next as never);
    expect(removed.map((r) => r.right).sort()).toEqual(["create", "delete", "edit", "export", "settings"]);
    expect(removed.every((r) => r.module === "staff")).toBe(true);
  });

  it("lets Garage Admins assign any role, everyone else (staff settings or not) only roles within their rights", () => {
    const manager = roleTemplate("manager")!.permissions;
    const adminPerms = roleTemplate("garage_admin")!.permissions;
    const technician = roleTemplate("technician")!.permissions;
    expect(canManageRole({ permissions: manager, isGarageAdmin: false }, adminPerms)).toBe(false);
    expect(canManageRole({ permissions: manager, isGarageAdmin: false }, technician)).toBe(true);
    expect(canManageRole({ permissions: manager, isGarageAdmin: true }, adminPerms)).toBe(true);
  });
});

describe("helpers", () => {
  it("reads the highest employee number", () => {
    expect(maxEmployeeNumber(["EMP-0001", "EMP-0009", "X-12", "EMP-0003"])).toBe(9);
    expect(maxEmployeeNumber([])).toBe(0);
  });

  it("makes unique role keys that never collide with system roles", () => {
    expect(roleKeyFrom("Senior Technician (Night)", [])).toBe("senior_technician_night");
    expect(roleKeyFrom("Garage Admin", [])).toBe("garage_admin_2");
    expect(roleKeyFrom("Washer", ["washer", "washer_2"])).toBe("washer_3");
    expect(roleKeyFrom("!!!", [])).toBe("role");
  });

  it("applies the plan staff limit", () => {
    expect(atStaffLimit(15, 15)).toBe(true);
    expect(atStaffLimit(14, 15)).toBe(false);
    expect(atStaffLimit(500, null)).toBe(false);
  });
});

describe("invite tokens", () => {
  it("hashes to 64 hex characters and never stores the token itself", () => {
    const token = newInviteToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const hash = hashInviteToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(token);
    expect(newInviteToken()).not.toBe(token);
  });

  it("builds the identifier and link", () => {
    expect(inviteIdentifier("u1")).toBe("staff-invite:u1");
    expect(setPasswordUrl("https://garage.example.in", "abc", "u1")).toBe("https://garage.example.in/set-password?token=abc&uid=u1");
  });
});

describe("staffSchema", () => {
  const base = {
    name: "Suresh Yadav",
    phone: "98290 12345",
    roleId: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
    branchIds: ["9b2f6c1e-3d4a-4f5b-8c7d-1e2f3a4b5c6d"],
    homeBranchId: "9b2f6c1e-3d4a-4f5b-8c7d-1e2f3a4b5c6d",
    employmentType: "full_time",
    isDriver: false,
    status: "active",
  } as const;

  it("converts salary rupees to paise and splits skills", () => {
    const v = staffSchema.parse({ ...base, salary: "25,000.50", skills: "AC repair, alignment ," });
    expect(v.salary).toBe(2500050);
    expect(v.skills).toEqual(["AC repair", "alignment"]);
    expect(v.phone).toBe("+919829012345");
  });

  it("needs an email to give login access", () => {
    const r = staffSchema.safeParse({ ...base, giveLogin: true });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(["email"]);
  });

  it("needs the home branch to be a selected branch", () => {
    const r = staffSchema.safeParse({ ...base, homeBranchId: "7c9e6679-7425-40de-944b-e07fc1f90ae7" });
    expect(r.success).toBe(false);
  });

  it("rejects a malformed salary", () => {
    expect(staffSchema.safeParse({ ...base, salary: "25k" }).success).toBe(false);
  });
});

describe("Garage Admin role protection", () => {
  it("lets a Garage Admin change anyone and give the role", () => {
    expect(adminChangeRefusal("garage_admin", "garage_admin", "technician")).toBeNull();
    expect(adminChangeRefusal("garage_admin", "technician", "garage_admin")).toBeNull();
  });

  it("refuses everyone else for an admin target or the admin role", () => {
    expect(adminChangeRefusal("manager", "garage_admin")).toBe(ADMIN_ONLY);
    expect(adminChangeRefusal("people_lead", "technician", "garage_admin")).toBe(ADMIN_ONLY);
    expect(adminChangeRefusal(null, null, "garage_admin")).toBe(ADMIN_ONLY);
    expect(adminChangeRefusal("manager", "technician", "receptionist")).toBeNull();
  });

  it("stops non-admins editing their own role, the admin role, or granting rights they lack", () => {
    const actor = { roleKey: "people_lead", permissions: { staff: ["view", "edit", "settings"], invoices: ["view"] } as Permissions };
    expect(roleEditRefusal(actor, "people_lead", { staff: ["view"] })).toMatch(/your own role/);
    expect(roleEditRefusal(actor, "garage_admin", { staff: ["view"] })).toBe(ADMIN_ONLY);
    expect(roleEditRefusal(actor, "technician", { invoices: ["view", "edit"] })).toMatch(/rights you don't have/);
    expect(roleEditRefusal(actor, "technician", { invoices: ["view"] })).toBeNull();
    expect(roleEditRefusal({ roleKey: "garage_admin", permissions: {} }, "garage_admin", { invoices: ["view", "delete"] })).toBeNull();
  });
});

describe("copying a role", () => {
  it("leaves out rights on modules that aren't open yet, so a full role can still copy Garage Admin", () => {
    const admin = roleTemplate("garage_admin")!.permissions;
    const { claims, ...before } = admin; // what every role could hold before Insurance Claims
    expect(claims).toBeDefined();
    const actor = { roleKey: "custom", permissions: before };
    expect(roleEditRefusal(actor, "", admin)).not.toBeNull();
    expect(roleEditRefusal(actor, "", copiedRights(admin))).toBeNull();
    expect(copiedRights(admin)).toEqual(before);
  });
});
