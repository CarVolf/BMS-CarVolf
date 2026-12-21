import type { Locator, Page } from "@playwright/test";
import { test as base } from "@playwright/test";
import { asRole, expect, test } from "../support/test";
import { buildAndSendEstimate, checkInVehicle, sendToEstimate } from "../support/flows";

/* Keyboard pass on the full-visit path: tab order, focus kept inside dialogs, Escape closes. */

async function focusedIsInside(container: Locator) {
  return container.evaluate((el) => el.contains(document.activeElement));
}

/** Tab forward and back through a dialog; focus never leaves it. */
async function expectFocusTrapped(page: Page, dialog: Locator, presses = 25) {
  await expect.poll(() => focusedIsInside(dialog)).toBe(true);
  for (let i = 0; i < presses; i++) {
    await page.keyboard.press("Tab");
    // Base UI routes focus through an invisible guard at the edges, then back inside: poll.
    await expect.poll(() => focusedIsInside(dialog), { message: `focus left the dialog after ${i + 1} Tab presses` }).toBe(true);
  }
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press("Shift+Tab");
    await expect.poll(() => focusedIsInside(dialog), { message: `focus left the dialog after ${i + 1} Shift+Tab presses` }).toBe(true);
  }
}

/** The focused element shows a focus indicator (outline or ring shadow). */
async function expectVisibleFocus(page: Page) {
  const style = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const s = getComputedStyle(el);
    return { outline: s.outlineStyle !== "none" && s.outlineWidth !== "0px", shadow: s.boxShadow !== "none" };
  });
  expect(style.outline || style.shadow, "focused element has no visible focus indicator").toBe(true);
}

base("login: tab order is Email, Password, Show password, Sign In", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Password", { exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Show password" })).toBeFocused();
  await expectVisibleFocus(page);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Sign In" })).toBeFocused();
  await expectVisibleFocus(page);
});

test.describe("Garage Admin", () => {
  asRole("owner");

  test("skip link moves past the sidebar to the page", async ({ page }) => {
    await page.goto("/check-in");
    await expect(page.getByRole("heading", { level: 1, name: "Check-In" })).toBeVisible();
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to Content" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("main")).toBeFocused();
    // The next stops are in the page, not the sidebar.
    for (let i = 0; i < 3; i++) await page.keyboard.press("Tab");
    expect(await page.getByRole("main").evaluate((el) => el.contains(document.activeElement))).toBe(true);
  });

  test("New Check-In sheet: opens from the keyboard, keeps focus, Escape closes", async ({ page }) => {
    await page.goto("/check-in");
    const open = page.getByRole("button", { name: "New Check-In" });
    await open.focus();
    await expectVisibleFocus(page);
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: "New Check-In" });
    await expect(sheet).toBeVisible();
    await expectFocusTrapped(page, sheet);
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(open).toBeFocused();
  });

  test("estimate dialogs keep focus and close on Escape", async ({ page }) => {
    test.setTimeout(300_000);
    const { jobId } = await checkInVehicle(page);
    await sendToEstimate(page, jobId);
    await buildAndSendEstimate(page);

    const approve = page.getByRole("button", { name: "Approve", exact: true });
    await approve.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: /^Approve EST-/ });
    await expect(dialog).toBeVisible();
    await expectFocusTrapped(page, dialog, 6);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(approve).toBeFocused();

    // Reject dialog has a form: fields are reachable by Tab inside it.
    await page.getByRole("button", { name: "Reject" }).focus();
    await page.keyboard.press("Enter");
    const reject = page.getByRole("dialog", { name: /^Reject / });
    await expect(reject).toBeVisible();
    await expectFocusTrapped(page, reject, 10);
    await page.keyboard.press("Escape");
    await expect(reject).toBeHidden();
  });
});
