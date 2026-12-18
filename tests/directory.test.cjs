const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function manifest(name, modified, extra = {}) {
  return { inner_path: name, modified, files: { 'data.json': {} }, ...extra };
}
function client(response, embedded = true, timers = { setTimeout, clearTimeout }) {
  const calls = [];
  const c = { ...timers, Page: {
    isEmbedded: embedded,
    async cmd(command, params) {
      calls.push({ command, params });
      return typeof response === 'function' ? response() : response;
    }
  } };
  c.window = c;
  vm.createContext(c);
  for (const file of ['Text', 'XidDirectory']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/utils', file + '.js'), 'utf8'), c);
  }
  return { directory: c.XidDirectory, calls };
}
const plain = value => JSON.parse(JSON.stringify(value));

test('keeps publication times in seconds for all .epix names across pages', async () => {
  const rows = Array.from({ length: 23 }, (_, i) => manifest('user-' + i + '.epix', 1700000000 + i));
  rows.push(manifest('user-0.other', 1700000050), manifest('other.test', 1700000060));
  const { directory, calls } = client(rows);
  const dates = await directory.updates();
  assert.equal(dates.size, 23);
  for (let i = 0; i < 23; i++) assert.equal(dates.get('user-' + i), 1700000000 + i);
  assert.deepEqual(plain(calls), [{ command: 'fileQuery', params: { dir_inner_path: 'data/users/*/content.json', query: '' } }]);
});

test('keeps the newest publication for a name across regenerated identity bundles', async () => {
  const rows = [manifest('alice.epix', 1700000000), manifest('bob.epix', 1700000001)];
  const { directory } = client(() => rows);
  assert.equal((await directory.updates()).get('alice'), 1700000000);
  rows.push(manifest('alice.epix', 1700000002, { files: { 'data-epix1device.json': {} } }));
  rows.push(manifest('alice.epix', 1700000001));
  const updated = await directory.updates();
  assert.equal(updated.size, 2);
  assert.equal(updated.get('alice'), 1700000002);
  assert.equal(updated.get('bob'), 1700000001);
});

test('ignores unrelated paths, invalid names or dates and manifests without user data', async () => {
  const rows = [null, {}, [],
    manifest('content.json', 1700000000, { files: {} }),
    manifest('data/users/alice.epix/content.json', 1700000000),
    manifest('../alice.epix', 1700000000),
    manifest('alice.epix/child', 1700000000),
    manifest('alice', 1700000000),
    manifest('Alice.epix', 1700000000),
    manifest('<script>.epix', 1700000000),
    manifest('-alice.epix', 1700000000),
    manifest('a'.repeat(65) + '.epix', 1700000000),
    ...[null, '1700000000', 0, -1, NaN, Infinity, 1e20].map(value => manifest('invalid.epix', value)),
    ...[null, [], {}, { 'other.json': {} }, { '../data.json': {} }].map(files => manifest('empty.epix', 1700000000, { files })),
    manifest('valid-name.epix', 1700000001)
  ];
  const { directory } = client(rows);
  assert.deepEqual(Object.fromEntries(await directory.updates()), { 'valid-name': 1700000001 });
});

test('empty local directories succeed while command errors and malformed replies reject', async () => {
  assert.equal((await client([]).directory.updates()).size, 0);
  for (const response of [null, {}, { error: 'unsupported command' }, 'bad']) {
    await assert.rejects(client(response).directory.updates(), /Could not read/);
  }
  await assert.rejects(client(() => { throw new Error('disconnected'); }).directory.updates(), /disconnected/);
});

test('standalone requests fail immediately without waiting for a wrapper', async () => {
  const { directory, calls } = client([], false);
  await assert.rejects(directory.updates(), /Open this xite in EpixNet/);
  assert.equal(calls.length, 0);
});

test('a lost wrapper reply times out, ignores a late result and permits a fresh query', async () => {
  let timeout, delay, resolveLost, calls = 0;
  const cleared = [];
  const { directory } = client(() => ++calls === 1 ? new Promise(resolve => { resolveLost = resolve; }) : [manifest('fresh.epix', 1700000002)], true, {
    setTimeout(callback, ms) { timeout = callback; delay = ms; return 1; },
    clearTimeout(id) { cleared.push(id); }
  });
  const request = directory.updates();
  const rejected = assert.rejects(request, /did not respond/);
  assert.equal(delay, 15000);
  timeout();
  await rejected;
  resolveLost([manifest('stale.epix', 1700000000)]);
  assert.deepEqual(Object.fromEntries(await directory.updates()), { fresh: 1700000002 });
  assert.deepEqual(cleared, [1, 1]);
});
