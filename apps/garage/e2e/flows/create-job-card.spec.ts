import { Client } from "pg";
import { DATABASE_URL } from "../support/config";
import { asRole, expect, test } from "../support/test";
import { pickOption, selectOption } from "../support/flows";

asRole("owner");

test("Create Job Card: someone else brings the vehicle, and an open job asks before a second", async ({ page }) => {
  test.setTimeout(240_000);
  const find = async (text: string, filter: { hasText?: string; hasNotText?: string }) => {
    await page.goto("/job-sheets/new");
    await page.getByRole("combobox", { name: "Find Vehicle" }).fill(text);
    const option = page.getByRole("option").filter(filter).first();
    await expect(option).toBeVisible();
    const registration = (await option.textContent())!.match(/RJ-14-EE-\d+/)![0];
    await option.getByRole("button").click();
    return registration;
  };
  // Its own vehicle: the shared search lists only the first 10, which the check-in tests use up.
  const registration = await find("E2E Customer 23", { hasNotText: "Open job" });

  // On a phone both answers stay in view.
  await page.setViewportSize({ width: 375, height: 812 });
  const track = page.getByRole("radiogroup", { name: "Who brought the vehicle" });
  const other = track.getByRole("radio", { name: "Someone else brought it" });
  const [outer, inner] = [await track.boundingBox(), await other.boundingBox()];
  expect(inner!.y + inner!.height).toBeLessThanOrEqual(outer!.y + outer!.height);
  await page.setViewportSize({ width: 1280, height: 800 });

  await other.click();
  await page.getByRole("textbox", { name: /^Name/ }).fill("Suresh Kumar");
  await page.getByLabel("Mobile Number").fill("9829012345");
  await selectOption(page, page.getByRole("combobox", { name: "Relationship With Owner" }), "Driver");
  await page.getByLabel("Odometer (km)").fill("45300");
  await page.getByRole("button", { name: "Create Job Card" }).click();
  await expect(page).toHaveURL(/\/job-sheets\/[0-9a-f-]+$/);
  await expect(page.getByText(/Brought by Suresh Kumar \(Driver\)/)).toBeVisible();

  // Labour needs no catalogue, so its sheet opens straight onto the form.
  await page.getByRole("button", { name: "Add Service", exact: true }).or(page.getByRole("button", { name: "Add Labour", exact: true })).last().click();
  await expect(page.getByRole("dialog", { name: "Add Labour" }).getByLabel("Amount (₹)")).toBeVisible();

  await find(registration, { hasText: "Open job" });
  await expect(page.getByText(/already has an open job/)).toBeVisible();
  await page.getByLabel("Odometer (km)").fill("45310");
  await page.getByRole("checkbox", { name: "Start a second job for this vehicle" }).click();
  await page.getByRole("button", { name: "Create Job Card" }).click();
  await expect(page).toHaveURL(/\/job-sheets\/[0-9a-f-]+$/);
});

test("Create Job Card: a vehicle registered here goes straight to its visit", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto("/job-sheets/new");
  await page.getByLabel("Registration Number").fill("RJ 14 NW 7311");
  await pickOption(page, page.getByRole("combobox", { name: "Brand / Make" }), "Honda", "Honda");
  await pickOption(page, page.getByRole("combobox", { name: /^Model/ }), "City", /^City/);
  await selectOption(page, page.getByRole("combobox", { name: "Fuel Type" }), "Petrol");
  await page.getByLabel("Odometer").fill("12000");
  await page.getByLabel("Customer Name").fill("Imran Qureshi");
  await page.getByRole("textbox", { name: /^Phone Number/ }).fill("9829077311");
  await pickOption(page, page.getByRole("combobox", { name: /^State/ }), "Rajasthan", "Rajasthan");
  await pickOption(page, page.getByRole("combobox", { name: /^City/ }), "Jaipur", "Jaipur");
  await page.getByLabel("PIN Code").fill("302001");
  await page.getByRole("button", { name: "Register Vehicle" }).click();
  await expect(page.getByText("Imran Qureshi").first()).toBeVisible();
  await expect(page.getByLabel("Odometer (km)")).toHaveValue("12000");
  await page.getByRole("button", { name: "Create Job Card" }).click();
  await expect(page).toHaveURL(/\/job-sheets\/[0-9a-f-]+$/);
});

test("Adjust Stock reads its parts when it opens", async ({ page }) => {
  test.setTimeout(240_000);
  const db = new Client({ connectionString: DATABASE_URL });
  const inventory = async (trackQuantity: boolean) => {
    await db.query(
      `insert into garage_setting (garage_id, key, value) select id, 'inventory', $1::jsonb from garage where code = 'CVG001'
       on conflict (garage_id, key) do update set value = excluded.value`,
      [JSON.stringify({ trackQuantity })],
    );
  };
  await db.connect();
  await inventory(true);
  try {
    await page.goto("/inventory/parts");
    await page.getByRole("button", { name: "Adjust Stock" }).click();
    const dialog = page.getByRole("dialog", { name: "Adjust Stock" });
    await dialog.getByRole("button", { name: "Part" }).click();
    await page.keyboard.type("WB-20");
    await page.getByRole("option", { name: /Wiper Blade 20/ }).first().click();
    await dialog.getByLabel("Quantity").fill("2");
    await dialog.getByRole("button", { name: /^Add 2/ }).click();
    await expect(dialog).toBeHidden();
  } finally {
    await inventory(false);
    await db.end();
  }
});
