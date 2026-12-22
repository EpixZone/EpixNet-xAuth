const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { HYBRID_XITE } = require('./xite-addresses.cjs');

function client() {
  const calls = [];
  const c = {
    Chain: { DEFAULT_TLD: 'epix', restUrls: ['https://node.example/'] },
    async fetch(url) {
      calls.push(url);
      const status = c.status || 200;
      return { status, ok: status === 200, json: async () => c.data };
    }
  };
  c.window = c;
  vm.createContext(c);
  for (const file of ['Text', 'Bech32', 'Rest', 'XidDirectory']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/utils', file + '.js'), 'utf8'), c);
  }
  return { c, calls, directory: new c.XidDirectory() };
}

const page = (domains, next_key = null) => ({ domains, pagination: { next_key } });
const domain = (name, fields = {}) => ({
  record: { name, tld: 'epix' }, profile: null, identities: [], dns_records: [], ...fields
});
const labels = directory => Array.from(directory.names, entry => entry.name);

test('requests ten registrations per page and keeps each .epix name once', async () => {
  const { c, calls, directory } = client();
  c.data = page([domain('a-1'), { record: { name: 'other', tld: 'test' } }], 'abc+/w==');
  await directory.loadNext();
  assert.deepEqual(labels(directory), ['a-1']);
  assert.equal(directory.complete, false);

  c.data = page([domain('a-1'), domain('bob'), domain('bob')]);
  await directory.loadNext();
  assert.deepEqual(labels(directory), ['a-1', 'bob']);
  assert.equal(directory.complete, true);
  await directory.loadNext();
  const url = 'https://node.example/xid/v1/state_snapshot?pagination.limit=10';
  assert.deepEqual(calls, [url, url + '&pagination.key=abc%2B%2Fw%3D%3D']);
});

test('preserves registration heights and identifies profiles, active identities and xites', async () => {
  const { c, directory } = client();
  const address = c.Bech32.encode('epix', new Uint8Array(20));
  const dns = (value, record_type = 65280) => ({ record_type, value });
  c.data = page([
    domain('alice', {
      record: { name: 'alice', tld: 'epix', owner: address, registered_at: '9007199254740993' },
      profile: { bio: 'Hello' },
      identities: [{ active: true }, { active: false }, { active: true }],
      dns_records: [dns('other', 16), dns(' ' + address + ' ')]
    }),
    domain('bob', { profile: { avatar: 'photo' }, dns_records: [dns(address, '65280')] }),
    domain('carol', { profile: { metadata: [{}] }, dns_records: [dns(address.slice(0, -1) + 'q')] }),
    domain('dan', { profile: { bio: '', avatar: '', metadata: [] }, dns_records: [dns(address, 16)] }),
    domain('eve', { identities: [{ active: false }] })
  ]);
  await directory.loadNext();
  assert.deepEqual(Array.from(directory.names, entry => ({ ...entry })), [
    { name: 'alice', block: 9007199254740993n, profile: true, identities: 2, xite: true },
    { name: 'bob', block: null, profile: true, identities: 0, xite: true },
    { name: 'carol', block: null, profile: true, identities: 0, xite: false },
    { name: 'dan', block: null, profile: false, identities: 0, xite: false },
    { name: 'eve', block: null, profile: false, identities: 0, xite: false }
  ]);
});

test('directory counts a hybrid xite only with a valid EPIXNET record', async () => {
  const { c, directory } = client();
  const record = (name, value, record_type = '65280') => domain(name, { dns_records: [{ record_type, value }] });
  c.data = page([
    record('alice', HYBRID_XITE),
    record('bob', HYBRID_XITE.slice(0, -1) + 'q'),
    record('carol', c.Bech32.encode('epix', new Uint8Array(32))),
    record('dan', HYBRID_XITE, 16),
    record('eve', [HYBRID_XITE])
  ]);
  await directory.loadNext();
  assert.deepEqual(Array.from(directory.names, entry => entry.xite), [true, false, false, false, false]);
});

test('rejects malformed pages without accepting partial results', async () => {
  const { c, directory } = client();
  for (const data of [null, {}, { domains: [] }, page({}), page([domain('a')], 42), page([{}]),
    ...['a/b', 'x'.repeat(65), 'alice.epix'].map(name => page([domain('alice'), domain(name)]))]) {
    c.data = data;
    await assert.rejects(directory.loadNext(), JSON.stringify(data));
    assert.deepEqual([...directory.names], []);
    assert.equal(directory.complete, false);
  }
});

test('HTTP failures and repeated cursors preserve names and allow retrying the same page', async () => {
  const { c, calls, directory } = client();
  c.data = page([domain('alice')], 'next');
  await directory.loadNext();
  c.status = 404;
  c.data = page([domain('bob')]);
  await assert.rejects(directory.loadNext());
  assert.deepEqual(labels(directory), ['alice']);
  assert.equal(directory.complete, false);

  c.status = 200;
  c.data = page([domain('bob')], 'next');
  await assert.rejects(directory.loadNext());
  assert.deepEqual(labels(directory), ['alice']);
  assert.equal(directory.complete, false);

  c.data = page([domain('bob')]);
  await directory.loadNext();
  assert.deepEqual(labels(directory), ['alice', 'bob']);
  assert.equal(directory.complete, true);
  assert.deepEqual(calls.slice(1), Array(3).fill(calls[0] + '&pagination.key=next'));
});
