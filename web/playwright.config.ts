import { defineConfig } from "@playwright/test";

// Runs against a local production build (next build && next start) unless BASE_URL is set
// (e.g. BASE_URL=https://<preview>.vercel.app npm run test:e2e). Uses the system Chrome for every spec; the "webkit"
// project (Playwright's WebKit, `npx playwright install webkit`) runs only e2e/fund-deadline-ios.spec.ts and
// e2e/payout-demo.spec.ts.
const PORT = Number(process.env.PORT ?? 3417);
const BASE_URL = process.env.BASE_URL ?? `http://localhost:${PORT}`;
export const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";

export default defineConfig({
  testDir: "./e2e",
  testMatch: /.*\.spec\.ts$/,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 2,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: BASE_URL },
  projects: [
    {
      // The whole suite, on the system Chrome (as before).
      name: "chrome",
      use: {
        launchOptions: {
          executablePath: CHROME,
          args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
        },
      },
    },
    {
      // Playwright's WebKit (npx playwright install webkit): the iPhone layout check of the Fund deadline input and the
      // home page "Open a real payout" section.
      name: "webkit",
      testMatch: /(fund-deadline-ios|payout-demo)\.spec\.ts$/,
      use: { browserName: "webkit" },
    },
  ],
  webServer: process.env.BASE_URL
    ? undefined
    : {
        // NEXT_PUBLIC_EXITFAIR_E2E=1 compiles in the offline test hooks of lib/e2e.ts (used only when a test injects
        // window.__EXITFAIR_E2E__; every other test runs the normal code paths). Normal builds never contain them.
        command: `npm run build && npx next start -p ${PORT}`,
        env: { NEXT_PUBLIC_EXITFAIR_E2E: "1" },
        url: BASE_URL,
        timeout: 240_000,
        reuseExistingServer: !process.env.CI,
      },
});
