// Run with Playwright in the staging web service's network namespace.
const { chromium } = require('playwright');

(async () => {
  const email = process.env.AA_TEST_EMAIL;
  const password = process.env.AA_TEST_PASSWORD;
  if (!email || !password) throw new Error('AA_TEST_EMAIL and AA_TEST_PASSWORD are required');
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox'],
  });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto(process.env.AA_TEST_ORIGIN || 'http://127.0.0.1:8000/', { waitUntil: 'domcontentloaded' });
    await page.locator('#login-email').fill(email);
    await page.locator('#login-password').fill(password);
    const response = page.waitForResponse(r => r.url().includes('/api/v2/auth/login') && r.request().method() === 'POST');
    await page.locator('form button[type="submit"]').first().click();
    const login = await response;
    if (login.status() !== 200) throw new Error('login HTTP ' + login.status());
    const waitForSession = () => page.waitForFunction(
      () => Boolean(localStorage.getItem('aa.session.v1')) && !document.querySelector('input[type="password"]'),
      undefined, { timeout: 20000 },
    );
    await waitForSession();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForSession();
    const apiChecks = await page.evaluate(async () => {
      const session = JSON.parse(localStorage.getItem('aa.session.v1'));
      const results = {};
      for (const name of ['connectors', 'projects']) {
        const response = await fetch('/api/v2/' + name, {
          headers: { Authorization: 'Bearer ' + session.accessToken },
        });
        results[name] = response.status;
      }
      return results;
    });
    if (Object.values(apiChecks).some(status => status !== 200)) {
      throw new Error('Authenticated workspace APIs failed: ' + JSON.stringify(apiChecks));
    }
    await page.waitForFunction(() => !/Loading (devices|projects)/i.test(document.body.innerText), undefined, { timeout: 20000 });
    const screenshot = process.env.AA_TEST_SCREENSHOT || '/tmp/agents-anywhere-repair-ui.png';
    await page.screenshot({ path: screenshot, fullPage: true });
    console.log(JSON.stringify({ login: 200, reloadSessionRetained: true, apiChecks, title: await page.title(), screenshot }));
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
