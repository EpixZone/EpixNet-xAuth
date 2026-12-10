// Shared registration presentation. Quotes and balances come from the chain;
// both entry points keep their existing navigation and transaction lifecycle.
(function () {
  class RegistrationCard {
    constructor(cost) {
      this.cost = cost;
      this.fundingOpen = false;
      this.copyStatus = "";
      this.lastProgress = null;
      this.toggleFunding = this.toggleFunding.bind(this);
      this.copyAddress = this.copyAddress.bind(this);
    }

    toggleFunding() {
      this.fundingOpen = !this.fundingOpen;
      Page.render();
      return false;
    }

    async copyAddress() {
      var address = Wallet.bech32;
      if (!address || !navigator.clipboard) return;
      try {
        await navigator.clipboard.writeText(address);
        if (address !== Wallet.bech32) return;
        this.copyStatus = "Epix address copied.";
      } catch (e) {
        if (address !== Wallet.bech32) return;
        this.copyStatus = "Could not copy. Select the address above to copy it.";
      }
      Page.render();
    }

    static error(tx) {
      if (!tx.errorText) return null;
      return h("div.registration-error.msg.msg-err.stack-sm", { key: "transaction-error", role: "alert" }, [
        h("p", tx.friendlyErrorText || tx.errorText),
        tx.errorDetails ? h("details", [
          h("summary", "Technical details"),
          h("pre.registration-technical", tx.errorDetails)
        ]) : null
      ]);
    }

    renderFunding(id) {
      if (!this.fundingOpen) return null;
      return h("div.registration-funding.stack-sm", { id: id + "-funding", key: "funding" }, [
        h("h3", "Get EPIX"),
        h("p.small.mid", [
          "Buy on ",
          h("a.text-link", { href: "https://app.osmosis.zone/", target: "_blank", rel: "noopener noreferrer" }, "Osmosis DEX"),
          " or find exchanges on ",
          h("a.text-link", { href: "https://www.coingecko.com/en/coins/epix#markets", target: "_blank", rel: "noopener noreferrer" }, "CoinGecko"),
          "."
        ]),
        h("p.small.mid", "Send EPIX to your wallet on the Epix network."),
        Wallet.bech32 ? h("div.stack-sm", [
          h("span.small.mid", "Your Epix address"),
          h("code.small.break", Wallet.bech32),
          h("button.btn.btn-secondary", { type: "button", onclick: this.copyAddress }, "Copy Epix address"),
          h("p.small", { role: "status" }, this.copyStatus)
        ]) : h("p.small.mid", "Connect to see your receive address."),
        h("a.text-link.small", { href: "https://github.com/EpixZone/.github/blob/main/SUPPORT.md", target: "_blank", rel: "noopener noreferrer" }, "Community help")
      ]);
    }

    notice(options) {
      var cost = this.cost;
      // Once the wallet is asked, the progress bar takes over.
      if (options.success || (options.tx && (options.tx.isBusy || options.tx.status === "error"))) return null;
      // Not connected: the Connect button and the line under it say enough.
      if (!Wallet.isConnected()) return null;
      if (Wallet.chainOk === false) return ["Switch your wallet to Epix", "EPIX needs to be on the Epix network. Your wallet can add Epix if it is missing."];
      if (options.resolving) return ["Checking the current price", "The registration fee is being fetched from the chain for this name."];
      if (!options.available || options.fee === null) return null;
      if (cost.balanceLoading) return ["Checking your balance", "Registration and network fees are paid in EPIX on Epix."];
      if (cost.balanceError) return ["Balance unavailable", "Check your balance again before registering. A failed balance check does not mean your balance is zero."];
      if (cost.insufficient) {
        var required = cost.total === null ? "Add enough for registration and the network fee." : "You need about " + Format.amount(cost.total - cost.balance) + "\u00a0EPIX more, including the estimated network fee.";
        return ["Add EPIX to continue", "This name costs " + Format.epix(options.fee) + " EPIX. Your balance is " + Format.amount(cost.balance) + "\u00a0EPIX. " + required];
      }
      if (cost.loading) return ["Estimating the network fee", "The registration fee is separate from the cost of processing the transaction."];
      if (cost.networkFee === null) return ["Network fee estimate unavailable", "Review the network fee in your wallet before approving. The registration fee is charged separately."];
      return null;
    }

    // Where a registration is, as a few stages for the progress bar. The
    // two-transaction flow (EpixChain v0.7.6 on) reports `tx.step` (the middle
    // stage is the wait for the block after the reservation); a chain
    // without commitments sends one transaction and has no step.
    static progress(tx, success) {
      var two = !!(tx.step && tx.step.total === 2);
      var labels = two ? ["Reserve", "Confirm", "Register"] : ["Approve", "Confirm"];
      if (success) return { labels: labels, done: labels.length, active: -1, text: "Registered", failed: false };
      var index = tx.step ? tx.step.index : 1;
      var active, text;
      if (!two) {
        active = tx.isConfirming ? 1 : 0;
        text = tx.status === "simulating" ? "Checking the transaction..." : tx.isPending ? "Approve in your wallet" : "Waiting for confirmation...";
      } else if (index === 1) {
        active = 0;
        text = tx.status === "simulating" ? "Checking the price and your balance..." : tx.isPending ? "Approve the reservation in your wallet" : "Reserving the name...";
      } else if (tx.isWaiting) {
        active = 1;
        text = "Reserved. Confirming, this takes a few seconds...";
      } else {
        active = 2;
        text = tx.status === "simulating" ? "Checking the registration..." : tx.isPending ? "Approve the registration in your wallet" : "Registering...";
      }
      return { labels: labels, done: active, active: active, text: text, failed: false };
    }

    // The stage the last attempt stopped at, kept after an error so the bar
    // shows where it failed.
    renderProgress(tx, success) {
      if (!tx.isBusy && !success && !(tx.status === "error" && this.lastProgress)) {
        this.lastProgress = null;
        return null;
      }
      var p;
      if (tx.status === "error") {
        p = Object.assign({}, this.lastProgress, { failed: true, text: "Stopped. Nothing more was sent." });
      } else {
        p = RegistrationCard.progress(tx, success);
        this.lastProgress = p;
      }
      var stages = p.labels.length;
      // The fill covers finished stages and half of the active one.
      var fill = success ? 100 : Math.round(((p.done + (p.active >= 0 ? 0.5 : 0)) / stages) * 100);
      return h("div.registration-progress", {
        key: "progress",
        classes: { "is-done": success, "is-failed": p.failed },
        role: "status", "aria-live": "polite"
      }, [
        h("div.registration-progress-track", {
          role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(fill),
          "aria-valuetext": p.text
        }, [
          h("div.registration-progress-fill", { styles: { width: fill + "%" } }),
          p.labels.slice(1).map(function (_, i) {
            return h("span.registration-progress-tick", { key: "tick-" + i, styles: { left: ((i + 1) / stages) * 100 + "%" } });
          })
        ]),
        h("ol.registration-progress-steps", p.labels.map(function (label, i) {
          var state = success || i < p.done ? "done" : i === p.active ? (p.failed ? "failed" : "active") : "todo";
          return h("li", { key: "stage-" + i, "data-state": state, "aria-current": state === "active" ? "step" : undefined }, [
            h("span.registration-progress-dot", state === "done" ? (window.Icons ? Icons.check(3) : "\u2713") : String(i + 1)),
            h("span.registration-progress-label", label)
          ]);
        })),
        h("p.registration-progress-text", p.text)
      ]);
    }

    render(options) {
      var cost = this.cost, tx = options.tx, id = options.id;
      var connected = Wallet.isConnected(), rightChain = Wallet.chainOk !== false;
      var fee = options.fee === null ? (options.resolving ? "Checking..." : options.input && !options.invalid ? "Unavailable" : "Enter a valid name") : Format.epix(options.fee) + " EPIX";
      var network = !connected ? "After connecting" : !rightChain ? "Switch to Epix" : cost.loading ? "Estimating..." : cost.networkFee === null ? "Estimate unavailable" : "≈ " + Format.amount(cost.networkFee, 6) + "\u00a0EPIX";
      var balance = !connected ? "Connect to check" : !rightChain ? "Switch to check" : cost.balanceLoading ? "Checking..." : cost.balance === null ? "Unavailable" : Format.amount(cost.balance) + "\u00a0EPIX";
      var notice = this.notice(options);
      var nameState = options.success ? "registered" : options.invalid ? "invalid" : options.resolving ? "checking" : options.available ? "available" : options.taken ? "taken" : "neutral";
      var pill = { registered: ["Yours", "pill-ok"], invalid: ["Not valid", "pill-bad"], checking: ["Checking", "pill-accent"], available: ["Available", "pill-ok"], taken: ["Taken", "pill-bad"] }[nameState];
      var label = tx.status === "simulating" ? "Checking transaction..." : tx.isPending ? "Confirm in your wallet..." : tx.isWaiting ? "Confirming..." : tx.isConfirming ? "Waiting for confirmation..." : "Register " + (options.name ? options.name + "." + options.tld : "name");
      if (tx.isBusy) label = tx.stepPrefix + label;
      var progress = this.renderProgress(tx, options.success);
      var action = !connected ? h("button.btn.btn-primary.btn-block", { key: "connect", type: "button", onclick: Wallet.handleConnectClick, disabled: Wallet.connecting }, Wallet.connecting ? "Connecting..." : "Connect wallet")
        : !rightChain ? h("button.btn.btn-primary.btn-block", { key: "switch", type: "button", onclick: Wallet.handleSwitchClick }, "Switch wallet to Epix")
        : options.success || tx.isBusy ? null
        : h("button.btn.btn-primary.btn-block.registration-submit", { key: "register", type: "button", onclick: options.onRegister, disabled: !options.canRegister }, label);
      var showRefresh = connected && !options.success && !tx.isBusy && (tx.status === "error" || cost.balanceError || cost.networkFee === null && !cost.loading && options.available);
      return h("div.registration-card." + (options.embedded ? "subcard" : "card"), { key: id + "-card" }, [
        options.embedded ? h("h3.registration-intro", "Register a new name") : null,
        h("div.registration-grid", [
          h("section.registration-name.stack-sm", { "aria-label": "Choose a name" }, [
            h("label.field.field-lg", { for: id }, ".epix name"),
            h("div.registration-input", [
              h("input.input", {
                id: id, type: "text", value: options.input, placeholder: "yourname.epix", oninput: options.onInput,
                onkeydown: options.onKeyDown, autocomplete: "off", autocapitalize: "none", spellcheck: false, disabled: tx.isBusy,
                enterkeyhint: "go", "data-name-state": nameState,
                "aria-describedby": id + "-rules " + id + "-status",
                "aria-invalid": nameState === "invalid" || nameState === "taken" ? "true" : "false"
              }),
              pill ? h("span.pill.registration-pill." + pill[1], { key: "pill-" + nameState, "aria-hidden": "true" }, pill[0]) : null
            ]),
            h("p.small.dim", { id: id + "-rules" }, "Letters, numbers and inner hyphens, up to 64. One registration, no renewals."),
            h("div.registration-status.stack-sm", { id: id + "-status", "aria-live": "polite", "aria-busy": options.resolving ? "true" : "false" }, [options.status]),
            options.linking ? h("p.small.mid", [h("strong", "Next: link your login identity. "), "Registration and linking are separate transactions. Each has a network fee."]) : null
          ]),
          h("section.registration-cost.stack-sm", { "aria-label": "Cost and wallet", "aria-live": "polite" }, [
            h("h2.registration-cost-title", "Cost and wallet"),
            // After a confirmed registration the name is taken, so the price and
            // a new fee estimate would only read "unavailable".
            options.success ? null : h("dl.registration-fees", { key: "fees" }, [
              h("div.registration-fees-price", [h("dt", "Registration"), h("dd.registration-fee", { "data-name": options.name || "" }, fee)]),
              h("div", { key: "network" }, [h("dt", "Network fee"), h("dd", network)]),
              cost.total !== null ? h("div", { key: "total" }, [h("dt", "Total"), h("dd", "≈ " + Format.amount(cost.total) + "\u00a0EPIX")]) : null,
              h("div", { key: "balance" }, [h("dt", "Your balance"), h("dd", balance)])
            ]),
            notice ? h("div.registration-notice.msg.msg-warn.stack-sm", { key: "notice" }, [h("strong", notice[0]), h("p.small", notice[1])]) : null,
            action,
            !connected ? h("p.small.dim.registration-two-steps", { key: "connect-note" }, "Connecting is free and sends no transaction.") : null,
            progress,
            connected && rightChain && !options.success && !tx.isBusy && !progress ? h("p.small.dim.registration-two-steps", { key: "two-steps" }, "Your wallet asks twice: first to reserve the name privately, then to register it a few seconds later.") : null,
            Wallet.connectError ? h("p.text-err.small", { key: "connect-error", role: "alert" }, Wallet.connectError) : null,
            RegistrationCard.error(tx),
            tx.hash && !options.success ? h("a.text-link.small", { key: "receipt", href: tx.explorerUrl, target: "_blank", rel: "noopener noreferrer" }, "View transaction") : null,
            options.success ? null : h("div.registration-actions", { key: "actions" }, [
              h("button.btn", { type: "button", classes: { "btn-primary": cost.insufficient, "btn-link": !cost.insufficient }, onclick: this.toggleFunding, "aria-expanded": this.fundingOpen ? "true" : "false", "aria-controls": id + "-funding" }, this.fundingOpen ? "Close funding help" : "How to get EPIX"),
              showRefresh ? h("button.btn.btn-link", { key: "refresh", type: "button", onclick: options.onRefresh, disabled: tx.isBusy || options.resolving || cost.loading || cost.balanceLoading }, "Check balance and price") : null,
              options.tiers ? null : h("a.text-link", { key: "prices", href: "?Prices", onclick: Page.handleLinkClick }, "Pricing")
            ]),
            this.renderFunding(id),
            options.tiers || null,
            h("details.registration-help", [
              h("summary", "What you get and how fees work"),
              h("div.stack-sm", [
                h("p.small.mid", "Your wallet owns the name. Add a profile, link your EpixNet login identities, or point it to a published xite. You can also manage records, choose a primary name, and transfer ownership."),
                h("p.small.mid", "The registration fee is fetched from the chain as the name changes and checked again before approval. It is burned and charged directly to your account. Network fees vary; the estimate covers both transactions and allows generously for the second, which is only estimated exactly after the first. If you stop after the first approval, registering the same name again within about a day continues from the second."),
                Wallet.renderHelp()
              ])
            ])
          ])
        ])
      ]);
    }
  }
  window.RegistrationCard = RegistrationCard;
})();
