import { test as base } from "@playwright/test";
import { asRole, expect, hasNoHorizontalScroll, test } from "./support/test";
import { approveEstimate, buildAndSendEstimate, checkInVehicle, openQc, passQc, sendToEstimate, workJobSheet } from "./support/flows";

/*
 * Runs in the tablet (768) and mobile (375) projects: the main counter and workshop screens fit
 * the viewport with no horizontal page scroll (tables may scroll inside their own container).
 */

async function expectFits(page: import("@playwright/test").Page) {
  await expect(page.locator("[aria-busy=true]")).toHaveCount(0);
  await expect.poll(() => hasNoHorizontalScroll(page), { message: `horizontal scroll on ${page.url()}` }).toBe(true);
}

base("login fits", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Sign In" })).toBeVisible();
  await expectFits(page);
});

test.describe("signed in", () => {
  asRole("owner");

  test("the phone nav stays open until a link is tapped", async ({ page }) => {
    // Below 768px only: the tablet project shows the sidebar instead of the sheet.
    test.skip((page.viewportSize()?.width ?? 0) >= 768, "phone layout only");
    await page.goto("/overview");
    await page.getByRole("button", { name: "Open navigation" }).click();
    const nav = page.getByRole("dialog", { name: "Navigation" });
    await expect(nav).toBeVisible();
    // A tap on something that isn't a link (the branch name, the switcher) keeps the sheet open,
    // so the branch switcher's list can open inside it.
    await nav.getByText("Main Branch", { exact: false }).first().click();
    await expect(nav).toBeVisible();
    await nav.getByRole("link", { name: "Estimates", exact: true }).click();
    await expect(nav).toBeHidden();
    await expect(page).toHaveURL(/\/estimates$/);
  });

  test("overview fits", async ({ page }) => {
    await page.goto("/overview");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expectFits(page);
  });

  test("check-in list and the New Check-In sheet fit", async ({ page }) => {
    await page.goto("/check-in");
    await expect(page.getByRole("heading", { level: 1, name: "Check-In" })).toBeVisible();
    await expectFits(page);
    await page.getByRole("button", { name: "New Check-In" }).click();
    await expect(page.getByRole("dialog", { name: "New Check-In" })).toBeVisible();
    await expectFits(page);
  });

  test("job sheet and delivery detail fit", async ({ page }) => {
    test.setTimeout(300_000);
    const { jobId, registration } = await checkInVehicle(page);
    await expectFits(page);
    await sendToEstimate(page, jobId);
    await buildAndSendEstimate(page);
    await approveEstimate(page);
    await expectFits(page); // job sheet detail
    await workJobSheet(page);
    await openQc(page, registration);
    await expectFits(page); // QC checklist
    await passQc(page);
    await page.goto(`/delivery/${jobId}`);
    await expect(page.getByRole("button", { name: "Issue Invoice" })).toBeVisible();
    await expectFits(page); // delivery detail
  });
});
