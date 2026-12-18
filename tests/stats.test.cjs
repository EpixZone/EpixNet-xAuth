const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup(fetchStats = async () => ({ ok: true, data: snapshot() }), fetchUpdates = async () => new Map(), isEmbedded = true, fetchNames = async () => registrations(3)) {
  const clock = fakeClock();
  const context = {
    Intl, Date, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    Rest: { stats: fetchStats, snapshot: fetchNames },
    Page: { isEmbedded, render() {}, handleLinkClick() {}, nameUrl: (tld, name) => '?Name:' + tld + ':' + name }
  };
  context.window = context;
  context.h = function (selector, properties, children) {
    if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) {
      children = properties;
      properties = {};
    }
    return { selector, properties, children: [children].flat().filter(value => value !== null && value !== undefined) };
  };
  vm.createContext(context);
  for (const file of ['js/Icons.js', 'js/utils/Format.js', 'js/utils/Text.js', 'js/utils/Bech32.js', 'js/utils/XidDirectory.js', 'js/wallet/Chain.js', 'js/pages/StatsPage.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context, { filename: file });
  }
  context.Chain.initDefaults();
  context.XidDirectory.updates = fetchUpdates;
  context.clock = clock;
  return context;
}

function fakeClock() {
  let now = 0, nextId = 0;
  const timers = new Map();
  return {
    timers,
    setTimeout(callback, delay) {
      const id = ++nextId;
      timers.set(id, { callback, due: now + delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    advance(milliseconds) {
      now += milliseconds;
      for (const [id, timer] of timers) {
        if (timer.due <= now) {
          timers.delete(id);
          timer.callback();
        }
      }
    }
  };
}

function snapshot(overrides = {}) {
  return {
    total_names: '4',
    total_fees_burned: '100000000000000000000',
    tld_stats: [
      { tld: 'test', name_count: '1', fees_burned: '10000000000000000000', enabled: false },
      { tld: 'epix', name_count: '3', fees_burned: '90000000000000000000', enabled: true }
    ],
    ...overrides
  };
}

function nodes(tree) {
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...tree.children.flatMap(nodes)];
}

function text(tree) {
  if (tree === null || tree === undefined) return '';
  if (typeof tree !== 'object') return String(tree);
  return tree.children.map(text).join(' ');
}

const flush = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
function registrations(count, start = 0, next = null) {
  const domains = Array.from({ length: count }, (_, i) => ({
    record: { name: 'user-' + String(i + start).padStart(2, '0'), tld: 'epix', registered_at: String(1000 + start + i) }
  }));
  return { ok: true, data: { domains, pagination: { next_key: next } } };
}
function dates(index) {
  return new Map([['user-01', 1700000000 + index]]);
}
function rows(page) {
  return nodes(page.renderDirectory()).filter(n => n.selector === 'tr' && n.properties.key);
}
function control(page, label) {
  return nodes(page.renderDirectory()).find(n => n.selector.startsWith('button') && text(n).startsWith(label));
}
function sortBy(page, label) {
  const button = control(page, label);
  assert.equal(button.properties.disabled, false);
  button.properties.onclick({ currentTarget: { getAttribute: key => button.properties[key] } });
}
function labels(page) {
  return rows(page).map(row => row.properties.key);
}

test('token values retain precision above Number.MAX_SAFE_INTEGER and down to one aepix', () => {
  const { Format } = setup();
  assert.equal(Format.epix('900719925474099312345678901234567890', 'en-US'), '900,719,925,474,099,312.34567890123456789');
  assert.equal(Format.burned('1', 'en-US'), '0.000000000000000001');
  assert.equal(Format.burned('1234567890123456789', 'de-DE'), '1,234567890123456789');
  assert.equal(Format.burned('999999999999999999', 'en-US', 4), '1');
  assert.equal(Format.burned('900719925474099312345678901234567890', 'en-US', 4), '900,719,925,474,099,312.3457');
  assert.equal(Format.integer('18446744073709551615', 'en-US'), '18,446,744,073,709,551,615');
  assert.equal(Format.burned('broken'), 'Unavailable');
  assert.equal(Format.burned(null), 'Unavailable');
  assert.throws(() => Format.integer(Number.MAX_SAFE_INTEGER + 1));
});

test('summary derives a lifetime mean, enabled TLD count and sorted distribution', () => {
  const { StatsPage } = setup();
  const s = StatsPage.summarize(snapshot());
  assert.equal(s.totalNames, 4n);
  assert.equal(s.totalBurned, 100000000000000000000n);
  assert.equal(s.averageBurned, 25000000000000000000n);
  assert.equal(s.averageApproximate, false);
  assert.equal(s.activeTlds, 1);
  assert.equal(s.tlds[0].tld, 'epix');
  assert.equal(s.tlds[0].share, 75);
  assert.equal(s.tlds[1].share, 25);
});

test('summary preserves large counts and flags averages below base-unit precision', () => {
  const { StatsPage } = setup();
  const total = 18446744073709551615n;
  const s = StatsPage.summarize(snapshot({ total_names: total.toString(), total_fees_burned: (total * 3000000000000000000n + 1n).toString(), tld_stats: [] }));
  assert.equal(s.totalNames, total);
  assert.equal(s.averageBurned, 3000000000000000000n);
  assert.equal(s.averageApproximate, true);
});

test('empty chains have no average and zero distribution instead of NaN', async () => {
  const data = snapshot({ total_names: '0', total_fees_burned: '0', tld_stats: [{ tld: 'epix', name_count: '0', fees_burned: '0', enabled: true }] });
  const { StatsPage } = setup(async () => ({ ok: true, data }));
  const page = new StatsPage();
  await page.fetchStats();
  assert.equal(page.stats.averageBurned, null);
  assert.equal(page.stats.tlds[0].share, 0);
  const rendered = text(page.render());
  assert.match(rendered, /No registrations yet/);
  assert.match(rendered, /Not yet available/);
  assert.doesNotMatch(rendered, /NaN|Infinity/);
});

test('malformed statistics are rejected instead of displayed as zero totals', () => {
  const { StatsPage } = setup();
  for (const data of [null, {}, snapshot({ total_names: '-1' }), snapshot({ total_fees_burned: '' }), snapshot({ tld_stats: {} }), snapshot({ total_names: Number.MAX_SAFE_INTEGER + 1 })]) {
    assert.throws(() => StatsPage.summarize(data), /Invalid statistics response/);
  }
});

test('a positive average below display precision is distinguished from zero', async () => {
  const data = snapshot({ total_names: '3', total_fees_burned: '1', tld_stats: [] });
  const { StatsPage } = setup(async () => ({ ok: true, data }));
  const page = new StatsPage();
  await page.fetchStats();
  assert.equal(page.stats.averageBurned, 0n);
  assert.match(text(page.render()), /<0\.0001/);
  assert.match(text(page.render()), /No top-level domains configured/);
});

test('initial failure exposes a native retry button and a retry recovers', async () => {
  let calls = 0;
  const { StatsPage } = setup(async () => ++calls === 1 ? { ok: false, status: 503 } : { ok: true, data: snapshot() });
  const page = new StatsPage();
  await page.fetchStats();
  assert.equal(page.stats, null);
  assert.equal(page.loading, false);
  const rendered = page.render();
  assert.ok(nodes(rendered).some(node => node.properties.role === 'alert'));
  const retry = nodes(rendered).find(node => node.selector.startsWith('button') && text(node) === 'Retry');
  assert.ok(retry);
  assert.equal(retry.properties.onclick, page.handleRefresh);
  await page.fetchStats();
  assert.equal(page.error, '');
  assert.equal(page.stats.totalNames, 4n);
  assert.ok(page.refreshedAt instanceof Date);
});

test('failed refresh retains the last good values and timestamp, then recovers', async () => {
  let calls = 0;
  const { StatsPage } = setup(async () => {
    calls += 1;
    if (calls === 2) throw new Error('offline');
    return { ok: true, data: snapshot({ total_names: calls === 3 ? '5' : '4' }) };
  });
  const page = new StatsPage();
  await page.fetchStats();
  const previous = page.stats;
  const refreshedAt = page.refreshedAt;
  await page.fetchStats();
  assert.equal(page.stats, previous);
  assert.equal(page.refreshedAt, refreshedAt);
  assert.match(page.error, /last successful snapshot/);
  await page.fetchStats();
  assert.equal(page.stats.totalNames, 5n);
  assert.equal(page.error, '');
});

test('the fees-burned card links to the original explorer account after loading and a failed refresh', async () => {
  let calls = 0;
  const { StatsPage } = setup(async () => {
    if (++calls > 1) throw new Error('offline');
    return { ok: true, data: snapshot() };
  });
  const page = new StatsPage();
  // Fixed destination from the original card, with the real Chain helper
  // loaded above. An inner CTA alone must not replace the clickable card.
  const expectedHref = '/epix1epxrwflutk4j2saxuy84wvv52tdepuep8yqcqk/?account=epix1gs90m79353yufdyqrl93yklqgcg0s6cfdcjv7h';
  const assertBurnCardLink = () => {
    const cards = nodes(page.render()).filter(node => node.selector.split(/[.#]/)[0] === 'a' && text(node).includes('Registration fees burned'));
    assert.equal(cards.length, 1, 'the entire fees-burned metric must remain a native link');
    const card = cards[0];
    assert.equal(card.properties.href, expectedHref);
    assert.equal(card.properties.target, '_blank');
    assert.match(card.properties.rel, /\b(?:noreferrer|noopener)\b/);
    assert.match(text(card), /\b100\b/);
    assert.match(text(card), /View burn transactions/);
  };

  await page.fetchStats();
  assert.equal(page.error, '');
  assertBurnCardLink();
  await page.fetchStats();
  assert.match(page.error, /last successful snapshot/);
  assertBurnCardLink();
});

test('refresh cannot issue overlapping requests and exposes its loading state', async () => {
  let resolve;
  let calls = 0;
  const { StatsPage } = setup(() => { calls += 1; return new Promise(done => { resolve = done; }); });
  const page = new StatsPage();
  const pending = page.fetchStats();
  await page.fetchStats();
  assert.equal(calls, 1);
  const rendered = page.render();
  assert.equal(rendered.properties['aria-busy'], 'true');
  const refresh = nodes(rendered).find(node => node.selector.startsWith('button'));
  assert.equal(refresh.properties.disabled, true);
  resolve({ ok: true, data: snapshot() });
  await pending;
  assert.equal(page.loading, false);
});

test('shows ten names per page, newest block first, even without a wallet or local data', async () => {
  const calls = [];
  const stats = snapshot({ total_names: '24' });
  stats.tld_stats[1].name_count = '23';
  const c = setup(async () => ({ ok: true, data: stats }), undefined, false, async key => {
    calls.push(key);
    return key === 'b' ? registrations(10, 10, 'c') : key === 'c' ? registrations(3, 20) : registrations(10, 0, 'b');
  });
  const page = new c.StatsPage();
  page.enter(); await flush();
  assert.deepEqual(calls, ['', 'b', 'c']);
  assert.equal(rows(page).length, 10);
  assert.match(text(page.renderDirectory()), /Page 1 of 3/);
  assert.equal(control(page, 'Previous').properties.disabled, true);
  assert.equal(control(page, 'Last updated').properties.disabled, true);
  assert.ok(rows(page).every(row => text(row.children[2]) === ''));
  const link = nodes(rows(page)[0]).find(n => n.selector.startsWith('a'));
  assert.equal(link.properties.href, '?Name:epix:user-22');
  assert.equal(link.properties.onclick, c.Page.handleLinkClick);
  assert.equal(text(rows(page)[0].children[1]), 'Block ' + c.Format.block(1022n));
  control(page, 'Next').properties.onclick();
  assert.equal(labels(page)[0], 'user-12');
  page.next();
  assert.deepEqual(labels(page), ['user-02', 'user-01', 'user-00']);
  assert.equal(control(page, 'Next').properties.disabled, true);
  page.previous();
  page.leave(); page.enter(); await flush();
  assert.equal(labels(page)[0], 'user-12');
  assert.deepEqual(calls, ['', 'b', 'c']);
  stats.tld_stats[1].name_count = '24';
  stats.total_names = '25';
  page.leave(); page.enter(); await flush();
  assert.deepEqual(calls, ['', 'b', 'c', '', 'b', 'c']);
});

test('registration order is numeric with alphabetical ties and absent heights last', async () => {
  const records = registrations(5);
  const blocks = ['10', '9', '10', undefined, '9007199254740993'];
  records.data.domains.forEach((domain, i) => { domain.record.registered_at = blocks[i]; });
  const c = setup(undefined, undefined, true, async () => records);
  const page = new c.StatsPage();
  await page.fetchNames();
  assert.deepEqual(labels(page), ['user-04', 'user-00', 'user-02', 'user-01', 'user-03']);
  sortBy(page, 'Registered');
  assert.deepEqual(labels(page), ['user-01', 'user-00', 'user-02', 'user-04', 'user-03']);
});

test('sorts all update dates with stable ties and blank dates last in both directions', async () => {
  const calls = [];
  const updates = new Map([['user-20', 1700000002], ['user-04', 1700000001],
    ['user-14', 1700000001], ['unregistered', 1800000000]]);
  const c = setup(undefined, async () => updates, true, async key => {
    calls.push(key);
    return key === 'b' ? registrations(10, 10, 'c') : key === 'c' ? registrations(1, 20) : registrations(10, 0, 'b');
  });
  const page = new c.StatsPage();
  page.enter(); await flush();
  assert.equal(text(rows(page)[1].children[2]), '');
  const time = nodes(rows(page)[0]).find(n => n.selector === 'time');
  assert.equal(time.properties.datetime, new Date(1700000002000).toISOString());
  assert.equal(text(time), new Date(1700000002000).toLocaleString());
  sortBy(page, 'Last updated');
  assert.deepEqual(labels(page).slice(0, 4), ['user-20', 'user-04', 'user-14', 'user-00']);
  assert.equal(page.names.length, 21);
  assert.ok(!page.names.some(n => n.name === 'unregistered'));
  const sorted = () => nodes(page.renderDirectory()).filter(n => n.properties.scope === 'col').map(n => n.properties['aria-sort']);
  assert.deepEqual(sorted(), ['none', 'none', 'descending']);
  page.next();
  assert.equal(labels(page)[0], 'user-08');
  sortBy(page, 'Last updated');
  assert.equal(page.page, 0);
  assert.deepEqual(sorted(), ['none', 'none', 'ascending']);
  assert.deepEqual(labels(page).slice(0, 4), ['user-04', 'user-14', 'user-20', 'user-00']);
  updates.set('user-16', 1700000000);
  await page.fetchUpdates();
  assert.equal(labels(page)[0], 'user-16');
  sortBy(page, 'Name');
  assert.equal(labels(page)[0], 'user-00');
  sortBy(page, 'Name');
  assert.equal(labels(page)[0], 'user-20');
  assert.deepEqual(calls, ['', 'b', 'c']);
});

test('only populated records get labeled icons, including the active identity count', async () => {
  const records = registrations(2);
  const c = setup(undefined, undefined, true, async () => records);
  Object.assign(records.data.domains[1], {
    profile: { bio: 'Hello' }, identities: [{ active: true }, { active: false }, { active: true }],
    dns_records: [{ record_type: 65280, value: c.Bech32.encode('epix', new Uint8Array(20)) }]
  });
  records.data.domains[0].identities = [{ active: false }];
  const page = new c.StatsPage();
  await page.fetchNames();
  const icons = row => nodes(row).filter(n => n.properties.role === 'img');
  assert.deepEqual(icons(rows(page)[0]).map(n => n.properties['aria-label']), ['Profile', '2 active linked identities', 'Xite address']);
  assert.equal(icons(rows(page)[0])[1].properties.title, '2 active linked identities');
  assert.equal(icons(rows(page)[1]).length, 0);
});

test('failed, partial and empty registries stay distinct from local files and stats', async () => {
  let calls = 0;
  const c = setup(undefined, async () => dates(1), true, async () => {
    if (++calls === 1) return registrations(10, 0, 'b');
    if (calls === 2) throw new Error('offline');
    return registrations(0);
  });
  const page = new c.StatsPage();
  page.enter(); await flush();
  assert.equal(page.stats.totalNames, 4n);
  assert.equal(rows(page).length, 0);
  assert.doesNotMatch(text(page.renderDirectory()), /No .epix names/);
  await control(page, 'Retry names').properties.onclick();
  assert.match(text(page.renderDirectory()), /No .epix names registered/);
  assert.equal(rows(page).length, 0);
});

test('a failed refresh retains the current page and a smaller registry clamps it on retry', async () => {
  let calls = 0;
  const c = setup(undefined, undefined, true, async key => {
    calls++;
    if (calls === 3) throw new Error('offline');
    if (calls > 3) return registrations(2);
    return key ? registrations(1, 10) : registrations(10, 0, 'b');
  });
  const page = new c.StatsPage();
  page.enter(); await flush();
  page.next();
  page.handleRefresh(); await flush();
  assert.deepEqual(labels(page), ['user-00']);
  await control(page, 'Retry names').properties.onclick();
  assert.deepEqual(labels(page), ['user-01', 'user-00']);
  assert.equal(page.page, 0);
  assert.equal(control(page, 'Next'), undefined);
});

test('leaving mid-load stops the cursor walk and stale pages cannot replace newer results', async () => {
  const pending = deferred();
  let calls = 0;
  const c = setup(undefined, async () => dates(1), true, async () =>
    ++calls === 1 ? pending.promise : registrations(1, 50));
  const page = new c.StatsPage();
  page.enter();
  await page.fetchNames();
  assert.equal(page.renderDirectory().properties['aria-busy'], 'true');
  assert.equal(calls, 1);
  page.leave();
  page.enter(); await flush();
  pending.resolve(registrations(10, 10, 'c')); await flush();
  assert.equal(calls, 2);
  assert.deepEqual(labels(page), ['user-50']);
});

test('update dates can fail or retry without blocking registered names or chain totals', async () => {
  let calls = 0;
  const c = setup(undefined, async () => {
    if (++calls === 1) throw new Error('user data unavailable');
    return dates(1);
  });
  const page = new c.StatsPage();
  page.enter(); await flush();
  assert.equal(page.stats.totalNames, 4n);
  assert.equal(rows(page).length, 3);
  assert.equal(text(rows(page)[1].children[2]), '');
  const retry = control(page, 'Retry dates');
  assert.equal(retry.properties.type, 'button');
  await retry.properties.onclick();
  assert.equal(calls, 2);
  assert.equal(page.updatesError, '');
  assert.ok(text(rows(page)[1].children[2]));
});

test('chain counter failures do not block the directory or its local dates', async () => {
  const c = setup(async () => { throw new Error('stats unavailable'); }, async () => dates(2));
  const page = new c.StatsPage();
  page.handleRefresh(); await flush();
  assert.equal(page.stats, null);
  assert.match(page.error, /Could not refresh chain statistics/);
  assert.match(text(page.renderDirectory()), /user-01.epix/);
  assert.ok(text(rows(page)[1].children[2]));
});

test('user data file events and completed updates refresh only the update dates', async () => {
  let statsCalls = 0, dateCalls = 0;
  const c = setup(async () => { statsCalls++; return { ok: true, data: snapshot() }; }, async () => dates(++dateCalls));
  const page = new c.StatsPage();
  page.onSiteInfo({ event: ['updated'] });
  page.onReconnect();
  assert.equal(c.clock.timers.size, 0, 'an inactive page must not schedule refreshes');
  page.enter(); await flush();
  assert.equal(page.active, true);
  assert.equal(statsCalls, 1);
  assert.equal(dateCalls, 1);
  const events = [
    ['file_done', 'data/users/person.epix/content.json'],
    ['file_done', 'data/users/person.epix/data.json'],
    ['file_done', 'data/users/person.epix/data-auth123.json'],
    ['updated']
  ];
  for (const [index, event] of events.entries()) {
    page.onSiteInfo({ event });
    assert.equal(c.clock.timers.size, 1, event.join(':'));
    c.clock.advance(249);
    assert.equal(dateCalls, index + 1, 'refresh must wait for its coalescing delay');
    c.clock.advance(1); await flush();
    assert.equal(dateCalls, index + 2);
    assert.equal(c.clock.timers.size, 0);
  }
  assert.equal(statsCalls, 1, 'local data changes must not refetch chain counters');
});

test('unrelated or malformed site notifications do not refresh xIDs', async () => {
  let calls = 0;
  const c = setup(undefined, async () => { calls++; return new Map(); });
  const page = new c.StatsPage();
  page.enter(); await flush();
  for (const info of [
    null, {}, { event: 'updated' }, { event: [] },
    { event: ['file_done'] }, { event: ['file_done', {}] },
    { event: ['file_started', 'data/users/person.epix/data.json'] },
    { event: ['file_done', 'data/users/person.epix/profile.json'] },
    { event: ['file_done', 'data/users/person.epix/data.json.backup'] },
    { event: ['file_done', 'data/users/person.epix/subdir/data.json'] },
    { event: ['file_done', 'data/users/content.json'] },
    { event: ['file_done', 'data/other/person.epix/data.json'] },
    { event: ['file_done', 'content.json'] }
  ]) page.onSiteInfo(info);
  assert.equal(c.clock.timers.size, 0);
  c.clock.advance(1000); await flush();
  assert.equal(calls, 1);
});

test('publication bursts and reconnect notifications coalesce into one delayed refresh', async () => {
  let calls = 0;
  const c = setup(undefined, async () => dates(++calls));
  const page = new c.StatsPage();
  page.enter(); await flush();
  page.onSiteInfo({ event: ['file_done', 'data/users/person.epix/data.json'] });
  const timer = page.updateRefreshTimer;
  page.onSiteInfo({ event: ['file_done', 'data/users/person.epix/content.json'] });
  page.onSiteInfo({ event: ['updated'] });
  page.onReconnect();
  assert.equal(c.clock.timers.size, 1);
  assert.equal(page.updateRefreshTimer, timer);
  c.clock.advance(250); await flush();
  assert.equal(calls, 2);
  assert.equal(page.updates.get('user-01'), 1700000002);
  page.onReconnect();
  assert.equal(c.clock.timers.size, 1);
  c.clock.advance(250); await flush();
  assert.equal(calls, 3);
});

test('events arriving during a directory request queue exactly one follow-up refresh', async () => {
  const pending = deferred();
  let calls = 0;
  const c = setup(undefined, () => ++calls === 1 ? pending.promise : Promise.resolve(dates(calls)));
  const page = new c.StatsPage();
  page.enter();
  page.onSiteInfo({ event: ['file_done', 'data/users/person.epix/data.json'] });
  page.onSiteInfo({ event: ['updated'] });
  page.onReconnect();
  assert.equal(page.updateRefreshQueued, true);
  assert.equal(c.clock.timers.size, 0);
  assert.equal(calls, 1);
  pending.resolve(dates(1)); await flush();
  assert.equal(page.updateRefreshQueued, false);
  assert.equal(c.clock.timers.size, 1);
  c.clock.advance(250); await flush();
  assert.equal(calls, 2);
  assert.equal(page.updates.get('user-01'), 1700000002);
  assert.equal(c.clock.timers.size, 0);
});

test('a failed automatic refresh keeps the snapshot and processes a queued update', async () => {
  const pending = deferred();
  let calls = 0;
  const c = setup(undefined, () => ++calls === 2 ? pending.promise : Promise.resolve(dates(calls)));
  const page = new c.StatsPage();
  page.enter(); await flush();
  const previous = page.updates;
  page.onSiteInfo({ event: ['updated'] });
  c.clock.advance(250);
  page.onSiteInfo({ event: ['updated'] });
  pending.reject(new Error('directory unavailable')); await flush();
  assert.equal(page.updates, previous);
  assert.match(page.updatesError, /Previous dates/);
  assert.equal(c.clock.timers.size, 1);
  c.clock.advance(250); await flush();
  assert.equal(calls, 3);
  assert.equal(page.updates.get('user-01'), 1700000003);
  assert.equal(page.updatesError, '');
});

test('leaving cancels delayed refreshes and ignores updates until the page is entered again', async () => {
  let calls = 0;
  const c = setup(undefined, async () => dates(++calls));
  const page = new c.StatsPage();
  page.enter(); await flush();
  page.onReconnect();
  assert.equal(c.clock.timers.size, 1);
  page.leave();
  assert.equal(page.active, false);
  assert.equal(page.updateRefreshTimer, null);
  assert.equal(c.clock.timers.size, 0);
  page.onSiteInfo({ event: ['updated'] });
  page.onReconnect();
  c.clock.advance(1000); await flush();
  assert.equal(calls, 1);
  page.enter(); await flush();
  assert.equal(page.active, true);
  assert.equal(calls, 2);
});

test('leaving during a directory request drops its queued automatic refresh', async () => {
  const pending = deferred();
  let calls = 0;
  const c = setup(undefined, () => { calls++; return pending.promise; });
  const page = new c.StatsPage();
  page.enter();
  page.onSiteInfo({ event: ['updated'] });
  assert.equal(page.updateRefreshQueued, true);
  page.leave();
  assert.equal(page.updateRefreshQueued, false);
  pending.resolve(dates(1)); await flush();
  assert.equal(c.clock.timers.size, 0);
  c.clock.advance(1000); await flush();
  assert.equal(calls, 1);
});

test('re-entering during an old request schedules a fresh query after it completes', async () => {
  const pending = deferred();
  let calls = 0;
  const c = setup(undefined, () => ++calls === 1 ? pending.promise : Promise.resolve(dates(calls)));
  const page = new c.StatsPage();
  page.enter();
  page.leave();
  page.enter();
  assert.equal(calls, 1);
  assert.equal(page.updateRefreshQueued, true);
  pending.resolve(dates(1)); await flush();
  assert.equal(c.clock.timers.size, 1);
  c.clock.advance(250); await flush();
  assert.equal(calls, 2);
  assert.equal(page.updates.get('user-01'), 1700000002);
});

test('manual refresh consumes a pending automatic refresh without duplicating requests', async () => {
  let calls = 0;
  const c = setup(undefined, async () => dates(++calls));
  const page = new c.StatsPage();
  page.enter(); await flush();
  page.onReconnect();
  assert.equal(c.clock.timers.size, 1);
  page.handleRefresh(); await flush();
  assert.equal(calls, 2);
  assert.equal(c.clock.timers.size, 0);
  c.clock.advance(1000); await flush();
  assert.equal(calls, 2);
});

test('standalone mode never schedules directory refreshes for updates or reconnects', async () => {
  let calls = 0;
  const c = setup(undefined, async () => { calls++; return new Map(); }, false);
  const page = new c.StatsPage();
  page.enter(); await flush();
  page.onSiteInfo({ event: ['file_done', 'data/users/person.epix/data.json'] });
  page.onSiteInfo({ event: ['updated'] });
  page.onReconnect();
  assert.equal(c.clock.timers.size, 0);
  assert.equal(page.updateRefreshQueued, false);
  c.clock.advance(1000); await flush();
  assert.equal(calls, 0);
});
