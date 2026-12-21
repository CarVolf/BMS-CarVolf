import { asRole, expect, RUN, test } from "../support/test";
import { pickOption } from "../support/flows";

asRole("superadmin");

test("console: create a garage through the wizard and see the one-time owner link", async ({ page }) => {
  const name = `E2E Motors ${RUN}`;
  await page.goto("/admin/garages/new");

  await test.step("basic info", async () => {
    await page.getByLabel("Garage Name").fill(name);
    await page.getByLabel("Phone").fill("0141 2345678");
    await page.getByLabel("Email").fill(`workshop-${RUN.toLowerCase()}@example.test`);
    await page.getByRole("textbox", { name: "Address", exact: true }).fill("Plot 14, Tonk Road");
    await pickOption(page, page.getByRole("combobox", { name: "State" }), "Rajasthan", "Rajasthan");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByLabel("Owner Name")).toBeVisible();
  });

  await test.step("owner", async () => {
    await page.getByLabel("Owner Name").fill(`Owner ${RUN}`);
    await page.getByRole("textbox", { name: "Email", exact: true }).fill(`owner-${RUN.toLowerCase()}@example.test`);
    await page.getByRole("textbox", { name: "Mobile", exact: true }).fill("98290 55555");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("radiogroup", { name: "Plan" })).toBeVisible();
  });

  await test.step("plan, preferences, review", async () => {
    await page.getByRole("radiogroup", { name: "Plan" }).getByRole("radio", { name: /Professional/ }).click();
    await page.getByRole("button", { name: "Continue" }).click();
    // Wait for each step before the next click: Continue turns into Create Garage in place.
    await expect(page.getByRole("switch", { name: "Require approval" })).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText(name).first()).toBeVisible();
    await page.getByRole("button", { name: "Create Garage" }).click();
  });

  await expect(page.getByRole("heading", { name: new RegExp(`${name} created as`) })).toBeVisible();
  const link = page.getByRole("textbox", { name: `Set-password link for Owner ${RUN}` });
  await expect(link).toHaveValue(/\/set-password\?/);
  await expect(page.getByText("These links aren't shown again.", { exact: false })).toBeVisible();
});
