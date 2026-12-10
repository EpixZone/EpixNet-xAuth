const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ethers = require('../js/lib/ethers.umd.min.js');

const A = '0x1111111111111111111111111111111111111111';
const B = '0x2222222222222222222222222222222222222222';
const UNIT = 10n ** 18n;
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const PROOF = Buffer.alloc(65, 7).toString('base64');
const NO_COMMIT = [0n, 0n, 0n];
function setup() {
  const calls = { signers: 0, sends: 0, simulations: 0, estimates: 0, quotes: 0, sent: [], commands: [] };
  // A chain whose height moves one block per read; commitName stores the
  // commitment at the current height, as the precompile does.
  const chain = { height: 100n, commits: {}, linked: [[], [], [], [], [], []] };
  const provider = {
    getBlockNumber: async () => Number(chain.height++),
    getBalance: async () => 20000n * UNIT,
    estimateGas: async () => { calls.estimates++; return 100000n; },
    getFeeData: async () => ({ maxFeePerGas: 1000000000n, gasPrice: 1n }),
    call: async () => { calls.simulations++; return '0x'; }
  };
  const c = {
    console, setTimeout, clearTimeout, URL, TextEncoder,
    document: { addEventListener() {} },
    Chain: { ID: 1916, withRpc: fn => Promise.resolve().then(() => fn(provider)), evmTxUrl: hash => '/tx/' + hash },
    Page: {
      render() {}, onWalletChanged() {},
      cmd: async (method, params) => { calls.commands.push([method, params]); return { auth_address: params.auth_address, signature: PROOF }; }
    },
    Rest: {
      cosmosTxHash: async () => null,
      get: async path => path === '/cosmos/base/tendermint/v1beta1/node_info'
        ? { ok: true, data: { default_node_info: { network: 'epix_1916-1' } } } : { ok: false, data: null }
    },
    Bech32: { evmToBech32: () => 'epix1test' },
    ethers: {
      ...ethers,
      Contract: class {
        constructor() {
          return new Proxy({}, { get: (_, fn) => async (...args) => {
            if (fn === 'getRegistrationFee') { calls.quotes++; return c.liveFee; }
            if (fn === 'getNameCommit') {
              calls.detections = (calls.detections || 0) + 1;
              if (chain.legacy === 'down') throw Object.assign(new Error('Failed to fetch'), { code: 'NETWORK_ERROR' });
              if (chain.legacy) throw Object.assign(new Error('execution reverted'), { code: 'CALL_EXCEPTION', shortMessage: 'execution reverted: "no method with id: 0x5f300bde"' });
              return chain.commits[args[1]] || NO_COMMIT;
            }
            if (fn === 'getLinkedIdentities') return chain.linked;
            calls.sends++;
            calls.sentArguments = args;
            calls.sent.push({ fn, args: args.slice(0, -1) });
            if (fn === 'commitName') chain.commits[args[0]] = [chain.height, chain.height + 1n, chain.height + 14400n];
            return { hash: '0xreceipt', wait: async () => ({ status: 1 }) };
          } });
        }
      }
    },
    liveFee: 10000n * UNIT
  };
  c.window = c;
  vm.createContext(c);
  const load = file => vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/wallet', file), 'utf8'), c, { filename: file });
  load('Wallet.js');
  c.Wallet.address = A;
  c.Wallet.raw = {};
  c.Wallet.chainOk = true;
  c.Wallet.signer = async () => { calls.signers++; return { getAddress: async () => c.Wallet.address }; };
  load('TxErrors.js');
  load('XidContract.js');
  load('RegistrationCost.js');
  load('TxState.js');
  return { c, calls, chain, provider, cost: new c.RegistrationCost() };
}

test('registration cost uses exact integers and includes the RPC fee ceiling', async () => {
  const { c, cost, provider } = setup();
  const fee = 10000n * UNIT + 1n;
  provider.getBalance = async () => fee + 99999999999999n;
  await cost.setQuote('exact', 'epix', fee);
  assert.equal(cost.fee, fee);
  // The commitment's estimate plus the allowance for the registration,
  // which cannot be estimated before its commitment exists.
  const network = (100000n + c.XidContract.REGISTER_GAS_ALLOWANCE) * 1000000000n;
  assert.equal(cost.networkFee, network);
  assert.equal(cost.total, fee + network);
  assert.equal(cost.balance, fee + 99999999999999n);
  assert.equal(c.Wallet.balanceRaw, cost.balance);
  assert.equal(cost.insufficient, true, 'a one-atomic-unit shortfall is not rounded away');
  assert.equal(cost.estimateStatus, 'insufficient');
});

test('zero balance is known insufficient; unavailable balance and fee are not fabricated zeros', async () => {
  const { cost, provider, calls } = setup();
  provider.getBalance = async () => 0n;
  await cost.setQuote('empty', 'epix', 10000n * UNIT);
  assert.equal(cost.balance, 0n);
  assert.equal(cost.insufficient, true);
  assert.equal(cost.networkFee, null);
  assert.equal(cost.total, null);
  assert.equal(calls.estimates, 0);
  provider.getBalance = async () => { throw new Error('unreachable'); };
  provider.estimateGas = async () => { throw new Error('cannot estimate'); };
  await cost.refresh();
  assert.equal(cost.balance, null);
  assert.ok(cost.balanceError);
  assert.equal(cost.insufficient, false);
  assert.equal(cost.total, null);
  assert.equal(cost.estimateStatus, 'unavailable');
  assert.equal(cost.loading, false);
});

test('changing the name or clearing the quote discards late fee estimates', async () => {
  const { c, cost } = setup();
  const old = deferred();
  c.XidContract.estimateNetworkFee = () => old.promise;
  const first = cost.setQuote('first', 'epix', UNIT);
  await tick();
  c.XidContract.estimateNetworkFee = async () => 7n;
  await cost.setQuote('second', 'epix', 2n * UNIT);
  old.resolve(999n);
  await first;
  assert.equal(cost.name, 'second');
  assert.equal(cost.networkFee, 7n);
  const late = deferred();
  c.XidContract.estimateNetworkFee = () => late.promise;
  const refreshing = cost.refresh();
  await tick();
  cost.clear();
  late.resolve(8n);
  await refreshing;
  assert.equal(cost.fee, null);
  assert.equal(cost.total, null);
  assert.equal(cost.estimateStatus, 'no_quote');
});

test('wallet account changes discard in-flight balances and cost estimates', async () => {
  const { c, cost, provider } = setup();
  const old = deferred();
  provider.getBalance = () => old.promise;
  const first = cost.setQuote('alice', 'epix', UNIT);
  await tick();
  c.Wallet.address = B;
  ++c.Wallet.revision;
  c.Wallet.clearBalance();
  provider.getBalance = async () => 3n * UNIT;
  await cost.onWalletChanged();
  old.resolve(0n);
  await first;
  assert.equal(cost.balance, 3n * UNIT);
  assert.equal(c.Wallet.balanceRaw, 3n * UNIT);
  assert.equal(cost.insufficient, false);
  c.Wallet.disconnect();
  assert.equal(cost.balance, null);
  await cost.onWalletChanged();
  assert.equal(cost.estimateStatus, 'wallet_required');
});

test('wrong-network quotes do not estimate and recover after switching', async () => {
  const { c, cost, calls } = setup();
  c.Wallet.chainOk = false;
  await cost.setQuote('alice', 'epix', UNIT);
  assert.equal(cost.estimateStatus, 'wrong_network');
  assert.equal(cost.total, null);
  assert.equal(calls.estimates, 0);
  c.Wallet.chainOk = true;
  await cost.onWalletChanged();
  assert.equal(cost.estimateStatus, 'ready');
  assert.ok(cost.total > UNIT);
});

test('balance refresh failure clears an old balance and concurrent reads share a request', async () => {
  const { c, provider } = setup();
  const first = deferred();
  provider.getBalance = () => first.promise;
  const a = c.Wallet.loadBalance(), b = c.Wallet.loadBalance();
  assert.equal(a, b);
  first.resolve(123456789012345678901n);
  assert.equal(await a, 123456789012345678901n);
  provider.getBalance = async () => { throw new Error('offline'); };
  assert.equal(await c.Wallet.loadBalance(), null);
  assert.equal(c.Wallet.balance, null);
  assert.equal(c.Wallet.balanceRaw, null);
  assert.equal(c.Wallet.balanceLoading, false);
  assert.match(c.Wallet.balanceError, /Could not check/);
});

test('without a name quote the card can still show the current exact wallet balance', async () => {
  const { c, cost } = setup();
  const reading = c.Wallet.loadBalance();
  assert.equal(cost.balanceLoading, true);
  await reading;
  assert.equal(cost.balance, 20000n * UNIT);
  assert.equal(cost.balanceLoading, false);
  assert.equal(cost.total, null);
  assert.equal(cost.insufficient, false);
});

test('a late chain response from an old wallet cannot replace the new connection state', async () => {
  const { c } = setup();
  c.ethers.BrowserProvider = class {};
  const oldChain = deferred();
  const old = c.Wallet.onConnected({ address: A, provider: { request: () => oldChain.promise } });
  await c.Wallet.onConnected({ address: B, provider: { request: async () => '0x77c' } });
  oldChain.resolve('0x1');
  await old;
  await tick();
  assert.equal(c.Wallet.address, B);
  assert.equal(c.Wallet.chainOk, true);
  assert.equal(c.Wallet.balanceRaw, 20000n * UNIT);
});

test('fee estimation uses gasPrice when no fee ceiling is available and rejects missing values', async () => {
  const { c, provider } = setup();
  provider.getFeeData = async () => ({ maxFeePerGas: null, gasPrice: 3n });
  assert.equal(await c.XidContract.estimateNetworkFee('commitName', [ethers.ZeroHash], A), 300000n);
  assert.equal(await c.XidContract.estimateNetworkFee('commitName', [ethers.ZeroHash], A, 5n), 300015n);
  provider.getFeeData = async () => ({ maxFeePerGas: null, gasPrice: null });
  await assert.rejects(c.XidContract.estimateNetworkFee('commitName', [ethers.ZeroHash], A), /unavailable/);
});

test('a changed quoted fee stops registration before any wallet request', async () => {
  const { c, calls } = setup();
  c.liveFee += 1n;
  await assert.rejects(c.XidContract.write('register', ['alice', 'epix'], null, { registrationFee: 10000n * UNIT }), error => {
    assert.equal(error.code, 'REGISTRATION_FEE_CHANGED');
    assert.equal(error.currentFee, c.liveFee);
    return true;
  });
  assert.equal(calls.signers, 0);
  assert.equal(calls.sends, 0);
});

test('exact balance preflight includes the estimated network fee', async () => {
  const { c, calls, provider } = setup();
  provider.getBalance = async () => c.liveFee;
  await assert.rejects(c.XidContract.write('register', ['alice', 'epix'], null, { registrationFee: c.liveFee }), error => {
    assert.equal(error.code, 'REGISTRATION_BALANCE_LOW');
    assert.ok(error.required > c.liveFee);
    assert.match(c.TxErrors.friendly(error), /including the network fee/);
    return true;
  });
  assert.equal(calls.signers, 0);
  assert.equal(calls.sends, 0);
});

test('raw EVM funds do not bypass the spendable-balance simulation', async () => {
  const { c, calls, provider } = setup();
  const reason = 'failed to charge registration fee: spendable balance 0aepix is smaller than 10000000000000000000000aepix: insufficient funds: insufficient registration fee';
  provider.call = async () => { throw { reason }; };
  await assert.rejects(c.XidContract.write('register', ['alice', 'epix'], null, { registrationFee: c.liveFee }), error => {
    assert.equal(c.TxErrors.extract(error), reason);
    assert.match(c.TxErrors.friendly(error), /spendable balance on Epix is 0 EPIX/);
    assert.match(c.TxErrors.friendly(error), /10,000 EPIX/);
    assert.doesNotMatch(c.TxErrors.friendly(error), /aepix/);
    return true;
  });
  assert.equal(calls.signers, 0);
  assert.equal(calls.sends, 0);
});

test('fee changes while obtaining the signer stop the final send', async () => {
  const { c, calls } = setup();
  // The fee changes as the wallet opens for the second step, the registration.
  c.Wallet.signer = async () => { if (++calls.signers === 2) c.liveFee += UNIT; return {}; };
  await assert.rejects(c.XidContract.write('register', ['alice', 'epix'], null, { registrationFee: c.liveFee }), error => error.code === 'REGISTRATION_FEE_CHANGED');
  assert.equal(calls.quotes, 3, 'before the commitment, before and after opening the wallet for the registration');
  assert.deepEqual(calls.sent.map(sent => sent.fn), ['commitName'], 'only the commitment went out');
});

test('an account change during simulation cannot send from a different wallet', async () => {
  const { c, provider, calls } = setup();
  provider.call = async () => { c.Wallet.address = B; return '0x'; };
  await assert.rejects(c.XidContract.write('register', ['alice', 'epix'], null, { registrationFee: c.liveFee }), /wallet changed/);
  assert.equal(calls.signers, 0);
  assert.equal(calls.sends, 0);
});

test('ordinary linking retains its simulation, wallet and receipt lifecycle without registration charges', async () => {
  const { c, calls } = setup();
  const statuses = [];
  const receipt = await c.XidContract.write('linkIdentity', ['alice', 'epix', 'epix1identity', 'epixnet', ''], status => statuses.push(status));
  assert.equal(receipt.status, 1);
  assert.equal(calls.sent[0].args[5], ethers.hexlify(Buffer.from(PROOF, 'base64')), 'the identity signature rides on the link');
  assert.deepEqual(statuses, ['simulating', 'pending', 'confirming', 'success']);
  assert.equal(calls.quotes, 0);
  // One gas estimate, for the gas limit; no registration fee or balance checks.
  assert.equal(calls.estimates, 1);
  assert.equal(calls.sends, 1);
  const override = calls.sentArguments.at(-1);
  assert.equal(override.from, A);
  assert.equal(override.chainId, 1916);
  assert.equal(override.gasLimit, 130000n);
});

test('TxState forwards registration consent and exposes friendly and original error text', async () => {
  const { c } = setup();
  const tx = new c.TxState();
  const options = { registrationFee: 10000n * UNIT };
  c.XidContract.write = async (fn, args, notify, passed) => {
    assert.equal(passed, options);
    throw { info: { error: { code: 4001, message: 'wallet rejected request' } }, message: 'request failed' };
  };
  await tx.run('register', ['alice', 'epix'], () => assert.fail('no success callback'), options);
  assert.equal(tx.status, 'error');
  assert.match(tx.friendlyErrorText, /cancelled the wallet request/);
  assert.equal(tx.errorText, 'request failed', 'other management views retain their original error text');
  assert.equal(tx.errorDetails, 'request failed');
});


test('fractional EPIX errors use the locale decimal separator', () => {
  const { c } = setup();
  c.Intl = { NumberFormat: class { constructor() { return new Intl.NumberFormat('de-DE'); } } };
  const error = { reason: 'failed to charge registration fee: spendable balance 1500000000000000000aepix is smaller than 2500000000000000000aepix: insufficient registration fee' };
  assert.match(c.TxErrors.friendly(error), /1,5 EPIX/);
  assert.match(c.TxErrors.friendly(error), /2,5 EPIX/);
});

test('writes ask for the estimated gas plus a 30 percent margin', async () => {
  const { c, calls } = setup();
  await c.XidContract.write('unlinkIdentity', ['alice', 'epix', 'epix1abc']);
  const overrides = calls.sentArguments[calls.sentArguments.length - 1];
  assert.equal(overrides.gasLimit, 130000n);
  assert.equal(overrides.from, A);
  assert.equal(overrides.chainId, 1916);
});

test('a write without a gas estimate still goes out and leaves the limit to the wallet', async () => {
  const { c, calls, provider } = setup();
  provider.estimateGas = async () => { throw new Error('cannot estimate'); };
  await c.XidContract.write('unlinkIdentity', ['alice', 'epix', 'epix1abc']);
  const overrides = calls.sentArguments[calls.sentArguments.length - 1];
  assert.equal(overrides.gasLimit, undefined);
  assert.equal(calls.sends, 1);
});

// --- Two-step registration (EpixChain v0.7.6) -----------------------------

test('the commitment is the one the chain computes', () => {
  const { c } = setup();
  // EpixChain x/xid/types ComputeNameCommitment, pinned there as well.
  assert.equal(c.XidContract.nameCommitment('alice', 'epix', A, '0x' + '22'.repeat(32)),
    '0x9d2011961c4d9eec71e3b4500fe9dd7169c0685b318b42d333722d699c3f851d');
});

test('registering commits first, waits a block, then reveals the secret', async () => {
  const { c, calls, chain } = setup();
  const seen = [];
  const receipt = await c.XidContract.write('register', ['Alice', 'EPIX'], (status, hash, step) => seen.push(step.index + ':' + status), { registrationFee: c.liveFee });
  assert.equal(receipt.status, 1);
  assert.deepEqual(calls.sent.map(sent => sent.fn), ['commitName', 'register']);
  const commitment = calls.sent[0].args[0], [name, tld, secret] = calls.sent[1].args;
  assert.deepEqual([name, tld], ['alice', 'epix'], 'the lowercase name the chain hashes');
  assert.match(secret, /^0x[0-9a-f]{64}$/);
  assert.equal(c.XidContract.nameCommitment(name, tld, A, secret), commitment, 'the revealed secret opens the commitment');
  assert.ok(chain.commits[commitment], 'the registration uses the commitment that went out');
  assert.deepEqual(seen, ['1:simulating', '1:simulating', '1:pending', '1:confirming', '1:success',
    '2:waiting', '2:simulating', '2:pending', '2:confirming', '2:success']);
  assert.equal(c.XidContract.pendingSecret(A, 'alice', 'epix'), null, 'a used secret is dropped');
});

test('the registration waits until the latest block is past the commitment', async () => {
  const { c, chain } = setup();
  let readsAt = null;
  const wait = c.XidContract.waitForHeight;
  c.XidContract.waitForHeight = async function (height) { await wait.call(this, height); readsAt = chain.height - 1n; return height; };
  await c.XidContract.write('register', ['alice', 'epix'], null, { registrationFee: c.liveFee });
  const [committedAt, registerFrom] = Object.values(chain.commits)[0];
  assert.equal(registerFrom, committedAt + 1n);
  assert.ok(readsAt >= registerFrom, 'the pre-flight simulation runs on a block where the commitment is old enough');
});

test('a registration stopped after its commitment continues without a second one', async () => {
  const { c, calls } = setup();
  let signer = 0;
  c.Wallet.signer = async () => {
    if (++signer === 2) throw Object.assign(new Error('rejected'), { code: 'ACTION_REJECTED' });
    return {};
  };
  await assert.rejects(c.XidContract.write('register', ['alice', 'epix'], null, { registrationFee: c.liveFee }), /rejected/);
  assert.deepEqual(calls.sent.map(sent => sent.fn), ['commitName']);
  assert.ok(c.XidContract.pendingSecret(A, 'alice', 'epix'), 'the secret is kept for the retry');
  await c.XidContract.write('register', ['alice', 'epix'], null, { registrationFee: c.liveFee });
  assert.deepEqual(calls.sent.map(sent => sent.fn), ['commitName', 'register'], 'the retry reuses the commitment');
});

test('an expired commitment is replaced by a new one', async () => {
  const { c, calls, chain } = setup();
  const old = '0x' + '33'.repeat(32);
  c.XidContract.keepSecret(A, 'alice', 'epix', old);
  chain.commits[c.XidContract.nameCommitment('alice', 'epix', A, old)] = [1n, 2n, 50n];
  await c.XidContract.write('register', ['alice', 'epix'], null, { registrationFee: c.liveFee });
  assert.deepEqual(calls.sent.map(sent => sent.fn), ['commitName', 'register']);
  assert.notEqual(calls.sent[1].args[2], old);
});

test('a short balance stops the registration before the commitment', async () => {
  const { c, calls, provider } = setup();
  // Enough for the fee and the commitment, not for the registration's gas.
  provider.getBalance = async () => c.liveFee + 200000n * 1000000000n;
  await assert.rejects(c.XidContract.write('register', ['alice', 'epix'], null, { registrationFee: c.liveFee }), error => error.code === 'REGISTRATION_BALANCE_LOW');
  assert.equal(calls.sends, 0);
});

test('a wallet switch between the two steps stops the registration', async () => {
  const { c, calls } = setup();
  // Step 2 would read the new address afresh, so the check between the
  // steps is what stops it.
  c.XidContract.waitForHeight = async () => { c.Wallet.address = B; };
  await assert.rejects(c.XidContract.write('register', ['alice', 'epix'], null, { registrationFee: c.liveFee }), /wallet changed/);
  assert.deepEqual(calls.sent.map(sent => sent.fn), ['commitName']);
});

// --- Identity link proofs -------------------------------------------------

test('linking asks this node to sign the statement for the chain, name and owner', async () => {
  const { c, calls } = setup();
  await c.XidContract.write('linkIdentity', ['Alice', 'epix', 'epix1identity', 'phone', '']);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.commands)), [['identityLinkProof', { auth_address: 'epix1identity', chain_id: 'epix_1916-1', name: 'alice', tld: 'epix', owner: 'epix1test' }]]);
  assert.equal(calls.sent[0].args.length, 6);
});

test('re-linking an active identity sends no signature and asks the node nothing', async () => {
  const { c, calls, chain } = setup();
  chain.linked = [['epix1identity'], ['phone'], [1n], [true], [0n], [0n]];
  await c.XidContract.write('linkIdentity', ['alice', 'epix', 'epix1identity', 'laptop', '']);
  assert.deepEqual(calls.commands, []);
  assert.equal(calls.sent[0].args[5], '0x');
});

test('a revoked identity needs a new signature', async () => {
  const { c, calls, chain } = setup();
  chain.linked = [['epix1identity'], ['phone'], [1n], [false], [9n], [1n]];
  await c.XidContract.write('linkIdentity', ['alice', 'epix', 'epix1identity', 'phone', '']);
  assert.equal(calls.commands.length, 1);
  assert.equal(calls.sent[0].args[5].length, 2 + 130);
});

test('a node that cannot sign stops the link before the wallet with a clear reason', async () => {
  for (const [reply, wording] of [
    [{ error: 'unknown command: identityLinkProof' }, /Update EpixNet/],
    [{ error: 'This node does not hold the identity epix1identity' }, /Open xID on the computer that holds it/],
    [{ signature: 'AAAA' }, /malformed signature/]
  ]) {
    const { c, calls } = setup();
    c.Page.cmd = async () => reply;
    await assert.rejects(c.XidContract.write('linkIdentity', ['alice', 'epix', 'epix1identity', 'phone', '']), error => {
      assert.equal(error.code, 'IDENTITY_PROOF_UNAVAILABLE');
      assert.match(c.TxErrors.friendly(error), wording);
      return true;
    });
    assert.equal(calls.signers, 0);
    assert.equal(calls.sends, 0);
  }
});

// --- Before the v0.7.6 upgrade height --------------------------------------

test('before the upgrade a registration is the one old transaction', async () => {
  const { c, calls, chain, provider } = setup();
  chain.legacy = true;
  const data = [];
  provider.call = async request => { data.push(request.data); return '0x'; };
  await c.XidContract.write('register', ['alice', 'epix'], null, { registrationFee: c.liveFee });
  assert.deepEqual(calls.sent.map(sent => [sent.fn, sent.args.length]), [['register', 2]]);
  assert.equal(data[0].slice(0, 10), new ethers.Interface(['function register(string,string)']).getFunction('register').selector);
  assert.equal(calls.quotes, 2, 'the fee checks still run');
});

test('before the upgrade a link carries no signature and asks the node nothing', async () => {
  const { c, calls, chain } = setup();
  chain.legacy = true;
  await c.XidContract.write('linkIdentity', ['alice', 'epix', 'epix1identity', 'phone', '']);
  assert.deepEqual(calls.commands, []);
  assert.equal(calls.sent[0].args.length, 5);
});

test('before the upgrade the cost estimates the old registration', async () => {
  const { chain, cost } = setup();
  chain.legacy = true;
  await cost.setQuote('alice', 'epix', UNIT);
  assert.equal(cost.networkFee, 100000n * 1000000000n);
});

test('the chain is asked again after a while, and the upgraded answer is kept', async () => {
  const { c, calls, chain } = setup();
  chain.legacy = true;
  assert.equal(await c.XidContract.commitsRequired(), false);
  assert.equal(await c.XidContract.commitsRequired(), false);
  assert.equal(calls.detections, 1, 'a recent answer is reused');
  c.XidContract.legacyUntil = Date.now() - 1;
  chain.legacy = false;
  assert.equal(await c.XidContract.commitsRequired(), true);
  chain.legacy = true;
  assert.equal(await c.XidContract.commitsRequired(), true, 'an upgraded chain does not go back');
  assert.equal(calls.detections, 2);
});

test('an unreachable chain is not taken for an old one', async () => {
  const { c, calls, chain } = setup();
  chain.legacy = 'down';
  await assert.rejects(c.XidContract.write('register', ['alice', 'epix'], null, { registrationFee: c.liveFee }), /Failed to fetch/);
  assert.equal(calls.sends, 0);
});
