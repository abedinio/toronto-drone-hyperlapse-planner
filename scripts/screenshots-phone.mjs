// Drive the app like a phone user: tap A and B downtown, then screenshot every tab.
import { chromium } from 'playwright-core';

const OUT = process.argv[2];
const URL = process.argv[3] ?? 'http://localhost:4173/';
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  geolocation: { latitude: 43.6435, longitude: -79.3791 }, permissions: ['geolocation'],
});
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));

await page.goto(URL + '#', { waitUntil: 'load' });
// centre on the Financial District
await page.waitForFunction(() => document.querySelector('.maplibregl-canvas'));
await page.waitForTimeout(6000);
await page.screenshot({ path: `${OUT}/01-start.png` });

// tap A (south, near Union Station) and B (north, near Queen St) on the map area
await page.touchscreen.tap(150, 440);
await page.waitForTimeout(1200);
await page.touchscreen.tap(250, 300);
await page.waitForTimeout(6000);
await page.screenshot({ path: `${OUT}/02-route.png` });

for (const [tab, name] of [['profile', '03-profile'], ['hyper', '04-hyperlapse'], ['rules', '05-rules']]) {
  await page.click(`#tabs button[data-tab="${tab}"]`);
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}/${name}.png` });
}
// expand rules sheet to full
await page.click('#grip');
await page.waitForTimeout(1200);
await page.screenshot({ path: `${OUT}/06-rules-full.png` });

// apply lowest safe altitude, check profile again
await page.click('#grip'); await page.waitForTimeout(300); await page.click('#grip'); await page.waitForTimeout(300);
await page.click('#tabs button[data-tab="route"]');
await page.click('#suggestBtn');
await page.waitForTimeout(4000);
await page.screenshot({ path: `${OUT}/07-suggested.png` });
await page.click('#tabs button[data-tab="profile"]');
await page.waitForTimeout(800);
await page.screenshot({ path: `${OUT}/08-profile-safe.png` });

console.log('hash:', await page.evaluate(() => location.hash));
console.log('summary:', await page.textContent('#summary'));
console.log('note:', await page.textContent('#profileNote'));
console.log('errors:', JSON.stringify(errors, null, 1));
await browser.close();
