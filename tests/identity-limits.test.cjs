// Identity record limit (EpixChain MaxLinkedIdentitiesPerName), removing
// revoked identities, and the chain's identity errors in plain words.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ethers = require('../js/lib/ethers.umd.min.js');
const { h } = require('../js/lib/maquette.js');

const OWNER = '0x1111111111111111111111111111111111111111';
const STRANGER = '0x3333333333333333333333333333333333333333';
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

function load(context, files) {
  context.window = context;
  vm.createContext(context);
  for (const file of files) vm.runInContext(fs.readFileSync(path.join(__dirname, '../js', file), 'utf8'), context, { filename: file });
  return context;
}

function nodes(tree) {
  if (!tree || typeof tree !== 'object') return [];
  return [tree].concat((tree.children || []).flatMap(nodes));
}
function text(tree) { return nodes(tree).map(node => node.text || '').join(' '); }
function buttons(tree, label) { return nodes(tree).filter(node => node.vnodeSelector?.startsWith('button') && text(node).trim() === label); }

// A name page whose writes stop at the node pre-flight. Nothing is signed.
function namePage() {
  const simulations = [], commands = [];
  let signerCalls = 0;
  const context = load({
    ethers, h, URL, TextEncoder, Intl, Date, setTimeout, clearTimeout,
    Page: { render() {}, handleLinkClick() {}, auth_address: null, cmd: async (method, params) => { commands.push(method); return { commitment: '' }; } },
    Chain: {
      DEFAULT_TLD: 'epix',
      withRpc: async callback => callback({ call: async request => { simulations.push(request); throw new Error('Simulation stopped for test'); } })
    },
    Wallet: { address: OWNER, signer: async () => { signerCalls++; throw new Error('Signing is forbidden in this test'); } },
    Rest: { dns: async () => ({ ok: true, data: { records: [] } }), identities: async () => ({ identities: [] }) }
  }, ['utils/Bech32.js', 'utils/Format.js', 'utils/Text.js', 'wallet/TxErrors.js', 'wallet/XidContract.js', 'wallet/TxState.js', 'pages/NameDetailPage.js']);
  context.window = context;
  const page = new context.NameDetailPage();
  page.name = 'alice';
  page.tld = 'epix';
  page.owner = OWNER;
  page.identitiesLoading = false;
  page.resolveLoading = false;
  page.profileLoading = false;
  page.dns.loading = false;
  const addr = i => context.Bech32.evmToBech32('0x' + (i + 1).toString(16).padStart(40, '0'));
  const peer = (i, active, extra) => ({ address: addr(i), label: 'key' + i, addedAt: BigInt(100 + i), active, revokedAt: active ? 0n : 200n, revokedAtTime: active ? 0n : 1765195200n, ...extra });
  const fill = (count, revokedCount) => { page.identities = Array.from({ length: count }, (_, i) => peer(i, i >= revokedCount)); };
  const decode = request => context.XidContract.interface().parseTransaction({ data: request.data });
  return { c: context, page, linked: page.linked, simulations, commands, signerCalls: () => signerCalls, addr, peer, fill, decode };
}

test('the record limit and the label and address limits live in one place', () => {
  const { c } = namePage();
  assert.equal(c.XidContract.MAX_LINKED_IDENTITIES, 32);
  assert.equal(c.XidContract.MAX_IDENTITY_LABEL_BYTES, 64);
  assert.equal(c.XidContract.MAX_IDENTITY_ADDRESS_BYTES, 128);
  const source = fs.readFileSync(path.join(__dirname, '../js/wallet/XidContract.js'), 'utf8');
  assert.match(source, /MaxLinkedIdentitiesPerName/, 'the constant points at the chain constant');
  for (const file of ['js/pages/NameDetailPage.js', 'js/pages/AddPeerPage.js', 'js/wallet/TxErrors.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), /\b32\b/, file + ' must use the constant');
  }
});

test('the owner sees how many identity records the name holds', () => {
  const { c, page, linked, fill } = namePage();
  fill(3, 1);
  const owned = text(linked.render());
  assert.match(owned, /3 of 32\s+identity records/);
  assert.match(owned, /Active and revoked identities both count/);
  fill(32, 2);
  assert.match(text(linked.render()), /32 of 32\s+identity records/);
  assert.match(text(linked.render()), /Remove a revoked identity before you link a new one/);
  fill(32, 0);
  assert.match(text(linked.render()), /every identity is active. Revoke one, then remove it/);
  c.Wallet.address = STRANGER;
  assert.doesNotMatch(text(linked.render()), /of 32/, 'visitors do not see the owner count');
  page.identitiesLoading = true;
  c.Wallet.address = OWNER;
  assert.doesNotMatch(text(linked.render()), /of 32/, 'no count while the list is loading');
});

test('a full name blocks a new link before any node command or wallet prompt', async () => {
  const { linked, fill, simulations, commands, signerCalls, addr } = namePage();
  fill(32, 1);
  linked.adding = true;
  linked.identityAddress = addr(99);
  const form = linked.render();
  assert.match(text(form), /32 of 32 identity records, the most it can hold. Remove a revoked identity to free a slot/);
  assert.equal(buttons(form, 'Link Identity')[0].properties.disabled, true);
  assert.equal(buttons(form, 'Show revoked identities').length, 1);
  await linked.handleLink();
  assert.deepEqual(simulations, []);
  assert.deepEqual(commands, []);
  assert.equal(signerCalls(), 0);
  assert.match(linked.linkError, /Remove a revoked identity/);
});

test('when every record is active, the message says to revoke one and then remove it', async () => {
  const { linked, fill, simulations, addr } = namePage();
  fill(32, 0);
  linked.adding = true;
  linked.identityAddress = addr(99);
  const form = linked.render();
  assert.match(text(form), /all of them are active. Revoke one you no longer use, then remove it to free a slot/);
  assert.equal(buttons(form, 'Show revoked identities').length, 0, 'nothing to show when none are revoked');
  await linked.handleLink();
  assert.equal(simulations.length, 0);
});

test('an address the full name already lists can still be linked again', async () => {
  const { c, linked, fill, simulations, addr, decode } = namePage();
  fill(32, 1);
  linked.identityAddress = addr(0); // revoked: linking turns it back on
  linked.identityLabel = 'laptop';
  await linked.handleLink(); await flush();
  assert.equal(simulations.length, 1, 'reaches the node pre-flight');
  const call = decode(simulations[0]);
  assert.equal(call.name, 'linkIdentity');
  assert.deepEqual([...call.args].slice(0, 4), ['alice', 'epix', addr(0), 'laptop']);
  fill(31, 0);
  assert.equal(c.XidContract.linkLimitError(linked.page.identities, addr(99)), '', 'below the limit nothing is blocked');
});

test('labels and addresses over the chain limits are caught before the wallet', async () => {
  const { linked, fill, simulations, addr } = namePage();
  fill(1, 0);
  linked.identityAddress = addr(5);
  linked.identityLabel = 'é'.repeat(33);
  assert.match(text(linked.renderForm()), /label is too long. Use up to 64 bytes/);
  await linked.handleLink();
  linked.identityLabel = 'x'.repeat(64);
  linked.identityAddress = 'a'.repeat(129);
  assert.match(text(linked.renderForm()), /address is too long. It can be up to 128 bytes/);
  await linked.handleLink();
  assert.equal(simulations.length, 0);
});

test('revoked identities show the revoke date and a Remove button for the owner', () => {
  const { c, page, linked, peer } = namePage();
  page.identities = [peer(0, true), peer(1, false), peer(2, false, { revokedAtTime: 0n, revokedAt: 4321n })];
  const tree = linked.render();
  const items = nodes(tree).filter(node => node.vnodeSelector === 'div.identity-item');
  assert.equal(items.length, 3);
  assert.equal(buttons(items[0], 'Remove').length, 0, 'an active identity cannot be removed');
  assert.equal(buttons(items[0], 'Revoke').length, 1);
  assert.equal(buttons(items[1], 'Remove').length, 1);
  assert.equal(buttons(items[1], 'Remove')[0].properties.id, 'identity-remove-first');
  assert.match(text(items[1]), /Revoked [A-Z][a-z]{2} \d{1,2}, 2025/);
  assert.match(text(items[2]), /Revoked block #4,321/, 'older records without a time show the block');
  c.Wallet.address = STRANGER;
  assert.equal(buttons(linked.render(), 'Remove').length, 0, 'only the owner can remove');
});

test('Remove asks for confirmation in plain words, and Keep it sends nothing', () => {
  const { page, linked, peer, simulations } = namePage();
  page.identities = [peer(0, true), peer(1, false)];
  linked.handleRemoveClick({ currentTarget: { getAttribute: () => peer(1, false).address } });
  const shown = text(linked.render());
  assert.match(shown, /Remove this revoked identity\?/);
  assert.match(shown, /frees one of the 32 identity records on alice.epix/);
  assert.match(shown, /Content this key signed before it was revoked will no longer show as signed by alice.epix/);
  assert.match(shown, /can still only be linked to alice.epix again, never to another name/);
  assert.doesNotMatch(shown, /\u2014/, 'no em dashes');
  assert.equal(simulations.length, 0, 'opening the confirmation sends nothing');
  linked.handleRemoveCancel();
  assert.equal(linked.confirmRemove, '');
  assert.doesNotMatch(text(linked.render()), /Remove this revoked identity/);
  assert.equal(simulations.length, 0);
});

test('confirming Remove calls removeIdentity with the name, tld and address', async () => {
  const { page, linked, peer, simulations, signerCalls, decode } = namePage();
  page.identities = [peer(0, true), peer(1, false)];
  linked.handleRemoveClick({ currentTarget: { getAttribute: () => peer(1, false).address } });
  linked.handleRemoveConfirm(); await flush();
  assert.equal(simulations.length, 1);
  const call = decode(simulations[0]);
  assert.equal(call.name, 'removeIdentity');
  assert.deepEqual([...call.args], ['alice', 'epix', peer(1, false).address]);
  assert.equal(signerCalls(), 0, 'a failed pre-flight never reaches the wallet');
  assert.match(text(linked.render()), /Simulation stopped for test/);
});

test('a confirmed removal reloads the list and says the slot is free', async () => {
  const { c, page, linked, peer } = namePage();
  page.identities = [peer(0, true), peer(1, false)];
  const writes = [];
  let reloads = 0;
  c.XidContract.write = async (fn, args, onStatus) => { writes.push({ fn, args }); onStatus('confirming', '0x' + '7'.repeat(64)); onStatus('success', '0x' + '7'.repeat(64)); return { status: 1 }; };
  c.Rest.cosmosTxHash = async () => null;
  c.Chain.evmTxUrl = hash => 'https://scan.example/tx/' + hash;
  page.loadIdentities = () => { reloads++; page.identities = [peer(0, true)]; };
  linked.handleRemoveClick({ currentTarget: { getAttribute: () => peer(1, false).address } });
  linked.handleRemoveConfirm(); await flush();
  assert.deepEqual(writes.map(w => w.fn), ['removeIdentity']);
  assert.equal(reloads, 1);
  assert.equal(linked.confirmRemove, '');
  assert.match(text(linked.render()), /Identity removed. Its slot is free./);
});

test('an active identity is never sent to removeIdentity', async () => {
  const { page, linked, peer, simulations } = namePage();
  page.identities = [peer(0, true)];
  linked.confirmRemove = peer(0, true).address;
  linked.handleRemoveConfirm(); await flush();
  assert.equal(simulations.length, 0);
});

test('XidContract.removeIdentity uses the same shape as unlinkIdentity', async () => {
  const { c, simulations, decode } = namePage();
  const iface = c.XidContract.interface();
  const remove = iface.getFunction('removeIdentity'), unlink = iface.getFunction('unlinkIdentity');
  assert.deepEqual(remove.inputs.map(p => p.type + ' ' + p.name), unlink.inputs.map(p => p.type + ' ' + p.name));
  assert.deepEqual(remove.outputs.map(p => p.type + ' ' + p.name), ['bool success']);
  assert.equal(remove.stateMutability, 'nonpayable');
  assert.ok(iface.getEvent('IdentityRemoved'));
  await assert.rejects(c.XidContract.removeIdentity('alice', 'epix', 'epix1abc'), /Simulation stopped/);
  assert.deepEqual([...decode(simulations[0]).args], ['alice', 'epix', 'epix1abc']);
});

// The link wizard (AddPeerPage) reads the list itself before linking.
function wizard(rows) {
  const writes = [], commands = [];
  const context = {
    console, Map, Promise, URL, TextEncoder, ethers,
    setTimeout, clearTimeout,
    Page: { render() {}, isEmbedded: true, nameUrl: (tld, name) => '?Name/' + tld + '/' + name, cmd: async method => { commands.push(method); return null; } },
    Wallet: { loadBalance: async () => null, renderHelp: () => ({}), address: OWNER, isConnected() { return !!this.address; }, renderButton() { return {}; } },
    Chain: { DEFAULT_TLD: 'epix' },
    Rest: { namesAll: async () => ({ names: [{ name: 'alice', tld: 'epix' }], total: 1 }), identities: async () => ({ identities: [] }) },
    Format: { ether: String, epix: String },
    Icons: new Proxy({}, { get: () => () => ({}) }),
    h
  };
  context.window = context;
  context.TxState = class {
    constructor() { this.status = 'idle'; this.errorText = ''; }
    get isBusy() { return this.status === 'pending'; }
    get isSuccess() { return false; }
    get isPending() { return this.status === 'pending'; }
    get isConfirming() { return false; }
    run(fn, args) { writes.push({ fn, args }); this.status = 'pending'; }
  };
  load(context, ['utils/Text.js', 'utils/Bech32.js', 'wallet/XidContract.js', 'wallet/RegistrationCost.js', 'RegistrationCard.js', 'pages/AddPeerPage.js']);
  const peer = context.Bech32.evmToBech32('0x2222222222222222222222222222222222222222');
  const list = rows(context, peer);
  context.XidContract.read = async fn => fn === 'getLinkedIdentities'
    ? [list.map(r => r.address), list.map(() => 'k'), list.map(() => 1n), list.map(r => r.active), list.map(() => 0n), list.map(() => 0n)]
    : ['', ''];
  const page = new context.AddPeerPage();
  page.enter(peer, '/epix1talk58lw26c0cyrtuu8axptne2p6zf33s7xxwu/');
  page.selectedName = 'alice'; page.selectedTld = 'epix'; page.selectionConfirmed = true;
  return { page, writes, commands, peer };
}
const others = (c, count, revoked) => Array.from({ length: count }, (_, i) => ({ address: c.Bech32.evmToBech32('0x' + (i + 10).toString(16).padStart(40, '0')), active: i >= revoked }));

test('the wizard stops at a full name before the wallet, and links to the name page', async () => {
  const { page, writes, commands } = wizard((c) => others(c, 32, 3));
  await flush();
  await page.handleLink(); await flush();
  assert.equal(writes.length, 0, 'no wallet prompt');
  assert.ok(!commands.includes('identityRlnCommitment'), 'stops before asking the node');
  assert.equal(page.linkFull, true);
  assert.match(page.linkError, /Remove a revoked identity to free a slot/);
  const tree = page.renderLink();
  const link = nodes(tree).find(node => node.vnodeSelector === 'a.text-link');
  assert.equal(link.properties.href, '?Name/epix/alice');
  assert.match(text(link), /Manage identities for alice.epix/);
  assert.equal(buttons(tree, 'Check again').length, 1);
  page.handleChange();
  assert.equal(page.linkFull, false);
});

test('the wizard says to revoke and remove when every record is active', async () => {
  const { page, writes } = wizard((c) => others(c, 32, 0));
  await flush();
  await page.handleLink(); await flush();
  assert.equal(writes.length, 0);
  assert.match(page.linkError, /Revoke one you no longer use, then remove it/);
});

test('the wizard can turn a revoked identity back on at the limit', async () => {
  const { page, writes, peer } = wizard((c, p) => others(c, 31, 1).concat([{ address: p, active: false }]));
  await flush();
  await page.handleLink(); await flush();
  assert.equal(page.linkFull, false);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].fn, 'linkIdentity');
  assert.equal(writes[0].args[2], peer);
});

function errors(withContract) {
  const context = { ethers, Intl };
  context.window = context;
  return load(context, withContract ? ['wallet/TxErrors.js', 'wallet/XidContract.js'] : ['wallet/TxErrors.js']).TxErrors;
}

test('the four chain identity errors read as plain messages', () => {
  const TxErrors = errors(true);
  const cases = [
    [{ code: 'CALL_EXCEPTION', reason: 'too many linked identities: alice.epix has 32 identity records (max 32); remove a revoked identity first' },
      'This name already has the most identity records it can hold (32). Remove a revoked identity to free a slot, then try again.'],
    [new Error('execution reverted: identity is not revoked: epix1abc is still active'),
      'Only a revoked identity can be removed. Revoke it first, then remove it.'],
    [{ code: 'UNKNOWN_ERROR', error: { message: 'execution reverted: invalid identity: identity label is too long (max 64 bytes)' } },
      'The label is too long. Use up to 64 bytes.'],
    [{ shortMessage: 'transaction failed', info: { error: { message: 'identity address is too long (max 128 bytes): invalid identity' } } },
      'The identity address is too long. It can be up to 128 bytes.']
  ];
  for (const [error, expected] of cases) assert.equal(TxErrors.friendly(error), expected);
  // The raw chain text stays available under Technical details.
  assert.match(TxErrors.extract(cases[0][0]), /too many linked identities/);
});

test('identity error messages still read well without the contract loaded', () => {
  const TxErrors = errors(false);
  assert.equal(TxErrors.friendly({ reason: 'too many linked identities' }), 'This name already has the most identity records it can hold. Remove a revoked identity to free a slot, then try again.');
  assert.equal(TxErrors.friendly({ reason: 'identity label is too long' }), 'The label is too long.');
  assert.equal(TxErrors.friendly({ code: 'ACTION_REJECTED', reason: 'too many linked identities' }), 'You cancelled the wallet request. Nothing was submitted.');
});
