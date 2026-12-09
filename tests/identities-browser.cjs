/*
 * Linked identities on the name page, in a real browser, with no node:
 *   EPIX_PLAYWRIGHT_MODULE=/path/to/playwright node tests/identities-browser.cjs
 * Optional: EPIX_XAUTH_BROWSER_OUTPUT (screenshot folder).
 *
 * Serves this checkout from a local static server and blocks every other
 * request. Chain reads, the wallet address and transaction results are set
 * inside the page; nothing is signed or sent. Checks the record count, the
 * Remove confirmation, a removal the chain takes, a record already removed
 * elsewhere, the limit message and a mapped chain error at 390px
 * and 1280px, light and dark, for overflow and page errors, and saves a
 * screenshot of the identities card for each.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { chromium } = require(process.env.EPIX_PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');
const output = process.env.EPIX_XAUTH_BROWSER_OUTPUT || path.join(root, 'test-results/identities-browser');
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

async function check(t, label, width, theme) {
  const geometry = await t.page.evaluate(() => ({ viewport: innerWidth, page: document.documentElement.scrollWidth, body: document.body.scrollWidth }));
  assert.ok(geometry.page <= geometry.viewport + 1 && geometry.body <= geometry.viewport + 1, `${label}: horizontal overflow ${JSON.stringify(geometry)}`);
  // Nothing inside the identities card may stick out of it.
  const sticking = await t.page.evaluate(() => {
    const card = [...document.querySelectorAll('.card')].find(c => c.querySelector('h2')?.textContent === 'Linked Identities');
    const box = card.getBoundingClientRect();
    return [...card.querySelectorAll('*')].filter(el => { const r = el.getBoundingClientRect(); return r.width && (r.right > box.right + 1 || r.left < box.left - 1); }).map(el => el.className || el.tagName);
  });
  assert.deepEqual(sticking, [], `${label}: elements wider than the card`);
  // The sticky top bar and the phone tab bar would cover parts of a card
  // screenshot taken in pieces. Hide them for the picture only.
  await t.page.addStyleTag({ content: '.sidebar, .sidebar-nav { visibility: hidden !important }' });
  const box = await t.page.locator('.card').filter({ has: t.page.locator('h2', { hasText: 'Linked Identities' }) }).evaluate(card => {
    const r = card.getBoundingClientRect();
    return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height };
  });
  // A full name lists 32 records. Keep the picture to the top of the card.
  box.height = Math.min(box.height, 1400);
  await t.page.screenshot({ path: path.join(output, `${label}-${width}-${theme}.png`), clip: box, fullPage: true, animations: 'disabled' });
  await t.page.evaluate(() => document.head.lastElementChild.remove());
}

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch({ headless: true });
  const results = [];
  try {
    for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
      // A few identities, one revoked identity being removed.
      let t = await open(browser, base, width, theme, { count: 6, revoked: 3 });
      try {
        assert.match(await t.page.locator('.identity-count').innerText(), /^6 of 32 identity records$/);
        assert.match(await t.page.locator('.identity-item').first().innerText(), /Revoked Dec 8, 2025/);
        assert.match(await t.page.locator('.identity-item').nth(1).innerText(), /Revoked block #1,500,001/);
        await check(t, 'identities-list', width, theme);
        await t.page.getByRole('button', { name: /^Remove revoked identity/ }).first().click();
        assert.match(await t.page.locator('.identity-confirm').innerText(), /never to another name/);
        await check(t, 'identities-confirm', width, theme);
        // The exact text the chain reverts with.
        await t.page.evaluate(() => { window.__fixture.writeError = 'execution reverted: identity epix1abc of alice.epix is active; unlink it before removing it: identity is not revoked'; });
        await t.page.getByRole('button', { name: 'Remove identity', exact: true }).click();
        await t.page.locator('.identity-confirm .registration-error').waitFor();
        assert.match(await t.page.locator('.identity-confirm .registration-error').innerText(), /Only a revoked identity can be removed/);
        await check(t, 'identities-remove-error', width, theme);
        await t.page.getByRole('button', { name: 'Keep it', exact: true }).click();
        await t.page.locator('.identity-confirm').waitFor({ state: 'detached' });

        // A removal the chain takes: the record leaves the list and the
        // count drops.
        await t.page.evaluate(() => { window.__fixture.writeError = ''; window.__fixture.confirm = true; });
        await t.page.getByRole('button', { name: /^Remove revoked identity/ }).first().click();
        await t.page.getByRole('button', { name: 'Remove identity', exact: true }).click();
        await t.page.locator('.identity-removed').waitFor();
        assert.match(await t.page.locator('.identity-removed').innerText(), /Identity removed. Its slot is free./);
        assert.match(await t.page.locator('.identity-count').innerText(), /^5 of 32 identity records$/);
        await check(t, 'identities-removed', width, theme);
        // Revoking another identity clears the note, since the slot count
        // it spoke about is no longer the latest news.
        await t.page.getByRole('button', { name: 'Revoke', exact: true }).first().click();
        await t.page.locator('.identity-removed').waitFor({ state: 'detached' });
        assert.deepEqual(await t.page.evaluate(() => window.__fixture.writes), ['removeIdentity', 'removeIdentity', 'unlinkIdentity']);

        // Removing a record another tab already removed refreshes the list.
        await t.page.evaluate(() => { window.__fixture.writeError = 'execution reverted: identity epix1abc not found for alice.epix: linked identity not found'; });
        const gone = await t.page.getByRole('button', { name: /^Remove revoked identity/ }).first().getAttribute('data-address');
        await t.page.getByRole('button', { name: /^Remove revoked identity/ }).first().click();
        await t.page.evaluate(address => { window.__fixture.rows = window.__fixture.rows.filter(r => r.address !== address); }, gone);
        await t.page.getByRole('button', { name: 'Remove identity', exact: true }).click();
        await t.page.locator('.identity-removed').waitFor();
        assert.match(await t.page.locator('.identity-removed').innerText(), /already removed/);
        assert.equal(await t.page.locator('.identity-confirm').count(), 0);
        assert.deepEqual(t.errors, [], 'No browser exceptions');
      } finally { await t.context.close(); }

      // Removing the last identity: the list is empty, and the note that the
      // removal went through must still show.
      t = await open(browser, base, width, theme, { count: 1, revoked: 1 });
      try {
        await t.page.evaluate(() => { window.__fixture.confirm = true; });
        await t.page.getByRole('button', { name: /^Remove revoked identity/ }).first().click();
        await t.page.getByRole('button', { name: 'Remove identity', exact: true }).click();
        await t.page.locator('.identity-removed').waitFor();
        assert.match(await t.page.locator('.identity-removed').innerText(), /Identity removed. Its slot is free./);
        assert.match(await t.page.locator('.identity-count').innerText(), /^0 of 32 identity records$/);
        assert.match(await t.page.locator('.card', { hasText: 'Linked Identities' }).innerText(), /No linked identities\./);
        await check(t, 'identities-removed-last', width, theme);
        assert.deepEqual(t.errors, [], 'No browser exceptions');
      } finally { await t.context.close(); }

      // A full name: the link form says what to do before any wallet prompt.
      t = await open(browser, base, width, theme, { count: 32, revoked: 2 });
      try {
        assert.match(await t.page.locator('.identity-count').innerText(), /^32 of 32 identity records$/);
        await t.page.getByRole('button', { name: '+ Link Identity', exact: true }).click();
        await t.page.locator('#identity-address').fill('epix1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqnewkey');
        assert.match(await t.page.locator('.identity-limit').innerText(), /Remove a revoked identity to free a slot/);
        assert.equal(await t.page.getByRole('button', { name: 'Link Identity', exact: true }).isDisabled(), true);
        await t.page.getByRole('button', { name: 'Show revoked identities', exact: true }).click();
        await t.page.waitForFunction(() => document.activeElement?.id === 'identity-remove-first');
        assert.deepEqual(await t.page.evaluate(() => window.__fixture.writes), [], 'nothing reaches the wallet');
        await t.page.evaluate(() => window.scrollTo(0, 0));
        await check(t, 'identities-full', width, theme);
        assert.deepEqual(t.errors, [], 'No browser exceptions');
      } finally { await t.context.close(); }
      results.push({ width, theme, ok: true });
      console.log('PASS ' + width + ' ' + theme);
    }
  } catch (error) {
    process.exitCode = 1;
    console.error(error.stack);
  } finally {
    await browser.close();
    server.close();
    fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify(results, null, 2));
    console.log('Screenshots: ' + output);
  }
})();
