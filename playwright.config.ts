import { defineConfig, devices } from "@playwright/test";

const PORT = 4173;
/** Set to test a deployed copy instead of a local build, e.g. PB_URL=https://user.github.io/repo/ */
const remote = process.env.PB_URL;

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: remote ?? `http://localhost:${PORT}/`,
    trace: "retain-on-failure",
  },
  // The production build, served as it would be hosted: the service worker and CSP only exist there.
  webServer: remote
    ? undefined
    : {
        command: `npm run build && npx vite preview --port ${PORT} --strictPort`,
        url: `http://localhost:${PORT}/`,
        reuseExistingServer: false,
        timeout: 180_000,
      },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
    { name: "iphone", use: { ...devices["iPhone 15"] } },
  ],
});
