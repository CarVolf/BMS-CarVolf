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
    await expect(page.getByRole("group", { name: "Product Lines" })).toBeVisible();
  });

  await test.step("product lines", async () => {
    await expect(page.getByRole("checkbox", { name: /^Garage/ })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: /^Inventory Management/ })).toBeChecked();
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

test("console: adds an Inventory-only garage; at least one product line is required", async ({ page }) => {
  await page.goto("/admin/garages/new");
  await page.getByLabel("Garage Name").fill(`E2E Parts ${RUN}`);
  await page.getByLabel("Phone").fill("0141 2345678");
  await page.getByLabel("Email").fill(`parts-${RUN.toLowerCase()}@example.test`);
  await page.getByRole("textbox", { name: "Address", exact: true }).fill("Shop 8, MI Road");
  await pickOption(page, page.getByRole("combobox", { name: "State" }), "Rajasthan", "Rajasthan");
  await page.getByRole("button", { name: "Continue" }).click();

  const garage = page.getByRole("checkbox", { name: /^Garage/ });
  const inventory = page.getByRole("checkbox", { name: /^Inventory Management/ });
  await garage.click();
  await inventory.click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("Choose at least one product line.")).toBeVisible();
  await inventory.click();
  await page.getByRole("button", { name: "Continue" }).click();

  await page.getByLabel("Owner Name").fill(`Parts Owner ${RUN}`);
  await page.getByRole("textbox", { name: "Email", exact: true }).fill(`parts-owner-${RUN.toLowerCase()}@example.test`);
  await page.getByRole("textbox", { name: "Mobile", exact: true }).fill("98290 66666");
  await page.getByRole("button", { name: "Continue" }).click();

  const plans = page.getByRole("radiogroup", { name: "Plan" });
  await plans.getByRole("radio", { name: /^Free/ }).click();
  await expect(page.getByText(/Free doesn't include Inventory Management/)).toBeVisible();
  await plans.getByRole("radio", { name: /Professional/ }).click();
  await expect(page.getByText(/doesn't include/)).toHaveCount(0);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("switch", { name: "Require approval" })).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("Inventory Management", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Create Garage" }).click();
  await expect(page.getByRole("heading", { name: new RegExp(`E2E Parts ${RUN} created as`) })).toBeVisible();

  await page.getByRole("button", { name: "Go to Garage" }).click();
  await page.getByRole("link", { name: "Product Lines" }).click();
  await expect(page.getByRole("switch", { name: "Inventory Management" })).toBeChecked();
  await expect(page.getByRole("switch", { name: "Garage", exact: true })).not.toBeChecked();
});

test.describe("CarVolf Admin", () => {
  asRole("areaAdmin");
  test("console: only a Super Admin can change a new garage's product lines", async ({ page }) => {
    await page.goto("/admin/garages/new");
    await page.getByLabel("Garage Name").fill(`E2E Locked ${RUN}`);
    await page.getByLabel("Phone").fill("0141 2345678");
    await page.getByLabel("Email").fill(`locked-${RUN.toLowerCase()}@example.test`);
    await page.getByRole("textbox", { name: "Address", exact: true }).fill("Plot 14, Tonk Road");
    await pickOption(page, page.getByRole("combobox", { name: "State" }), "Rajasthan", "Rajasthan");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText("Only a Super Admin can change them.", { exact: false })).toBeVisible();
    for (const name of [/^Garage/, /^Inventory Management/]) {
      await expect(page.getByRole("checkbox", { name })).toBeChecked();
      await expect(page.getByRole("checkbox", { name })).toBeDisabled();
    }
  });
});
