// The transfer form warns that a transfer revokes the name's linked
// identities (EpixChain v0.7.6 on) and asks the owner to confirm it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ethers = require('../js/lib/ethers.umd.min.js');
const { h } = require('../js/lib/maquette.js');

const OWNER = '0x1111111111111111111111111111111111111111';
const RECIPIENT = '0x3333333333333333333333333333333333333333';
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
function text(tree) { return nodes(tree).map(node => node.text || '').join(' ').replace(/\s+/g, ' ').trim(); }
function find(tree, selectorStart) { return nodes(tree).find(node => node.vnodeSelector?.startsWith(selectorStart)); }

// A name page whose writes stop at the node pre-flight. Nothing is signed.
function transferForm() {
  const simulations = [];
  const context = load({
    ethers, h, URL, TextEncoder, Intl, Date, setTimeout, clearTimeout,
    Page: { render() {}, handleLinkClick() {}, auth_address: null, cmd: async () => ({ commitment: '' }) },
    Chain: {
      DEFAULT_TLD: 'epix',
      evmTxUrl: hash => 'https://explorer.test/tx/' + hash,
      withRpc: async callback => callback({ call: async request => { simulations.push(request); throw new Error('Simulation stopped for test'); } })
    },
    Wallet: { address: OWNER, signer: async () => { throw new Error('Signing is forbidden in this test'); } },
    Rest: { dns: async () => ({ ok: true, data: { records: [] } }), identities: async () => ({ identities: [] }) }
  }, ['utils/Bech32.js', 'utils/Format.js', 'utils/Text.js', 'wallet/TxErrors.js', 'wallet/XidContract.js', 'wallet/TxState.js', 'pages/NameDetailPage.js']);
  const page = new context.NameDetailPage();
  page.name = 'alice';
  page.tld = 'epix';
  page.owner = OWNER;
  page.identitiesLoading = false;
  page.resolveLoading = false;
  page.profileLoading = false;
  page.dns.loading = false;
  const addr = i => context.Bech32.evmToBech32('0x' + (i + 1).toString(16).padStart(40, '0'));
  const peer = (i, active) => ({ address: addr(i), label: 'key' + i, addedAt: BigInt(100 + i), active, revokedAt: active ? 0n : 200n, revokedAtTime: active ? 0n : 1765195200n });
  const fill = (active, revoked) => { page.identities = Array.from({ length: active + revoked }, (_, i) => peer(i, i >= revoked)); };
  const transfer = page.transfer;
  transfer.expanded = true;
  transfer.recipient = RECIPIENT;
  const warning = () => find(transfer.render(), 'div.msg.msg-warn');
  const button = () => find(transfer.render(), 'button.btn.btn-danger');
  const tick = checked => find(transfer.render(), 'input')?.properties && nodes(transfer.render()).find(n => n.properties?.id === 'transfer-acknowledge').properties.onchange({ target: { checked } });
  const decode = request => context.XidContract.interface().parseTransaction({ data: request.data });
  return { page, transfer, fill, warning, button, tick, simulations, decode };
}

test('a name without active identities shows no warning and needs no confirmation', async () => {
  const { transfer, fill, warning, button, simulations, decode } = transferForm();
  fill(0, 2);
  assert.equal(warning(), undefined);
  assert.equal(button().properties.disabled, false);
  transfer.handleTransfer();
  await flush();
  assert.equal(simulations.length, 1);
  assert.equal(decode(simulations[0]).name, 'transferName');
});

test('the warning counts the active identities and says what the transfer does to them', () => {
  const { fill, warning } = transferForm();
  fill(3, 1);
  const words = text(warning());
  assert.match(words, /alice\.epix has 3 linked identities\. The transfer revokes all of them\./);
  assert.match(words, /can no longer sign as alice\.epix/);
  assert.match(words, /What they signed before the transfer stays valid/);
  assert.match(words, /new owner starts with no active identity and has to link again/);
  assert.match(words, /another wallet of your own/);
  assert.match(words, /I understand that the linked identities will be revoked/);
});

test('one active identity is worded in the singular', () => {
  const { fill, warning } = transferForm();
  fill(1, 0);
  assert.match(text(warning()), /alice\.epix has 1 linked identity\. The transfer revokes it\./);
});

test('the transfer is blocked until the owner ticks the box', async () => {
  const { transfer, fill, button, tick, simulations, decode } = transferForm();
  fill(2, 0);
  assert.equal(button().properties.disabled, true);
  transfer.handleTransfer();
  await flush();
  assert.equal(simulations.length, 0, 'nothing is sent without the confirmation');

  tick(true);
  assert.equal(button().properties.disabled, false);
  tick(false);
  assert.equal(button().properties.disabled, true);

  tick(true);
  transfer.handleTransfer();
  await flush();
  assert.equal(simulations.length, 1);
  const call = decode(simulations[0]);
  assert.equal(call.name, 'transferName');
  assert.equal(call.args[0], 'alice');
  assert.equal(call.args[1], 'epix');
  assert.equal(call.args[2].toLowerCase(), RECIPIENT);
});

test('while the identity list is not known the warning is general and still has to be confirmed', () => {
  const { page, transfer, warning, button } = transferForm();
  page.identitiesLoading = true;
  assert.match(text(warning()), /A transfer revokes every linked identity of alice\.epix\./);
  assert.equal(button().properties.disabled, true);

  page.identitiesLoading = false;
  page.identitiesError = 'could not load';
  assert.match(text(warning()), /A transfer revokes every linked identity of alice\.epix\./);
  assert.equal(transfer.needsAcknowledgement(), true);
});

test('closing the form clears the confirmation', () => {
  const { transfer, fill, tick } = transferForm();
  fill(2, 0);
  tick(true);
  assert.equal(transfer.acknowledged, true);
  transfer.reset();
  assert.equal(transfer.acknowledged, false);
});

test('the success line says how many identities were revoked', async () => {
  const { transfer, fill, tick } = transferForm();
  fill(2, 1);
  tick(true);
  transfer.handleTransfer();
  await flush();
  assert.equal(transfer.revokedByTransfer, 2);
  transfer.tx.hash = '0x' + 'ab'.repeat(32);
  transfer.tx.status = 'success';
  assert.match(text(transfer.render()), /Name ownership has been transferred\. Its 2 linked identities were revoked\./);
});
