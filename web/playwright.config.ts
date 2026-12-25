import { defineConfig } from "@playwright/test";

// Runs against a local production build (next build && next start) unless BASE_URL is set
// (e.g. BASE_URL=https://<preview>.vercel.app npm run test:e2e). Uses the system Chrome; no browser download.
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
  use: {
    baseURL: BASE_URL,
    launchOptions: {
      executablePath: CHROME,
      args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    },
  },
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: `npm run build && npx next start -p ${PORT}`,
        url: BASE_URL,
        timeout: 240_000,
        reuseExistingServer: !process.env.CI,
      },
});
