// The progress bar of a registration and the wording when the wallet closes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ethers = require('../js/lib/ethers.umd.min.js');

function load(files) {
  const context = { ethers, h: (tag, props, children) => ({ tag, props, children }), Page: { render() {} }, Intl };
  context.window = context;
  vm.createContext(context);
  for (const file of files) vm.runInContext(fs.readFileSync(path.join(__dirname, '../js', file), 'utf8'), context, { filename: file });
  return context;
}

const c = load(['wallet/TxErrors.js', 'RegistrationCard.js']);
const tx = (status, index, total = 2) => ({
  status, step: index ? { index, total } : null,
  get isPending() { return status === 'simulating' || status === 'pending'; },
  get isWaiting() { return status === 'waiting'; },
  get isConfirming() { return status === 'confirming'; },
  get isBusy() { return this.isPending || this.isWaiting || this.isConfirming; }
});

test('a two-step registration moves through reserve, next block and register', () => {
  const steps = [
    [tx('pending', 1), 0, /Approve the reservation/],
    [tx('confirming', 1), 0, /Reserving/],
    [tx('waiting', 2), 1, /Waiting for the next block/],
    [tx('pending', 2), 2, /Approve the registration/],
    [tx('confirming', 2), 2, /Registering/]
  ];
  for (const [state, active, text] of steps) {
    const p = c.RegistrationCard.progress(state, false);
    assert.deepEqual([...p.labels], ['Reserve', 'Next block', 'Register']);
    assert.equal(p.active, active, state.status + ' ' + state.step.index);
    assert.match(p.text, text);
  }
});

test('a finished registration shows every stage done', () => {
  const p = c.RegistrationCard.progress(tx('success', 2), true);
  assert.equal(p.done, 3);
  assert.equal(p.active, -1);
  assert.equal(p.text, 'Registered');
});

test('a chain without commitments shows a one-transaction bar', () => {
  const p = c.RegistrationCard.progress(tx('pending', 0), false);
  assert.deepEqual([...p.labels], ['Approve', 'Confirm']);
  assert.match(p.text, /Approve in your wallet/);
});

test('the bar keeps the stage an attempt stopped at', () => {
  const card = new c.RegistrationCard({});
  card.renderProgress(tx('waiting', 2), false);
  const stopped = card.renderProgress({ status: 'error', step: { index: 2, total: 2 }, isBusy: false }, false);
  assert.ok(stopped, 'the bar stays after an error');
  assert.ok(stopped.props.classes['is-failed']);
  assert.equal(card.renderProgress({ status: 'idle', isBusy: false }, false), null, 'and goes away on a new attempt');
});

test('a request cancelled because the wallet closed reads as plain words', () => {
  const err = new Error('could not coalesce error (error={ "message": "Request rejected: wallet closed" })');
  err.error = { message: 'Request rejected: wallet closed' };
  assert.equal(c.TxErrors.friendly(err), 'The wallet closed before you approved. Nothing was submitted.');
});
