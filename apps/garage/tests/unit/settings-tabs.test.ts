import { describe, expect, it, vi } from "vitest";

vi.mock("@bms-carvolf/core/server/auth/session", () => ({ requirePlatform: vi.fn() }));
vi.mock("@/components/layout/page-tabs", () => ({ PageTabs: () => null }));

import { settingsTabsFor } from "@/features/platform/settings/settings-tabs";

describe("console Settings tabs", () => {
  const hrefs = (role: "admin" | "super_admin", areas: string[]) => settingsTabsFor({ role, areas } as never).map((t) => t.href);

  it("keeps Platform Branding open to Admins with that area, and nothing else", () => {
    expect(hrefs("admin", ["branding"])).toEqual(["/admin/settings/branding"]);
    expect(hrefs("admin", ["garages", "plans"])).toEqual([]);
  });

  it("opens every tab to a Super Admin, Console Settings first", () => {
    expect(hrefs("super_admin", ["branding"])).toEqual(["/admin/settings", "/admin/settings/branding", "/admin/settings/receiving-account"]);
  });
});
