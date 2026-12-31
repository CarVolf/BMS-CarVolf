import { test as base } from "@playwright/test";
import { expectNoA11yViolations } from "../support/axe";
import { storageState } from "../support/accounts";
import { asRole, expect, test } from "../support/test";
import { approveEstimate, buildAndSendEstimate, checkInVehicle, confirmIssueInvoice, issueGatePass, openQc, passQc, pickCatalogItem, pickOption, sendToEstimate, settleBill, tickHandover, workJobSheet } from "../support/flows";

/*
 * axe (WCAG 2.1 A/AA) on the key pages for each main role. Detail pages are reached by running
 * the journey, so each scan sees real data. Allow-list: see e2e/support/axe.ts.
 */

base("login page", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Sign In" })).toBeVisible();
  await expectNoA11yViolations(page);
});

test.describe("Garage Admin", () => {
  asRole("owner");

  for (const [name, path] of [
    ["overview", "/overview"],
    ["overview inventory tab", "/overview?tab=inventory"],
    ["payments", "/payments"],
    ["inventory parts", "/inventory/parts"],
    ["customers", "/customers"],
    ["invoices", "/invoices"],
    ["job sheets list", "/job-sheets"],
    ["delivery list", "/delivery"],
    ["return without repair", "/rwr"],
    ["inventory overview", "/inventory"],
  ] as const) {
    test(name, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expectNoA11yViolations(page);
    });
  }

  test("service journey pages: check-in, estimate, job sheet, QC, delivery, invoice", async ({ page }) => {
    test.setTimeout(300_000);
    await page.goto("/check-in");
    await expect(page.getByRole("heading", { level: 1, name: "Check-In" })).toBeVisible();
    await expectNoA11yViolations(page);

    await page.getByRole("button", { name: "New Check-In" }).click();
    await expect(page.getByRole("dialog", { name: "New Check-In" })).toBeVisible();
    await expectNoA11yViolations(page);
    await page.keyboard.press("Escape");

    const { jobId, registration } = await checkInVehicle(page);
    await expectNoA11yViolations(page); // check-in with the job panel open

    await sendToEstimate(page, jobId);
    await expectNoA11yViolations(page); // estimate builder
    await buildAndSendEstimate(page);
    await expectNoA11yViolations(page); // estimate detail
    await approveEstimate(page);
    await expectNoA11yViolations(page); // job sheet
    await workJobSheet(page);
    await openQc(page, registration);
    await expectNoA11yViolations(page); // QC checklist
    await passQc(page);

    await page.goto(`/delivery/${jobId}`);
    await expect(page.getByRole("button", { name: "Issue Invoice" })).toBeVisible();
    await expectNoA11yViolations(page); // delivery detail
    await confirmIssueInvoice(page);
    const invoiceTab = page.waitForEvent("popup");
    await page.getByRole("link", { name: /^View Invoice INV-/ }).click();
    const invoice = await invoiceTab;
    await expect(invoice.getByRole("heading", { level: 1, name: /^INV/ })).toBeVisible();
    await expectNoA11yViolations(invoice); // invoice detail
    await invoice.goto(`${invoice.url()}/print`);
    await expect(invoice.getByRole("heading", { level: 1 })).toBeVisible();
    await expectNoA11yViolations(invoice, { print: "[data-print-document]" });
  });
});

/** Scan at desk width, then at phone width where wide tables overflow and become scroll regions. */
async function scanWideAndNarrow(page: import("@playwright/test").Page) {
  await expectNoA11yViolations(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await expectNoA11yViolations(page);
}

test.describe("Garage Admin detail pages with scroll regions", () => {
  asRole("owner");

  test("part detail", async ({ page }) => {
    await page.goto("/inventory/parts");
    await page.getByRole("link", { name: /Wiper Blade 20/ }).first().click();
    await expect(page).toHaveURL(/\/inventory\/parts\/[0-9a-f-]+$/);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await scanWideAndNarrow(page);
  });

  test("purchase order detail", async ({ page }) => {
    await page.goto("/inventory/purchase-orders/new");
    await pickOption(page, page.getByRole("combobox", { name: "Supplier" }), "Bosch", /Bosch India Distributors/);
    await pickCatalogItem(page, "Part, line 1", "WB-20", /Wiper Blade 20/);
    await page.getByRole("button", { name: "Save as Draft" }).click();
    await expect(page).toHaveURL(/\/inventory\/purchase-orders\/[0-9a-f-]+$/);
    await expect(page.getByRole("heading", { level: 1, name: /PO-/ })).toBeVisible();
    await scanWideAndNarrow(page);
  });

  test("completed service detail", async ({ page }) => {
    test.setTimeout(600_000);
    // Deliver a visit end to end so the completed page has real lines and payments.
    const { jobId, registration } = await checkInVehicle(page);
    await sendToEstimate(page, jobId);
    await buildAndSendEstimate(page);
    await approveEstimate(page);
    await workJobSheet(page);
    await openQc(page, registration);
    await passQc(page);
    await page.goto(`/delivery/${jobId}`);
    await settleBill(page);
    await tickHandover(page);
    const gatePass = await issueGatePass(page);
    await page.getByLabel("OTP from Receiver").fill(gatePass.otp);
    await page.getByRole("button", { name: "Mark Delivered" }).click();
    await expect(page.getByText(/is delivered\.|Left the garage/).first()).toBeVisible();

    await page.goto(`/completed/${jobId}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await scanWideAndNarrow(page);
  });
});

test.describe("CCO", () => {
  asRole("cco");

  test("overview", async ({ page }) => {
    await page.goto("/overview");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expectNoA11yViolations(page);
  });

  test("inspection checklist", async ({ page }) => {
    await checkInVehicle(page);
    await page.getByRole("button", { name: "Send to Inspection" }).click();
    const dialog = page.getByRole("dialog", { name: /to Inspection$/ });
    await expect(dialog).toBeVisible();
    await expectNoA11yViolations(page); // start-inspection dialog
    await dialog.getByRole("button", { name: "Start Inspection" }).click();
    await expect(page.getByRole("radiogroup", { name: /^Result for / }).first()).toBeVisible();
    await expectNoA11yViolations(page);
  });
});

test.describe("Technician", () => {
  asRole("technician");
  test("job sheets", async ({ page }) => {
    await page.goto("/job-sheets");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expectNoA11yViolations(page);
  });
});

test.describe("General Manager", () => {
  asRole("manager");
  test("QC queue", async ({ page }) => {
    await page.goto("/qc");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expectNoA11yViolations(page);
  });
});

test.describe("CCO billing", () => {
  asRole("cco");
  for (const [name, path] of [
    ["overview", "/overview"],
    ["payments", "/payments"],
    ["invoices", "/invoices"],
  ] as const) {
    test(name, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expectNoA11yViolations(page);
    });
  }
});

test.describe("Super Admin", () => {
  test.use({ storageState: storageState("superadmin") });
  for (const [name, path] of [
    ["console garages", "/admin/garages"],
    ["garage wizard", "/admin/garages/new"],
    ["pending approvals", "/admin/approvals"],
    ["feature access", "/admin/features"],
    ["plans", "/admin/plans"],
    ["subscriptions", "/admin/plans/subscriptions"],
    ["facility master", "/admin/master/facilities"],
  ] as const) {
    test(name, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expectNoA11yViolations(page);
    });
  }
});
