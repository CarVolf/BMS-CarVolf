import { asRole, expect, test } from "../support/test";
import { approveEstimate, buildAndSendEstimate, checkInVehicle, sendToEstimate } from "../support/flows";

asRole("owner");

test("Add Part on a job card: nothing listed until typing, and a part under warranty is free", async ({ page }) => {
  test.setTimeout(300_000);
  const { jobId } = await checkInVehicle(page);
  await sendToEstimate(page, jobId);
  await buildAndSendEstimate(page);
  await approveEstimate(page);

  await page.getByRole("button", { name: "Add Part", exact: true }).click();
  const picker = page.getByRole("dialog").filter({ has: page.getByRole("listbox", { name: "Suggestions" }) }).last();
  const search = picker.getByRole("combobox");
  await expect(search).toBeFocused();
  await expect(picker.getByText("Type to search.")).toBeVisible();
  await expect(picker.getByRole("option")).toHaveCount(0);

  // Only parts with every typed word: "oil filter" never lists engine oil.
  await search.fill("oil filter");
  await expect(picker.getByRole("option", { name: /Oil Filter K11/ })).toBeVisible();
  await expect(picker.getByRole("option", { name: /Engine Oil/ })).toHaveCount(0);

  await search.fill("WB-20");
  await expect(picker.getByRole("option", { name: /Wiper Blade 20/ })).toBeVisible();
  await search.fill("");
  await expect(picker.getByRole("option")).toHaveCount(0);
  await search.fill("WB-20");
  await picker.getByRole("option", { name: /Wiper Blade 20/ }).first().click();

  const sheet = page.getByRole("dialog", { name: "Add Part" });
  const price = sheet.getByLabel("Unit Price (₹)");
  await expect(price).not.toHaveValue("0");
  const listPrice = await price.inputValue();
  const warranty = sheet.getByRole("checkbox", { name: "Covered in Warranty" });
  await warranty.click();
  await expect(price).toHaveValue("0");
  await expect(price).toBeDisabled();
  // Unticking brings the price back.
  await warranty.click();
  await expect(price).toHaveValue(listPrice);
  await warranty.click();
  await sheet.getByRole("button", { name: "Add Part" }).click();
  await expect(sheet).toBeHidden();

  const row = page.getByRole("row", { name: /^Wiper Blade 20/ });
  await expect(row.getByText("Warranty", { exact: true })).toBeVisible();
  await expect(row.getByText("₹0.00").first()).toBeVisible();
});
