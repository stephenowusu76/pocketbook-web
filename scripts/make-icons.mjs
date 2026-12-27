// Renders design/app-icon.svg (the same artwork as the native app) into public/icons with
// Playwright's Chromium, so it works on any OS.
//
//   npm run icons
//
// The artwork is full bleed, which is what iOS (apple-touch-icon) and maskable Android icons want:
// the system rounds or masks the corners. The book and pocket sit inside the maskable safe zone.

import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const svg = readFileSync(join(root, "design/app-icon.svg"), "utf8");
const out = join(root, "public/icons");
mkdirSync(out, { recursive: true });
copyFileSync(join(root, "design/app-icon.svg"), join(out, "icon.svg"));

const sizes = { "apple-touch-icon.png": 180, "icon-192.png": 192, "icon-512.png": 512 };

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [name, size] of Object.entries(sizes)) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<style>html,body{margin:0;padding:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
  );
  await page.screenshot({ path: join(out, name), omitBackground: false });
  console.log(`public/icons/${name} (${size}px)`);
}
await browser.close();
