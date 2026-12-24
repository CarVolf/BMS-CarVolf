import { describe, expect, it } from "vitest";
import { orderPlatformItems } from "@/features/platform/platform-menu";

const order = (...keys: string[]) => orderPlatformItems(keys.map((key) => ({ key }))).map((i) => i.key);

describe("console menu: Platform group", () => {
  it("runs Payments, Emails, Admin Users, Settings", () => {
    expect(order("admins", "platform_payments", "owner_emails", "console_settings")).toEqual(["platform_payments", "owner_emails", "admins", "console_settings"]);
  });

  it("keeps Admin Users second last and Settings last when an entry is added after them", () => {
    expect(order("admins", "console_settings", "something_new")).toEqual(["something_new", "admins", "console_settings"]);
  });

  it("copes with an Admin who can't open them all", () => {
    expect(order("console_settings")).toEqual(["console_settings"]);
    expect(order("admins")).toEqual(["admins"]);
  });
});
