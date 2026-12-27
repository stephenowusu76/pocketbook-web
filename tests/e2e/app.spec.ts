// The app shell: tabs, Settings, the device-checks link, and starting offline.

import { expect, test } from "@playwright/test";
import { watchNetwork } from "./network";

test("the app shell works online and offline, with no outside requests", async ({ page, context }, testInfo) => {
  const outside = await watchNetwork(context, new URL(testInfo.project.use.baseURL!).origin);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  // Library, empty for now.
  await page.goto("./");
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your library is empty" })).toBeVisible();
  const tabs = page.getByRole("navigation", { name: "Sections" });
  await expect(tabs.getByRole("link", { name: "Library" })).toHaveAttribute("aria-current", "page");

  // Settings, from the tab bar.
  await tabs.getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL(/#\/settings$/);
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await expect(tabs.getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");
  await expect(page.locator("#version")).toHaveText(/^[0-9a-f]{12}$/);
  await expect(page.locator("#persisted")).toHaveText(/^(On|Off)$/);
  await expect(page.locator("#usage")).toContainText(/\d/);

  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(page.locator("#update-result")).toHaveText("PocketBook is up to date.");

  // The device checks page, and back.
  await page.getByRole("link", { name: "Device checks" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Device checks" })).toBeVisible();
  await page.getByRole("link", { name: "← PocketBook" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();

  // Offline: a cold start straight into Settings, everything from the cache.
  await context.setOffline(true);
  await page.goto("./#/settings");
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await expect(page.locator("#version")).toHaveText(/^[0-9a-f]{12}$/);
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(page.locator("#update-result")).toHaveText("Couldn't check: you're offline.");
  await page.goto("checks.html");
  await expect(page.getByRole("heading", { level: 1, name: "Device checks" })).toBeVisible();

  expect(errors, "page errors").toEqual([]);
  expect(outside, "requests that tried to leave the machine").toEqual([]);
});
