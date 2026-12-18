import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const browserName = process.env.PLAYWRIGHT_BROWSER === "firefox" ? "firefox"
  : process.env.PLAYWRIGHT_BROWSER === "webkit" ? "webkit" : "chromium";

export default defineConfig({
  testDir: "./test/browser",
  timeout: 90000,
  workers: 1,
  use: {
    browserName,
    baseURL: "http://localhost:3000",
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    launchOptions: browserName === "firefox" ? { firefoxUserPrefs: {
      "media.navigator.streams.fake": true, "media.navigator.permission.disabled": true,
      "media.peerconnection.ice.loopback": true,
      "media.peerconnection.ice.obfuscate_host_addresses": false,
    } } : browserName === "chromium" ? { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } : {},
    trace: process.env.PLAYWRIGHT_TRACE ? "retain-on-failure" : "off",
    screenshot: "only-on-failure",
  },
  webServer: [
    { command: "npm run dev -- --hostname 127.0.0.1", url: "http://localhost:3000", reuseExistingServer: !process.env.CI, timeout: 60000 },
    { command: "node test/email-sink.mjs", url: "http://127.0.0.1:43994/health", reuseExistingServer: !process.env.CI },
  ],
});
