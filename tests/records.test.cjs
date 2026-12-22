const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ethers = require('../js/lib/ethers.umd.min.js');
const { h } = require('../js/lib/maquette.js');

const OWNER = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const EPIXNET = 65280;
const { LEGACY_XITE, HYBRID_XITE } = require('./xite-addresses.cjs');

function setup(options = {}) {
  const simulations = [];
  let signerCalls = 0;
  const context = {
    ethers, h, URL, TextEncoder, Intl, Date, setTimeout, clearTimeout,
    Page: { render() {}, handleLinkClick() {}, auth_address: null },
    Chain: {
      DEFAULT_TLD: 'epix',
      withRpc: async callback => callback({ call: async request => {
        // The identity list linking reads to decide whether a signature is
        // needed. It is a view call, not the write's pre-flight.
        const read = context.XidContract.interface().parseTransaction({ data: request.data });
        if (read && read.name === 'getNameCommit') return context.XidContract.interface().encodeFunctionResult('getNameCommit', [0n, 0n, 0n]);
        if (read && read.name === 'getLinkedIdentities') {
          return context.XidContract.interface().encodeFunctionResult('getLinkedIdentities', context.chainLinked || [[], [], [], [], [], []]);
        }
        simulations.push(request);
        if (options.simulate) return options.simulate(request);
        // This suite ends at the real ABI/preflight boundary. Nothing is sent.
        throw new Error('Simulation stopped for test');
      } })
    },
    Wallet: { address: OWNER, signer: async () => { signerCalls++; throw new Error('Signing is forbidden in this test'); } },
    Rest: {
      dns: options.dns || (async () => ({ ok: true, data: { records: [] } })),
      get: async () => ({ ok: true, data: { default_node_info: { network: 'epix_1916-1' } } })
    }
  };
  context.window = context;
  vm.createContext(context);
  for (const file of ['utils/Bech32.js', 'utils/Format.js', 'utils/Text.js', 'wallet/TxErrors.js', 'wallet/XidContract.js', 'wallet/TxState.js', 'pages/NameDetailPage.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js', file), 'utf8'), context, { filename: file });
  }
  const page = new context.NameDetailPage();
  page.name = 'alice';
  page.tld = 'epix';
  page.owner = OWNER;
  page.dns.loading = false;
  let pending;
  const run = page.dns.setTx.run.bind(page.dns.setTx);
  page.dns.setTx.run = (...args) => { pending = run(...args); return pending; };
  return {
    c: context, page, dns: page.dns, simulations,
    address: context.Bech32.evmToBech32(OTHER),
    pending: () => pending,
    signerCalls: () => signerCalls
  };
}

function nodes(tree) {
  if (!tree || typeof tree !== 'object') return [];
  return [tree].concat((tree.children || []).flatMap(nodes));
}

function text(tree) { return nodes(tree).map(node => node.text || '').join(' '); }

function byId(tree, id) { return nodes(tree).find(node => node.properties?.id === id); }

test('wallet initialization does not query DNS before a name page has been opened', async () => {
  const requests = [];
  const { c } = setup({ dns: async (tld, name) => {
    requests.push(`/xid/v1/dns/${tld}/${name}`);
    return { ok: false, data: null };
  } });
  const page = new c.NameDetailPage();
  c.XidContract.read = async (method, args) => { requests.push([method, args]); return ['', '']; };
  c.Wallet.address = null;
  page.onWalletChanged();
  c.Wallet.address = OWNER;
  page.onWalletChanged();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, []);
  assert.equal(page.dns.error, '');
});

for (const [address, other] of [[LEGACY_XITE, HYBRID_XITE], [HYBRID_XITE, LEGACY_XITE]]) {
  test(`EpixNet records normalize ${address.length}-character addresses and prefer native hosts over page paths`, () => {
    const { c } = setup();
    for (const input of [
      address,
      ` ${address} `,
      `http://127.0.0.1:43110/${address}/index.html?view=1#title`,
      `https://gateway.example/${address}/`,
      `https://gateway.example/%20${address}%20/`,
      `/${address}/page.html`,
      `https://${address}.epix/`,
      `https://${address}.content.epix/${other}/`,
      `http://${address.length === 43 ? 'epix-' : ''}${address}.localhost:42222/${other}/`,
      `http://${address}.epix/page.html?view=1#title`,
      `https://${address}/${other}/`,
      `https://${address}.epix/${other}/`,
      `epix://${address}/page.html`,
      `epix://${address}.epix/${other}/`
    ]) {
      assert.equal(c.XidContract.xiteAddress(input), address, input);
      const result = c.XidContract.recordValue(EPIXNET, input);
      assert.equal(result.error, '', input);
      assert.equal(result.value, address, input);
    }
  });

  test(`replacing a ${other.length}-character destination previews and simulates the full ${address.length}-character address`, async () => {
    const { c, dns, simulations, pending, signerCalls } = setup();
    dns.records = [{ record_type: '65280', value: other, ttl: '7200' }];
    dns.handleEditClick({ currentTarget: { getAttribute: () => '65280' } });
    assert.equal(dns.recordValue, other);
    dns.handleValueInput({ target: { value: `https://${address}.epix/${other}/` } });
    const form = dns.renderForm();
    const preview = nodes(form).find(node => node.vnodeSelector === 'div.record-preview');
    assert.equal(text(nodes(preview).find(node => node.vnodeSelector === 'span.mono')), address);
    assert.equal(byId(form, 'dns-value').properties['aria-invalid'], 'false');
    const save = nodes(form).find(node => node.vnodeSelector.startsWith('button') && text(node) === 'Save xite address');
    assert.equal(save.properties.disabled, false);
    save.properties.onclick();
    await pending();
    assert.equal(simulations.length, 1);
    const args = c.XidContract.interface().decodeFunctionData('setDNSRecord', simulations[0].data);
    assert.deepEqual(Array.from(args), ['alice', 'epix', 65280n, address, 7200n]);
    assert.equal(signerCalls(), 0);
  });
}

test('EpixNet records reject checksum failures, EVM addresses and unsupported URL schemes', () => {
  const { c, address } = setup();
  const badChecksum = address.slice(0, -1) + (address.endsWith('q') ? 'p' : 'q');
  const wrongPrefix = c.Bech32.encode('cosmos', new Uint8Array(20));
  const badHybrid = HYBRID_XITE.slice(0, -1) + 'q';
  for (const input of [
    '', OWNER, badChecksum, badHybrid, wrongPrefix, HYBRID_XITE.toUpperCase(),
    c.Bech32.encode('epix', new Uint8Array(32)), // 32 bytes with the legacy checksum
    'epix1qyqszqgpqyqszqgpqyqszqgpqyqszqgpjyl809', // Bech32m, 20 bytes
    'epix1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqykm3mrl', // Bech32m, 31 bytes
    'epix18c9p9yndy6yrnjweq98t7yv7629xvauesc08vg9uykh7eye4adz3d79wfp', // Valid Bech32m checksum, nonzero padding
    `https://gateway.example/${badChecksum}/`,
    `https://gateway.example/${badHybrid}/`,
    `https://${badHybrid}.epix/${address}/`,
    `http://${badHybrid}.localhost:42222/${address}/`,
    `http://epix-${HYBRID_XITE}.localhost:42222/${address}/`,
    `http://${LEGACY_XITE}.localhost:42222/${address}/`,
    `https://${badHybrid}.content.epix/${address}/`,
    `ftp://gateway.example/${address}`, `javascript:${address}`
  ]) {
    assert.equal(c.XidContract.xiteAddress(input), null, input);
    assert.match(c.XidContract.recordValue(EPIXNET, input).error, /valid epix1/);
  }
});

test('invalid native hosts cannot fall back to an unrelated address in their page path', () => {
  const { c, address } = setup();
  const badChecksum = address.slice(0, -1) + (address.endsWith('q') ? 'p' : 'q');
  for (const input of [
    `https://${badChecksum}.epix/${address}/`,
    `https://${badChecksum}/${address}/`,
    `https://alice.epix/${address}/`,
    `epix://${badChecksum}/${address}/`,
    `epix://gateway.example/${address}/`
  ]) {
    assert.equal(c.XidContract.xiteAddress(input), null, input);
    assert.ok(c.XidContract.recordValue(EPIXNET, input).error, input);
  }
});

test('record validation preserves exact TXT data and enforces byte and IP limits', () => {
  const { c } = setup();
  assert.equal(c.XidContract.recordValue(16, ' verification=abc ').value, ' verification=abc ');
  assert.equal(c.XidContract.recordValue(16, 'é'.repeat(512)).error, '');
  assert.match(c.XidContract.recordValue(16, 'é'.repeat(513)).error, /1,024 bytes/);
  assert.match(c.XidContract.recordValue(16, '   ').error, /Enter a value/);
  assert.equal(c.XidContract.recordValue(1, ' 93.184.216.34 ').value, '93.184.216.34');
  for (const input of ['256.0.0.1', '1.2.3', 'https://1.2.3.4']) assert.ok(c.XidContract.recordValue(1, input).error, input);
  assert.equal(c.XidContract.recordValue(28, '2001:db8::1').error, '');
  assert.ok(c.XidContract.recordValue(28, '2001:::invalid').error);
});

test('TTL accepts the default or inclusive chain bounds without silently clamping', () => {
  const { c } = setup();
  for (const value of ['0', '60', '3600', '604800', 0, 60, 604800]) assert.equal(c.XidContract.recordTtlError(value), '', String(value));
  for (const value of ['', ' ', '-1', '1', '59', '604801', '60.5', 'Infinity', 'not a number']) assert.match(c.XidContract.recordTtlError(value), /60 to 604800/, String(value));
});

test('the editor opens with EpixNet first, associated labels and contextual guidance', () => {
  const { c, dns } = setup();
  assert.equal(c.XidContract.DNS_RECORD_TYPES[0].type, EPIXNET);
  dns.handleToggle();
  assert.equal(dns.showAdd, true);
  assert.equal(dns.recordType, EPIXNET);
  const form = dns.renderForm();
  const select = byId(form, 'dns-type');
  assert.equal(select.properties.value, String(EPIXNET));
  assert.match(text(select.children[0]), /EpixNet xite/);
  for (const id of ['dns-type', 'dns-value', 'dns-ttl']) {
    assert.ok(byId(form, id));
    assert.ok(nodes(form).some(node => node.vnodeSelector === 'label.field' && node.properties.for === id));
  }
  assert.match(text(form), /Copy its epix1/);
  assert.match(text(byId(form, 'dns-value-help')), /43-character.*63-character/);
  assert.match(text(form), /wallet address and linked login identity have different roles/);
  assert.equal(byId(form, 'dns-value').properties['aria-describedby'], 'dns-value-help dns-value-error');
  const save = nodes(form).find(node => node.vnodeSelector.startsWith('button') && text(node) === 'Save xite address');
  assert.equal(save.properties.disabled, true);
});

test('editing an existing type preloads its value and explains replacement', () => {
  const { dns, address } = setup();
  dns.records = [
    { record_type: '65280', value: address, ttl: '7200' },
    { record_type: 16, value: 'verification=keep-this', ttl: '60' }
  ];
  dns.handleToggle();
  assert.equal(dns.recordValue, address);
  assert.equal(dns.recordTTL, '7200');
  assert.match(text(dns.renderForm()), /Saving replaces the existing EPIXNET value/);
  assert.match(text(dns.renderForm()), /one record per type/);
  dns.handleEditClick({ currentTarget: { getAttribute: () => '16' } });
  assert.equal(dns.recordType, 16);
  assert.equal(dns.recordValue, 'verification=keep-this');
  assert.equal(dns.recordTTL, '60');
  assert.match(text(dns.renderForm()), /Update record/);
  dns.handleTypeChange({ target: { value: '1' } });
  assert.equal(dns.recordValue, '');
  assert.equal(dns.recordTTL, '3600');
});

test('saving a xite URL simulates the correct ABI payload with the plain address', async () => {
  const { c, dns, address, simulations, pending, signerCalls } = setup();
  dns.showAdd = true;
  dns.recordValue = `http://127.0.0.1:43110/${address}/index.html?wrapper=False`;
  dns.recordTTL = '3600';
  assert.equal(dns.handleAdd(), false);
  await pending();
  assert.equal(simulations.length, 1);
  assert.equal(simulations[0].to, c.XidContract.ADDRESS);
  assert.equal(simulations[0].from, OWNER);
  const args = c.XidContract.interface().decodeFunctionData('setDNSRecord', simulations[0].data);
  assert.deepEqual(Array.from(args), ['alice', 'epix', 65280n, address, 3600n]);
  assert.equal(signerCalls(), 0);
});

test('invalid input, unavailable records, or lost ownership never reach a simulation', () => {
  const { page, dns, address, simulations, signerCalls } = setup();
  const cases = [
    () => { dns.recordValue = OWNER; },
    () => { dns.recordValue = HYBRID_XITE.slice(0, -1) + 'q'; },
    () => { dns.recordTTL = '59'; },
    () => { dns.recordTTL = '604801'; },
    () => { dns.recordTTL = ''; },
    () => { dns.recordType = 1; dns.recordValue = '999.1.2.3'; },
    () => { dns.loading = true; },
    () => { dns.error = 'Failed to load'; },
    () => { dns.setTx.status = 'simulating'; },
    () => { page.owner = OTHER; }
  ];
  for (const change of cases) {
    dns.recordType = EPIXNET;
    dns.recordValue = address;
    dns.recordTTL = '3600';
    dns.loading = false;
    dns.error = '';
    dns.setTx.reset();
    page.owner = OWNER;
    change();
    assert.equal(dns.handleAdd(), false);
  }
  assert.equal(simulations.length, 0);
  assert.equal(signerCalls(), 0);
});

test('chain validation errors stay visible without a transaction hash or wallet prompt', async () => {
  const reason = 'DNS record rejected by the chain';
  const revert = '0x08c379a0' + ethers.AbiCoder.defaultAbiCoder().encode(['string'], [reason]).slice(2);
  const { dns, address, pending, signerCalls } = setup({ simulate: async () => {
    throw { shortMessage: 'missing revert data', info: { error: { data: revert } } };
  } });
  dns.showAdd = true;
  dns.recordValue = address;
  dns.handleAdd();
  await pending();
  assert.equal(dns.setTx.status, 'error');
  assert.equal(dns.setTx.hash, null);
  assert.equal(dns.setTx.errorText, reason);
  assert.match(text(dns.render()), new RegExp(reason));
  assert.equal(dns.recordValue, address);
  assert.equal(dns.showAdd, true);
  assert.equal(signerCalls(), 0);
});

test('saving and deleting records cannot overlap while either transaction is pending', () => {
  const { dns, address, simulations, signerCalls } = setup();
  dns.showAdd = true;
  dns.recordValue = address;
  dns.recordTTL = '3600';
  dns.delTx.status = 'confirming';
  assert.equal(dns.handleAdd(), false);
  const save = nodes(dns.renderForm()).find(node => node.vnodeSelector.startsWith('button') && text(node) === 'Save xite address');
  assert.equal(save.properties.disabled, true);

  dns.delTx.reset();
  dns.setTx.status = 'pending';
  assert.equal(dns.del(EPIXNET), false);
  assert.equal(dns.delTx.status, 'idle');
  assert.equal(simulations.length, 0);
  assert.equal(signerCalls(), 0);
});

test('records load errors show a retry rather than an empty-state success', async () => {
  let calls = 0;
  const { dns, address } = setup({ dns: async (tld, name) => {
    assert.equal(tld, 'epix');
    assert.equal(name, 'alice');
    calls++;
    return calls === 1 ? { ok: false, status: 503 } : { ok: true, data: { records: [{ record_type: EPIXNET, value: address, ttl: '3600' }] } };
  } });
  await dns.fetchRecords();
  assert.match(dns.error, /Could not load records/);
  const failed = dns.render();
  assert.doesNotMatch(text(failed), /No xite destination or other records yet/);
  const retry = nodes(failed).find(node => node.vnodeSelector.startsWith('button') && text(node) === 'Retry');
  assert.ok(retry);
  await retry.properties.onclick();
  assert.equal(dns.error, '');
  assert.equal(dns.records.length, 1);
  assert.match(text(dns.render()), new RegExp(address));
});

test('wallet changes clear the editor and ignore late transaction status and success callbacks', async () => {
  let finishOldWrite, notifyOldWrite, reads = 0;
  const oldWrite = new Promise(resolve => { finishOldWrite = resolve; });
  const { c, page, dns, address, pending } = setup({ dns: async () => {
    reads++;
    return { ok: true, data: { records: [{ record_type: 16, value: 'current-record', ttl: '3600' }] } };
  } });
  c.XidContract.read = async () => ['', ''];
  c.XidContract.write = (fn, args, notify) => { notifyOldWrite = notify; return oldWrite; };
  dns.showAdd = true;
  dns.recordValue = address;
  dns.handleAdd();
  assert.equal(dns.setTx.isBusy, true);
  c.Wallet.address = OTHER;
  page.onWalletChanged();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(dns.showAdd, false);
  assert.equal(dns.recordValue, '');
  assert.equal(dns.setTx.status, 'idle');
  assert.equal(dns.setTx.hash, null);
  assert.equal(reads, 1);

  notifyOldWrite('success', '0x' + 'ab'.repeat(32));
  finishOldWrite({ status: 1 });
  await pending();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(dns.setTx.status, 'idle');
  assert.equal(dns.setTx.hash, null);
  assert.equal(dns.records[0].value, 'current-record');
  assert.equal(reads, 1, 'the old success callback must not refresh records in the new account state');
});

// --- Linking carries the RLN commitment ----------------------------------

const COMMITMENT = 'ab'.repeat(32);
const LINK = new ethers.Interface(['function linkIdentity(string name, string tld, string identityAddress, string label, string rlnCommitment, bytes identitySignature)']);
const PROOF = '0x' + '07'.repeat(65);

async function settle() { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); }

function linkSetup({ nodeCommitment, chainCommitment, linked, restFails } = {}) {
  const ctx = setup();
  const { c, page, address } = ctx;
  c.Page.cmd = async method => method === 'identityRlnCommitment'
    ? (nodeCommitment ? { commitment: nodeCommitment } : { error: 'this node does not hold that identity' })
    : method === 'identityLinkProof' ? { signature: Buffer.from(PROOF.slice(2), 'hex').toString('base64') } : null;
  c.Rest.identities = async () => {
    if (restFails) throw new Error('REST down');
    return { identities: [{ address, active: true, rln_commitment: chainCommitment || '' }] };
  };
  page.identities = linked ? [{ address, active: true }] : [];
  c.chainLinked = linked ? [[address], ['laptop'], [1n], [true], [0n], [0n]] : [[], [], [], [], [], []];
  page.linked.identityAddress = address;
  page.linked.identityLabel = 'laptop';
  return ctx;
}

function sentLink(simulations) {
  const data = simulations.at(-1).data;
  assert.equal(data.slice(0, 10), LINK.getFunction('linkIdentity').selector, 'the six-argument selector the chain expects');
  return [...LINK.decodeFunctionData('linkIdentity', data)];
}

test('a hand link of an identity this node holds carries its commitment', async () => {
  const { page, address, simulations } = linkSetup({ nodeCommitment: COMMITMENT });
  await page.linked.handleLink(); await settle();
  assert.deepEqual(sentLink(simulations), ['alice', 'epix', address, 'laptop', COMMITMENT, PROOF]);
});

test('relinking an identity keeps the commitment already on chain', async () => {
  const { page, address, simulations } = linkSetup({ linked: true, chainCommitment: COMMITMENT });
  await page.linked.handleLink(); await settle();
  // Active on the name: the chain needs no new signature for a re-link.
  assert.deepEqual(sentLink(simulations), ['alice', 'epix', address, 'laptop', COMMITMENT, '0x']);
});

test('a new identity this node does not hold links without a commitment', async () => {
  const { page, address, simulations } = linkSetup();
  await page.linked.handleLink(); await settle();
  assert.deepEqual(sentLink(simulations), ['alice', 'epix', address, 'laptop', '', PROOF]);
});

test('relinking refuses when the chain cannot say which commitment to keep', async () => {
  const { page, simulations } = linkSetup({ linked: true, restFails: true });
  await page.linked.handleLink(); await settle();
  assert.equal(simulations.length, 0);
  assert.match(page.linked.linkError, /mail membership/);
  assert.match(text(page.linked.renderForm()), /Try again when the chain is reachable/);
});
