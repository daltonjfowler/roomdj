// Browser test of the sign-in once own Spotify apps are turned off (shared/accounts.js OWN_APPS_END),
// in installed Chrome (playwright-core), against a LOCAL wrangler dev with the end moved into the past:
//   npm run build
//   npx wrangler dev --ip 127.0.0.1 --port 8799 --local-upstream 127.0.0.1:8799 --var OWN_APPS_END:2020-01-01T00:00:00Z
//   npm run test:ownclosed     (or: node test/browser/ownclosed.mjs http://127.0.0.1:8799/)
// Covers: /api/config says so; the sign-in shows the note, no own-app steps, no Client ID box, no
// "different app"; the big button signs in with the SHARED app, even on a computer that used an own
// app last time; the server refuses an own-app sign-in before asking Spotify.

import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const BASE = process.argv[2] || 'http://127.0.0.1:8799/';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const OWN = '0123456789abcdef0123456789abcdef';
const OUT = fileURLToPath(new URL('./.out/', import.meta.url));
mkdirSync(OUT, { recursive: true });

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

const config = await (await fetch(new URL('/api/config', BASE))).json();
if (!check('the server says own apps are off (start it with OWN_APPS_END in the past)', config.ownAppsClosed === true)) process.exit(1);
const shared = config.services?.spotify?.clientId;

const refused = await fetch(new URL('/api/auth/spotify', BASE), {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ clientId: OWN, code: 'CODE', verifier: 'v'.repeat(64), redirectUri: new URL('/host/', BASE).href }),
});
const body = await refused.json();
check('an own-app sign-in is refused (403 own_closed)', refused.status === 403 && body.error === 'own_closed', `${refused.status} ${JSON.stringify(body)}`);

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  for (const lastTime of [null, 'own']) {
    const label = lastTime ? ' (own app used last time here)' : '';
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    if (lastTime) {
      await ctx.addInitScript(([id]) => {
        localStorage.setItem('cq.signinApp', 'own');
        localStorage.setItem('cq.ownClientId', id);
      }, [OWN]);
    }
    let went = null;
    await ctx.route('https://accounts.spotify.com/**', (route) => {
      went = route.request().url();
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<p>fake Spotify</p>' });
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(new URL('host/', BASE).href);
    await page.locator('#ownClosed').waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
    const vis = (sel) => page.locator(sel).isVisible();
    check(`the note shows${label}`, await vis('#ownClosed'));
    check(`it says new sign-ups are coming soon${label}`, /New sign-ups coming soon/.test(await page.textContent('#ownClosed')));
    check(`no own-app steps or Client ID box${label}`, !(await vis('#signinSetup')) && !(await vis('#clientId')));
    check(`no "different app" and no small shared link${label}`, !(await vis('#otherApp')) && !(await vis('#sharedRow')));
    check(`the shared line and the big button show${label}`, (await vis('#ownClosedShared')) && (await vis('#signinBtn')));
    if (!lastTime) await page.screenshot({ path: `${OUT}ownclosed.png` });
    await page.click('#signinBtn');
    await page.waitForURL(/accounts\.spotify\.com/, { timeout: 8000 }).catch(() => {});
    const id = went ? new URL(went).searchParams.get('client_id') : null;
    check(`the button signs in with the shared app${label}`, Boolean(shared) && id === shared, `${id}`);
    check(`no page errors${label}`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  // The notice popup warns before the end only (host.js showNotice); as a real teacher (no webdriver).
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }));
  const page = await ctx.newPage();
  await page.goto(new URL('host/', BASE).href);
  await page.locator('#ownClosed').waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(800);
  check('no notice popup after the end', !(await page.locator('#noticeDlg').evaluate((d) => d.open)));
  await ctx.close();
} finally {
  await browser.close();
}
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
