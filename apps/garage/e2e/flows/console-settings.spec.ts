import { asRole, expect, test } from "../support/test";

test.describe("console Settings and Master DB", () => {
  asRole("superadmin");

  test("Platform Branding opens from Settings, and the old address still works", async ({ page }) => {
    await page.goto("/admin/branding");
    await expect(page).toHaveURL(/\/admin\/settings\/branding$/);
    await expect(page.getByRole("heading", { level: 1, name: "Platform Branding" })).toBeVisible();
    const tabs = page.getByRole("navigation", { name: "Settings" });
    await expect(tabs.getByRole("link", { name: "Platform Branding" })).toHaveAttribute("aria-current", "page");
    await expect(tabs.getByRole("link", { name: "Console Settings" })).not.toHaveAttribute("aria-current", "page");
    await tabs.getByRole("link", { name: "Console Settings" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Console Settings" })).toBeVisible();
  });

  test("the Vehicle Master has no fuel, transmission or segment lists", async ({ page }) => {
    await page.goto("/admin/master/vehicles");
    await expect(page.getByRole("link", { name: "Variants" })).toBeVisible();
    for (const name of ["Fuel Types", "Transmissions", "Segments", "Platform Branding"]) await expect(page.getByRole("link", { name })).toHaveCount(0);
    expect((await page.request.get("/admin/master/export/fuel")).status()).toBe(404);
  });
});
