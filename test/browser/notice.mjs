// Browser test of the service notice on the teacher page (host.js NOTICE_KEY), in installed Chrome
// (playwright-core), against a LOCAL wrangler dev only:
//   npm run dev
//   node test/browser/notice.mjs        (or: node test/browser/notice.mjs http://127.0.0.1:8792/)
// Covers: the notice opens when the page loads (navigator.webdriver hidden, as for a real teacher), says
// December 18; once per day: closing it (Got it or Esc) keeps it shut for the rest of the day, and it comes
// back the next day; the student page never shows it; automated browsers (the other tests) never see it.

import { chromium } from 'playwright-core';

const BASE = process.argv[2] || 'http://127.0.0.1:8792/';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(BASE).hostname)) {
  console.log(`FAIL refused: runs only against a local dev server (not ${BASE})`);
  process.exit(1);
}

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS ${name}`);
  else {
    failures++;
    console.log(`FAIL ${name}${detail ? `: ${detail}` : ''}`);
  }
  return ok;
}
const realTeacher = () => Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
const open = (page) => page.locator('#noticeDlg').evaluate((d) => d.open);
const settle = (page) => page.waitForLoadState('networkidle').catch(() => {}).then(() => page.waitForTimeout(300));

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  await ctx.addInitScript(realTeacher);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  await page.goto(new URL('host/', BASE).href);
  await page.locator('#noticeDlg[open]').waitFor({ timeout: 8000 }).catch(() => {});
  check('the notice opens on the teacher page', await open(page));
  const text = await page.textContent('#noticeText');
  check('it names Friday, December 18 and is signed Dalton', /Friday, December 18/.test(text) && /Dalton/.test(text), text);

  const day = () => page.evaluate(() => localStorage.getItem('cq.notice.2026-12-18'));
  const localToday = await page.evaluate(() => new Date().toLocaleDateString('en-CA'));
  await page.click('#noticeOk');
  check('Got it closes it', !(await open(page)));
  check('today is remembered on this computer', (await day()) === localToday, await day());
  await page.reload();
  await settle(page);
  check('not again later the same day', !(await open(page)));

  await page.evaluate(() => localStorage.setItem('cq.notice.2026-12-18', '2026-12-09'));
  await page.reload();
  await page.locator('#noticeDlg[open]').waitFor({ timeout: 8000 }).catch(() => {});
  check('the next day it shows again', await open(page));
  await page.keyboard.press('Escape');
  check('Esc closes it too', !(await open(page)));
  check('Esc also counts as seen today', (await day()) === localToday, await day());
  await page.reload();
  await settle(page);
  check('after Esc not again the same day', !(await open(page)));

  const student = await ctx.newPage();
  await student.goto(BASE);
  await settle(student);
  check('the student page has no notice', (await student.locator('#noticeDlg').count()) === 0);

  const bot = await (await browser.newContext()).newPage();
  await bot.goto(new URL('host/', BASE).href);
  await settle(bot);
  check('automated browsers do not see it (other tests)', !(await open(bot)));

  check('no page errors', errors.length === 0, errors.join(' | '));
} finally {
  await browser.close();
}
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
