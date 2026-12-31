import { asRole, expect, test } from "../support/test";
import { approveEstimate, buildAndSendEstimate } from "../support/flows";

asRole("owner");

test("Create Estimate starts from the vehicle, and an open job leads back to its estimate", async ({ page }) => {
  test.setTimeout(300_000);
  const findVehicle = async (free: boolean, search: string) => {
    await page.goto("/estimates/new");
    await page.getByRole("combobox", { name: "Find Vehicle" }).fill(search);
    const option = page.getByRole("option").filter(free ? { hasNotText: "Open job" } : { hasText: "Open job" }).first();
    await expect(option).toBeVisible();
    const found = (await option.textContent())!.match(/RJ-14-EE-\d+/)![0];
    await option.getByRole("button").click();
    return found;
  };

  // Its own vehicle: the shared search lists only the first 10, which the check-in tests use up.
  const registration = await findVehicle(true, "E2E Customer 24");
  await page.getByLabel("Odometer (km)").fill("45210");
  await expect(page.getByRole("button", { name: "Add Service" })).toBeEnabled();
  await buildAndSendEstimate(page);
  await expect(page).toHaveURL(/\/estimates\/[0-9a-f-]+$/);
  const estimate = page.url();

  // The same vehicle again: its open job is offered before a second one.
  await findVehicle(false, registration);
  await page.getByRole("button", { name: /^Open Estimate for / }).click();
  await expect(page).toHaveURL(estimate);
  await approveEstimate(page);
});
