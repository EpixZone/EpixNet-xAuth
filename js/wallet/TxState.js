// One write's lifecycle, the way each page shows it: idle -> simulating ->
// pending (wallet prompt) -> confirming (in flight) -> success | error. One
// instance per button that sends a transaction. A registration runs this
// twice (`step` is {index, total}), waiting for a block in between.
(function () {
  class TxState {
    constructor() {
      this.reset();
    }

    reset() {
      this.generation = (this.generation || 0) + 1;
      this.status = "idle";
      this.hash = null;
      this.cosmosHash = null;
      this.error = null;
      this.step = null;
    }

    // Where "View transaction" goes: the Epix Explorer xite once the wrapping
    // Cosmos hash is known, the EVM explorer (scan) until then.
    get explorerUrl() {
      if (this.cosmosHash) return Chain.explorerTxUrl(this.cosmosHash);
      return this.hash ? Chain.evmTxUrl(this.hash) : "";
    }

    // Map the receipt's EVM hash to its Cosmos transaction. The tx index can
    // lag the receipt by a moment, so try a few times; a miss leaves the EVM
    // explorer link in place.
    resolveCosmosHash(hash) {
      var self = this;
      var attempt = 0;
      var tryOnce = function () {
        if (self.hash !== hash) return;
        Rest.cosmosTxHash(hash).then(function (cosmos) {
          if (self.hash !== hash) return;
          if (cosmos) {
            self.cosmosHash = cosmos;
            Page.render();
          } else if (++attempt < 4) {
            setTimeout(tryOnce, 1500);
          }
        }).catch(function () {
          if (++attempt < 4) setTimeout(tryOnce, 1500);
        });
      };
      tryOnce();
    }

    get isPending() { return this.status === "simulating" || this.status === "pending"; }
    get isWaiting() { return this.status === "waiting"; }
    // "Step 1 of 2: " while a registration is under way, else "".
    get stepPrefix() { return this.step && this.isBusy ? "Step " + this.step.index + " of " + this.step.total + ": " : ""; }
    get isConfirming() { return this.status === "confirming"; }
    get isSuccess() { return this.status === "success"; }
    get isBusy() { return this.isPending || this.isWaiting || this.isConfirming; }
    get errorText() { return this.error ? TxErrors.extract(this.error) : null; }
    get friendlyErrorText() { return this.error ? TxErrors.friendly(this.error) : null; }
    get errorDetails() { return this.error ? TxErrors.extract(this.error) : null; }

    // Run `fn(args)` on the contract; `onSuccess` fires after the receipt.
    run(fn, args, onSuccess, options) {
      var self = this;
      if (this.isBusy) return Promise.resolve(null);
      this.reset();
      var generation = this.generation;
      this.status = "simulating";
      Page.render();
      return XidContract.write(fn, args, function (status, hash, step) {
        if (generation !== self.generation) return;
        self.status = status;
        if (hash) self.hash = hash;
        if (step) self.step = step;
        Page.render();
      }, options).then(function (receipt) {
        if (generation !== self.generation) return receipt;
        if (self.hash) self.resolveCosmosHash(self.hash);
        if (onSuccess) onSuccess(receipt);
        Page.render();
        return receipt;
      }).catch(function (err) {
        if (generation !== self.generation) return null;
        self.status = "error";
        self.error = err;
        Page.render();
        return null;
      });
    }
  }

  window.TxState = TxState;
})();
