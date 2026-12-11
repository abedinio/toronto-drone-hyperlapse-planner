import { chromium } from 'playwright-core';
const OUT = process.argv[2];
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'] });
const errors = [];
// phone: pilot + building popup + 2D
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('http://localhost:4173/#', { waitUntil: 'load' });
  await page.waitForTimeout(5000);
  await page.touchscreen.tap(150, 440); await page.waitForTimeout(1200);
  await page.touchscreen.tap(250, 300); await page.waitForTimeout(1200);
  await page.click('#tools button[data-mode="pilot"]');
  await page.touchscreen.tap(80, 400); await page.waitForTimeout(5000);
  await page.screenshot({ path: `${OUT}/09-pilot.png` });
  await page.touchscreen.tap(300, 360); await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/10-popup.png` });
  console.log('popup:', await page.locator('.maplibregl-popup-content').textContent().catch(() => 'none'));
  await page.click('#toggle3d'); await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/11-2d.png` });
  console.log('pilotInfo:', await page.textContent('#pilotInfo'));
  await ctx.close();
}
// desktop
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('http://localhost:4173/#r=43.64425,-79.38455,60;43.65335,-79.38215,60;43.66105,-79.38515,60&p=43.6455,-79.3838', { waitUntil: 'load' });
  await page.waitForTimeout(8000);
  await page.click('#tabs button[data-tab="profile"]'); await page.waitForTimeout(1000);
  await page.mouse.move(1100, 200); await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/12-desktop.png` });
  await ctx.close();
}
console.log('errors:', JSON.stringify(errors));
await browser.close();
