/*
 * The transfer form's linked identity warning, in a real browser, with no node:
 *   EPIX_PLAYWRIGHT_MODULE=/path/to/playwright node tests/transfer-browser.cjs
 * Optional: EPIX_XAUTH_BROWSER_OUTPUT (screenshot folder).
 *
 * Serves this checkout from a local static server and blocks every other
 * request. Chain reads and the wallet address are set inside the page;
 * nothing is signed or sent. Checks at 390px and 1280px, light and dark,
 * that the warning names the number of active identities, that the Transfer
 * button stays off until the box is ticked, that nothing overflows, and
 * saves a screenshot of the transfer card for each.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { chromium } = require(process.env.EPIX_PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');
const output = process.env.EPIX_XAUTH_BROWSER_OUTPUT || path.join(root, 'test-results/transfer-browser');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2' };
fs.mkdirSync(output, { recursive: true });

function serve() {
  const server = http.createServer((req, res) => {
    const file = path.normalize(path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
    const target = file.endsWith(path.sep) ? path.join(file, 'index.html') : file;
    if (!target.startsWith(root + path.sep) || !fs.existsSync(target) || !fs.statSync(target).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(target)] || 'application/octet-stream' });
    fs.createReadStream(target).pipe(res);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// Runs in the page: fixed chain reads for alice.epix, owned by the wallet.
function installFixture({ count, revoked }) {
  const OWNER = '0x1111111111111111111111111111111111111111';
  const addr = i => Bech32.evmToBech32('0x' + (i + 1).toString(16).padStart(40, '0'));
  // The longest label the chain allows is 64 bytes.
  const labels = ['laptop', 'phone', 'backup-server-in-the-basement-closet-next-to-the-water-heater-01', '', 'old laptop'];
  const rows = Array.from({ length: count }, (_, i) => ({
    address: addr(i), label: labels[i % labels.length], addedAt: BigInt(1200000 + i * 37), active: i >= revoked,
    revokedAt: i < revoked ? BigInt(1500000 + i) : 0n, revokedAtTime: i < revoked && i !== 1 ? BigInt(1765195200 + i * 86400) : 0n
  }));
  window.__fixture = { rows, writes: [] };
  Wallet.address = OWNER;
  Wallet.bech32 = Bech32.evmToBech32(OWNER);
  Wallet.loadBalance = () => null;
  Rest.dns = async () => ({ ok: true, data: { records: [] } });
  Rest.identities = async () => ({ identities: [] });
  Rest.cosmosTxHash = async () => null;
  XidContract.read = async (fn) => {
    const list = window.__fixture.rows;
    if (fn === 'resolve') return OWNER;
    if (fn === 'getProfile') return ['', 'Test profile for the identities screen.'];
    if (fn === 'getPrimaryName') return ['alice', 'epix'];
    if (fn === 'getContentRoot') return ['9f2c' + 'ab'.repeat(30), 1500123n];
    if (fn === 'getLinkedIdentities') return [list.map(r => r.address), list.map(r => r.label), list.map(r => r.addedAt), list.map(r => r.active), list.map(r => r.revokedAt), list.map(r => r.revokedAtTime)];
    throw new Error('Unexpected read ' + fn);
  };
  // Nothing is signed. With `confirm` set, a write acts as if the chain took
  // it: the fixture rows change the way the chain would change them.
  XidContract.write = async (fn, args, onStatus) => {
    const fixture = window.__fixture;
    fixture.writes.push(fn);
    if (fixture.writeError) throw new Error(fixture.writeError);
    if (!fixture.confirm) throw new Error('This test does not send transactions');
    const hash = '0x' + (fixture.writes.length).toString(16).padStart(64, '7');
    onStatus('confirming', hash);
    if (fn === 'removeIdentity') fixture.rows = fixture.rows.filter(r => r.address !== args[2]);
    if (fn === 'unlinkIdentity') fixture.rows = fixture.rows.map(r => (r.address === args[2] ? { ...r, active: false, revokedAt: 1600000n, revokedAtTime: 1765281600n } : r));
    onStatus('success', hash);
    return { status: 1, hash };
  };
  Page.setUrl('Name/epix/alice');
}

async function open(browser, base, width, theme, fixture) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, locale: 'en-US', timezoneId: 'UTC', colorScheme: theme });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => (route.request().url().startsWith(base) ? route.continue() : route.abort()));
  await page.goto(base + 'index.html');
  await page.waitForFunction(() => window.Page && Page.projector && document.querySelector('.RegisterPage'));
  await page.evaluate(theme => { document.body.classList.remove('theme-light', 'theme-dark'); document.body.classList.add('theme-' + theme); }, theme);
  await page.evaluate(installFixture, fixture);
  await page.waitForFunction(() => document.querySelector('.identity-slots'));
  return { context, page, errors };
}

function transferCard(page) {
  return page.locator('.card').filter({ has: page.locator('h2', { hasText: /^Transfer$/ }) });
}

async function check(t, label, width, theme) {
  const geometry = await t.page.evaluate(() => ({ viewport: innerWidth, page: document.documentElement.scrollWidth, body: document.body.scrollWidth }));
  assert.ok(geometry.page <= geometry.viewport + 1 && geometry.body <= geometry.viewport + 1, `${label}: horizontal overflow ${JSON.stringify(geometry)}`);
  // Nothing inside the transfer card may stick out of it.
  const sticking = await transferCard(t.page).evaluate(card => {
    const box = card.getBoundingClientRect();
    return [...card.querySelectorAll('*')].filter(el => { const r = el.getBoundingClientRect(); return r.width && (r.right > box.right + 1 || r.left < box.left - 1); }).map(el => el.className || el.tagName);
  });
  assert.deepEqual(sticking, [], `${label}: elements wider than the card`);
  await t.page.addStyleTag({ content: '.sidebar, .sidebar-nav { visibility: hidden !important }' });
  const box = await transferCard(t.page).evaluate(card => {
    const r = card.getBoundingClientRect();
    return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height };
  });
  await t.page.screenshot({ path: path.join(output, `${label}-${width}-${theme}.png`), clip: box, fullPage: true, animations: 'disabled' });
  await t.page.evaluate(() => document.head.lastElementChild.remove());
}

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch({ headless: true });
  let runs = 0;
  try {
    for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
      // Five records, two of them revoked: three active identities.
      let t = await open(browser, base, width, theme, { count: 5, revoked: 2 });
      try {
        await t.page.getByRole('button', { name: /Transfer Name$/ }).first().click();
        const card = transferCard(t.page);
        await card.locator('#transfer-recipient').fill('0x3333333333333333333333333333333333333333');
        const warning = card.locator('#transfer-identity-warning');
        assert.match(await warning.innerText(), /alice\.epix has 3 linked identities\. The transfer revokes all of them\./);
        assert.match(await warning.innerText(), /I understand that the linked identities will be revoked\./);
        const button = card.locator('button.btn-danger');
        assert.equal(await button.isDisabled(), true, 'off until the box is ticked');
        await check(t, 'transfer-warning', width, theme);
        await card.locator('#transfer-acknowledge').check();
        // The page renders on the next animation frame.
        await card.locator('button.btn-danger:not([disabled])').waitFor({ timeout: 5000 });
        assert.equal(await button.isDisabled(), false, 'on after the box is ticked');
        await check(t, 'transfer-acknowledged', width, theme);
        await button.click();
        await t.page.waitForFunction(() => window.__fixture.writes.includes('transferName'));
        assert.deepEqual(t.errors, [], 'page errors');
      } finally { await t.context.close(); }

      // No active identity: no warning and no box.
      t = await open(browser, base, width, theme, { count: 2, revoked: 2 });
      try {
        await t.page.getByRole('button', { name: /Transfer Name$/ }).first().click();
        const card = transferCard(t.page);
        await card.locator('#transfer-recipient').fill('0x3333333333333333333333333333333333333333');
        // The page renders on the next animation frame.
        await card.locator('button.btn-danger:not([disabled])').waitFor({ timeout: 5000 });
        assert.equal(await card.locator('#transfer-identity-warning').count(), 0);
        assert.equal(await card.locator('button.btn-danger').isDisabled(), false);
        await check(t, 'transfer-no-identities', width, theme);
        assert.deepEqual(t.errors, [], 'page errors');
      } finally { await t.context.close(); }
      runs++;
    }
    console.log(`transfer warning: ${runs} width and theme combinations passed; screenshots in ${output}`);
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
