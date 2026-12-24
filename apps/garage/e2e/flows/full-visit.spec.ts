import { asRole, expect, test } from "../support/test";
import { approveEstimate, buildAndSendEstimate, checkInVehicle, issueGatePass, openQc, passQc, sendToEstimate, settleBill, tickHandover, workJobSheet } from "../support/flows";

asRole("owner");

test("full visit: check-in, estimate, job sheet, QC, bill, gate pass, delivered", async ({ page }) => {
  test.setTimeout(600_000);
  const { jobId, registration } = await test.step("check in a vehicle", () => checkInVehicle(page));
  await test.step("send to estimate", () => sendToEstimate(page, jobId));
  await test.step("estimate: catalogue service and inventory part, save and send", () => buildAndSendEstimate(page));
  const inList = async (view: string) => {
    await page.goto(`/estimates${view}`);
    await page.getByRole("textbox", { name: "Search" }).fill(registration);
    await expect(page).toHaveURL(/[?&]q=/);
    return page.getByRole("row", { name: new RegExp(registration) });
  };
  await test.step("the estimate waits under Open until the customer approves", async () => {
    const detail = page.url();
    await expect(await inList("")).toBeVisible();
    await page.goto(detail);
  });
  await test.step("approve the estimate", () => approveEstimate(page));
  await test.step("approved: off the Open list, on its job card", async () => {
    const jobCard = page.url();
    await expect(await inList("")).toHaveCount(0);
    await expect(page.getByText("No estimates match")).toBeVisible();
    await expect(await inList("?status=approved")).toBeVisible();
    await page.goto(jobCard);
  });
  await test.step("job sheet: start, finish the task, work complete", () => workJobSheet(page));
  await test.step("QC: pass all, pass QC", async () => {
    await openQc(page, registration);
    await passQc(page);
  });
  await test.step("delivery: issue invoice, record full UPI payment", async () => {
    await page.goto(`/delivery/${jobId}`);
    await settleBill(page);
  });
  await test.step("handover checklist", () => tickHandover(page));
  const gatePass = await test.step("issue the gate pass", () => issueGatePass(page));
  await test.step("the OTP is shown on screen, not sent", async () => {
    await expect(page.getByText("Give this to", { exact: false })).toBeVisible();
  });

  await test.step("verify the OTP at the gate and mark delivered", async () => {
    await page.getByLabel("OTP from Receiver").fill(gatePass.otp);
    await page.getByRole("button", { name: "Mark Delivered" }).click();
    await expect(page.getByText(/is delivered\.|Left the garage/).first()).toBeVisible();
  });

  await test.step("listed in Completed Services", async () => {
    await page.goto("/completed");
    await page.getByRole("textbox", { name: "Search" }).fill(registration);
    await expect(page.getByRole("row", { name: new RegExp(registration) })).toBeVisible();
  });
});

test("an inspection finished before the estimate is approved opens no job card", async ({ page }) => {
  test.setTimeout(300_000);
  const { jobId } = await checkInVehicle(page);
  await page.getByRole("button", { name: "Send to Inspection" }).click();
  await page.getByRole("button", { name: "Start Inspection" }).click();
  await expect(page).toHaveURL(/\/inspections\/[0-9a-f-]+$/);
  const inspection = page.url();
  await page.goto(`/estimates/new?job=${jobId}`);
  await expect(page.getByRole("button", { name: "Add Service" })).toBeEnabled();
  await buildAndSendEstimate(page);
  const estimate = page.url();

  await page.goto(inspection);
  await expect(page.getByText(/The job card opens when the customer approves it/)).toBeVisible();
  for (const ok of await page.getByRole("radio", { name: "OK", exact: true }).all()) await ok.click();
  await page.getByRole("button", { name: "Complete Inspection" }).click();
  const dialog = page.getByRole("dialog", { name: /^Complete INS-/ });
  await expect(dialog).toContainText("no job card opens yet");
  await dialog.getByRole("button", { name: "Complete Inspection" }).click();
  await expect(page).toHaveURL(estimate);
  await approveEstimate(page);
});
