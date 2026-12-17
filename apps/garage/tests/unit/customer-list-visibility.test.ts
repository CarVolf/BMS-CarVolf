import { describe, expect, it } from "vitest";
import { seesCustomerList } from "@bms-carvolf/core/features/customers/visibility";

const access = (customers: string[]) => ({ modules: ["vehicles", "customers"], permissions: { customers } }) as never;

// The customer list is for CarVolf Super Admins; garage roles reach customers through vehicles.
describe("seesCustomerList", () => {
  it("is true only for a Super Admin who can view customers", () => {
    expect(seesCustomerList({ platform: { role: "super_admin", areas: [] }, access: access(["view"]) })).toBe(true);
    expect(seesCustomerList({ platform: { role: "admin", areas: [] }, access: access(["view"]) })).toBe(false);
    expect(seesCustomerList({ platform: null, access: access(["view", "create", "edit"]) })).toBe(false);
    expect(seesCustomerList({ platform: { role: "super_admin", areas: [] }, access: access([]) })).toBe(false);
  });
});
