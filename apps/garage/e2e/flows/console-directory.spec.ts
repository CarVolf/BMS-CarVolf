import { asRole, expect, test } from "../support/test";

test.describe("console directory", () => {
  asRole("superadmin");

  test("asks for a reason, lists every garage's customers and vehicles, and closes", async ({ page }) => {
    await page.goto("/admin");
    await page.getByRole("link", { name: "Vehicles & Customers" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Vehicles & Customers" })).toBeVisible();

    await test.step("a reason opens it", async () => {
      await page.getByRole("button", { name: "Open Vehicles & Customers" }).click();
      await expect(page.getByText("Say why you need the directory")).toBeVisible();
      await page.getByLabel("Reason").fill("E2E check of the customer directory");
      await page.getByRole("button", { name: "Open Vehicles & Customers" }).click();
      await expect(page.getByRole("button", { name: "Close", exact: true })).toBeVisible();
    });

    await test.step("customers list masks the mobile", async () => {
      await page.getByRole("textbox", { name: "Search" }).fill("E2E Customer 1");
      // The search applies after a short pause; wait for it so the next click isn't overtaken.
      await expect(page).toHaveURL(/[?&]q=E2E/);
      const row = page.getByRole("row", { name: /E2E Customer 1\b/ }).first();
      await expect(row).toBeVisible();
      // "+919829010007" shows as "98•••••007": never the full number in a list.
      await expect(row.getByText(/^98•+\d{3}$/)).toBeVisible();
      await expect(page.getByText(/98290\s?1000/)).toHaveCount(0);
      // The customer's linked vehicle is named in the row.
      await expect(row.getByText(/^RJ-14-EE-/)).toBeVisible();
      await expect(row.getByText("Maruti Suzuki Swift")).toBeVisible();
    });

    await test.step("a profile shows the full contact details", async () => {
      await page.getByRole("link", { name: "E2E Customer 1", exact: true }).first().click();
      await expect(page.getByRole("heading", { level: 1, name: "E2E Customer 1" })).toBeVisible();
      await expect(page.getByText("98290 10007")).toBeVisible();
      await expect(page.getByText(/^RJ-14-EE-/).first()).toBeVisible();
    });

    await test.step("vehicles list", async () => {
      await page.goto("/admin/directory?tab=vehicles");
      await expect(page.getByRole("columnheader", { name: "Registration" })).toBeVisible();
      await expect(page.getByRole("cell", { name: /^RJ-14-EE-/ }).first()).toBeVisible();
    });

    await test.step("closing ends access", async () => {
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await expect(page.getByRole("button", { name: "Open Vehicles & Customers" })).toBeVisible();
      await page.goto("/admin/directory?tab=vehicles");
      await expect(page.getByRole("button", { name: "Open Vehicles & Customers" })).toBeVisible();
      await expect(page.getByRole("cell", { name: /^RJ-14-EE-/ })).toHaveCount(0);
    });
  });
});

test.describe("console directory, as an Admin", () => {
  asRole("areaAdmin");

  test("is Super Admin only", async ({ page }) => {
    await page.goto("/admin");
    await expect(page.getByRole("link", { name: "Vehicles & Customers" })).toHaveCount(0);
    await page.goto("/admin/directory");
    await expect(page).toHaveURL(/\/admin$/);
  });
});
