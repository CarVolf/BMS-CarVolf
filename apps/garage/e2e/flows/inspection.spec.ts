import { asRole, expect, test } from "../support/test";
import { checkInVehicle, pickCatalogItem, selectOption } from "../support/flows";

asRole("cco");

test("inspection: worn part becomes a job sheet task", async ({ page }) => {
  test.setTimeout(300_000);
  const { jobId } = await checkInVehicle(page);

  await test.step("send to inspection", async () => {
    await page.getByRole("button", { name: "Send to Inspection" }).click();
    const dialog = page.getByRole("dialog", { name: /to Inspection$/ });
    await dialog.getByRole("button", { name: "Start Inspection" }).click();
    await expect(page).toHaveURL(/\/inspections\/[0-9a-f-]+$/);
  });

  await test.step("mark every item, front brake pads worn with a replacement part", async () => {
    const groups = page.getByRole("radiogroup", { name: /^Result for / });
    await expect(groups.first()).toBeVisible();
    const n = await groups.count();
    for (let i = 0; i < n; i++) await groups.nth(i).getByRole("radio", { name: "OK" }).click();
    await selectOption(page, page.getByRole("combobox", { name: "Condition of Front Brake Pads" }), "Worn");
    await expect(page.getByRole("combobox", { name: "Action for Front Brake Pads" })).toHaveText(/Replace/);
    await pickCatalogItem(page, "Part for Front Brake Pads", "BP-SW", /Front Brake Pads/);
  });

  await test.step("complete: the job sheet opens with the task", async () => {
    await page.getByRole("button", { name: "Complete Inspection" }).click();
    const dialog = page.getByRole("dialog", { name: /^Complete INS-/ });
    await dialog.getByRole("button", { name: "Complete Inspection" }).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/\/job-sheets\/[0-9a-f-]+$/);
    await expect(page.getByRole("heading", { level: 1, name: /^JC-/ })).toBeVisible();
    await expect(page.getByText(/Replace · Front Brake Pads/).first()).toBeVisible();
    await expect(page.getByText(/BP-SW-1102|Front Brake Pads Set/).first()).toBeVisible();
  });
  expect(jobId).toBeTruthy();
});
