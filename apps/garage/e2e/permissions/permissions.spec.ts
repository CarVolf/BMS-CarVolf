import type { Page } from "@playwright/test";
import { asRole, expect, pageAs, test } from "../support/test";
import { addBrakeService, approveEstimate, checkInVehicle, issueCounterSale, sendToEstimate } from "../support/flows";

/*
 * Permission-denied checks: a role without the right gets the no-access page on a direct URL
 * and doesn't see the navigation entry or the action. The server re-checks every action; these
 * tests cover what a person sees.
 */

async function expectNoAccess(page: Page, path: string, module: string) {
  await page.goto(path);
  await expect(page).toHaveURL(/\/no-access\?module=/);
  await expect(page.getByRole("heading", { name: `You don't have access to ${module}` })).toBeVisible();
}

function nav(page: Page) {
  return page.getByRole("navigation", { name: "Main" });
}

test.describe("Technician", () => {
  asRole("technician");

  test("lands on Job Sheets and can't open Invoices", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/job-sheets/);
    await expect(nav(page).getByRole("link", { name: "Invoices" })).toHaveCount(0);
    await expectNoAccess(page, "/invoices", "Invoices");
  });

  test("can't open Check-In or Payments", async ({ page }) => {
    await expectNoAccess(page, "/check-in", "Check-In");
    await expectNoAccess(page, "/payments", "Payments");
  });
});

test.describe("Inventory Manager", () => {
  asRole("inventory");

  test("can't open Check-In, so New Check-In is never offered", async ({ page }) => {
    await page.goto("/inventory/parts");
    await expect(nav(page).getByRole("link", { name: "Check-In" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "New Check-In" })).toHaveCount(0);
    await expectNoAccess(page, "/check-in", "Check-In");
  });

  test("can't open Invoices or Staff", async ({ page }) => {
    await expectNoAccess(page, "/invoices", "Invoices");
    await expectNoAccess(page, "/staff", "Staff");
  });
});

test.describe("CCO", () => {
  asRole("cco");

  test("can't open Staff or QC", async ({ page }) => {
    await expectNoAccess(page, "/staff", "Staff");
    await expectNoAccess(page, "/qc", "Quality Control");
  });

  test("sees an issued invoice but not Void", async ({ page }) => {
    const owner = await pageAs(page, "owner");
    const url = await issueCounterSale(owner);
    await expect(owner.getByRole("button", { name: "Void" })).toBeVisible();
    await owner.context().close();

    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1, name: /^INV/ })).toBeVisible();
    await expect(page.getByRole("link", { name: "Print" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Void" })).toHaveCount(0);
  });

  test("job sheet is view-only: no Start Work", async ({ page }) => {
    const owner = await pageAs(page, "owner");
    const { jobId } = await checkInVehicle(owner);
    // Approve straight from the estimate so a job sheet exists.
    await sendToEstimate(owner, jobId);
    await addBrakeService(owner);
    await owner.getByRole("button", { name: "Save & Send" }).click();
    await approveEstimate(owner);
    const href = owner.url();
    await owner.context().close();

    await page.goto(href);
    await expect(page.getByRole("heading", { level: 1, name: /^JC-/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Start Work" })).toHaveCount(0);
  });

  test("can't open Staff or Settings", async ({ page }) => {
    await expectNoAccess(page, "/staff", "Staff");
    await expectNoAccess(page, "/settings", "Settings");
  });
});

test.describe("Garage users and the console", () => {
  asRole("owner");

  test("a Garage Admin opening /admin is sent to the garage app", async ({ page }) => {
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/overview/);
    await page.goto("/admin/garages");
    await expect(page).not.toHaveURL(/\/admin/);
  });
});

test.describe("CarVolf Admin limited to Garages", () => {
  asRole("areaAdmin");

  test("other console areas send them back to the console home", async ({ page }) => {
    await page.goto("/admin");
    const consoleNav = page.getByRole("navigation").first();
    await expect(consoleNav.getByRole("link", { name: "Garages" })).toBeVisible();
    await expect(consoleNav.getByRole("link", { name: "Plans" })).toHaveCount(0);
    for (const path of ["/admin/plans", "/admin/users", "/admin/master/vehicles"]) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/admin$/);
    }
    await page.goto("/admin/garages");
    await expect(page).toHaveURL(/\/admin\/garages$/);
  });

  test("the garage app isn't theirs", async ({ page }) => {
    await page.goto("/check-in");
    await expect(page).not.toHaveURL(/\/check-in/);
  });
});
