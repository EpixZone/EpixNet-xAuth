// Current chain counters. These totals do not provide a historical time series.
(function () {
  var XID_MODULE_BECH32 = "epix1gs90m79353yufdyqrl93yklqgcg0s6cfdcjv7h";
  var PAGE_SIZE = 10;

  function counter(value) {
    if (typeof value === "number" && !Number.isSafeInteger(value)) throw new Error("Invalid statistics response");
    if (!/^\d+$/.test(String(value))) throw new Error("Invalid statistics response");
    return BigInt(value);
  }

  function summarize(data) {
    if (!data || (data.tld_stats != null && !Array.isArray(data.tld_stats))) throw new Error("Invalid statistics response");
    var totalNames = counter(data.total_names);
    var totalBurned = counter(data.total_fees_burned);
    var tlds = (data.tld_stats || []).map(function (entry) {
      if (!entry || typeof entry.tld !== "string" || !entry.tld) throw new Error("Invalid statistics response");
      var names = counter(entry.name_count);
      // Only this bounded presentation ratio uses Number. Chain amounts stay bigint.
      var share = totalNames > 0n ? Number(names * 10000n / totalNames) / 100 : 0;
      return { tld: entry.tld, names: names, burned: counter(entry.fees_burned), enabled: entry.enabled === true, share: share };
    }).sort(function (a, b) {
      return a.names === b.names ? a.tld.localeCompare(b.tld) : a.names > b.names ? -1 : 1;
    });
    return {
      totalNames: totalNames,
      totalBurned: totalBurned,
      averageBurned: totalNames > 0n ? totalBurned / totalNames : null,
      averageApproximate: totalNames > 0n && totalBurned % totalNames !== 0n,
      activeTlds: tlds.filter(function (entry) { return entry.enabled; }).length,
      tlds: tlds
    };
  }

  class StatsPage {
    constructor() {
      this.stats = null;
      this.loading = false;
      this.error = "";
      this.refreshedAt = null;
      this.updates = null;
      this.updatesLoading = false;
      this.updatesError = "";
      this.names = null;
      this.page = 0;
      this.sort = "block";
      this.descending = true;
      this.namesRequest = null;
      this.namesError = "";
      this.active = false;
      this.updateRefreshTimer = null;
      this.updateRefreshQueued = false;
      this.handleRefresh = this.handleRefresh.bind(this);
      this.fetchUpdates = this.fetchUpdates.bind(this);
      this.previous = this.previous.bind(this);
      this.next = this.next.bind(this);
      this.handleSort = this.handleSort.bind(this);
      this.fetchNames = this.fetchNames.bind(this);
    }

    enter() {
      this.active = true;
      this.updateRefreshQueued = this.updatesLoading;
      this.fetchStats(!!this.names);
      this.fetchUpdates();
      if (!this.names) this.fetchNames();
    }

    leave() {
      this.active = false;
      this.namesRequest = null;
      clearTimeout(this.updateRefreshTimer);
      this.updateRefreshTimer = null;
      this.updateRefreshQueued = false;
    }

    onSiteInfo(info) {
      var event = info && info.event;
      if (!Array.isArray(event)) return;
      if (event[0] === "updated" || (event[0] === "file_done" && typeof event[1] === "string" &&
          /^data\/users\/[^/]+\/(?:content|data(?:-[0-9a-z]+)?)\.json$/.test(event[1]))) {
        this.scheduleUpdateRefresh();
      }
    }

    onReconnect() { this.scheduleUpdateRefresh(); }

    scheduleUpdateRefresh() {
      if (!this.active || !Page.isEmbedded) return;
      // A publication arrives as several files. Coalesce that burst, and
      // retain a follow-up when new data arrives during an in-flight query.
      if (this.updatesLoading) { this.updateRefreshQueued = true; return; }
      if (this.updateRefreshTimer !== null) return;
      var self = this;
      this.updateRefreshTimer = setTimeout(function () {
        self.updateRefreshTimer = null;
        self.fetchUpdates();
      }, 250);
    }

    handleRefresh() {
      this.fetchStats();
      this.fetchUpdates();
      this.fetchNames();
      return false;
    }

    previous() {
      if (this.page > 0) this.page--;
      Page.render();
    }

    next() {
      if (this.names && (this.page + 1) * PAGE_SIZE < this.names.length) this.page++;
      Page.render();
    }

    handleSort(e) {
      var column = e.currentTarget.getAttribute("data-sort");
      this.descending = column === this.sort ? !this.descending : column !== "name";
      this.sort = column;
      this.page = 0;
      this.orderNames();
      Page.render();
    }

    orderNames() {
      if (!this.names) return;
      var column = this.sort, dates = this.updates;
      var direction = this.descending ? -1 : 1;
      this.names.sort(function (a, b) {
        var left = column === "updated" ? dates.get(a.name) : a[column];
        var right = column === "updated" ? dates.get(b.name) : b[column];
        // Keep missing values last in either direction. Break ties by label,
        // independent of the previous sort and the order pages arrived in.
        if (left == null && right != null) return 1;
        if (right == null && left != null) return -1;
        if (left !== right) return left < right ? -direction : direction;
        return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
      });
    }

    async fetchNames() {
      if (this.namesRequest) return;
      // Chain pages are alphabetical. Finish the cursor walk before showing
      // the newest registrations and keep the last good list during refresh.
      var request = new XidDirectory();
      this.namesRequest = request;
      this.namesError = "";
      Page.render();
      try {
        while (!request.complete) {
          await request.loadNext();
          if (this.namesRequest !== request) return;
          if (!request.complete) Page.render();
        }
        this.names = request.names;
        this.orderNames();
        this.page = Math.max(0, Math.min(this.page, Math.ceil(this.names.length / PAGE_SIZE) - 1));
      } catch (e) {
        if (this.namesRequest !== request) return;
        this.namesError = "Could not load registered names. " + (this.names ? "The last successful list is still shown." : "Please try again.");
      } finally {
        if (this.namesRequest === request) {
          this.namesRequest = null;
          Page.render();
        }
      }
    }

    async fetchUpdates() {
      if (!Page.isEmbedded || this.updatesLoading) return;
      clearTimeout(this.updateRefreshTimer);
      this.updateRefreshTimer = null;
      this.updateRefreshQueued = false;
      this.updatesLoading = true;
      this.updatesError = "";
      Page.render();
      try {
        this.updates = await XidDirectory.updates();
        if (this.sort === "updated") this.orderNames();
      } catch (e) {
        this.updatesError = "Could not load update dates." + (this.updates ? " Previous dates are still shown." : "");
      } finally {
        this.updatesLoading = false;
        Page.render();
        if (this.updateRefreshQueued) {
          this.updateRefreshQueued = false;
          this.scheduleUpdateRefresh();
        }
      }
    }

    async fetchStats(checkRegistrations) {
      if (this.loading) return;
      this.loading = true;
      this.error = "";
      Page.render();
      try {
        var res = await Rest.stats();
        if (!res.ok) throw new Error("The chain could not return statistics. Please try again.");
        var next = summarize(res.data);
        // Reuse the list on return unless the .epix count changed. Manual
        // refresh already requests the records, even if the count is unchanged.
        var epix = next.tlds.find(function (entry) { return entry.tld === Chain.DEFAULT_TLD; });
        if (checkRegistrations && this.active && this.names && epix && epix.names !== BigInt(this.names.length)) this.fetchNames();
        this.stats = next;
        this.refreshedAt = new Date();
      } catch (e) {
        this.error = "Could not refresh chain statistics. " + (this.stats ? "Your last successful snapshot is still shown below." : "Please check your connection and try again.");
      } finally {
        this.loading = false;
        Page.render();
      }
    }

    renderMetric(label, value, unit, note, key, title, link) {
      var properties = { key: key };
      if (link) {
        properties.href = link.href;
        properties.target = "_blank";
        properties.rel = "noopener noreferrer";
      }
      return h(link ? "a.card.stat-card.card-link" : "div.card.stat-card", properties, [
        h("p.overline", label),
        h("p.stat-value", { title: title || value }, value),
        unit ? h("p.stat-unit", unit) : null,
        h("p.stat-note", note),
        link ? h("p.stat-action", [link.label, h("span.sr-only", " (opens in a new tab)")]) : null
      ]);
    }

    renderMetrics() {
      var s = this.stats;
      var average = "…";
      if (s) {
        average = s.averageBurned === null ? "Not yet available"
          : s.totalBurned > 0n && s.averageBurned < 100000000000000n ? "<" + Format.burned(100000000000000n)
          : Format.burned(s.averageBurned, undefined, 4);
      }
      return h("div.stats-grid", [
        this.renderMetric("Registered names", s ? Format.integer(s.totalNames) : "…", null, "Permanent names on EpixChain", "names"),
        this.renderMetric("Registration fees burned", s ? Format.burned(s.totalBurned) : "…", "EPIX", "Cumulative registration fees", "burned", null, {
          href: Chain.explorerAccountUrl(XID_MODULE_BECH32), label: "View burn transactions ↗"
        }),
        this.renderMetric("Average burn per name", average, "EPIX per registration", "Lifetime mean across all registrations", "average", s && s.averageBurned !== null ? (s.averageApproximate ? "≈ " : "") + Format.burned(s.averageBurned) + " EPIX per registration" : null),
        this.renderMetric("Active TLDs", s ? Format.integer(s.activeTlds) : "…", s ? "of " + Format.integer(s.tlds.length) + " configured" : null, "Accepting new registrations", "tlds")
      ]);
    }

    renderTld(entry) {
      var shareText = entry.names > 0n && entry.share < 0.1 ? "<0.1%" : entry.share.toLocaleString(undefined, { maximumFractionDigits: 1 }) + "%";
      return h("tr", { key: entry.tld }, [
        h("th", { scope: "row", "data-label": "TLD" }, "." + entry.tld),
        h("td.num", { "data-label": "Registered names" }, Format.integer(entry.names)),
        h("td", { "data-label": "Share of names" }, [
          h("div.stat-share", shareText),
          h("div.stats-bar", { "aria-hidden": "true" }, [h("span", { style: "width:" + Math.min(100, entry.share) + "%" })])
        ]),
        h("td.num", { "data-label": "Fees burned (EPIX)" }, Format.burned(entry.burned)),
        h("td", { "data-label": "Registrations" }, [h("span.pill", { classes: { "pill-ok": entry.enabled, "pill-warn": !entry.enabled } }, entry.enabled ? "Open" : "Paused")])
      ]);
    }

    renderDistribution() {
      var self = this, s = this.stats;
      return h("section.card-flush.stats-distribution", { "aria-labelledby": "stats-tld-heading" }, [
        h("div.card-head", [
          h("div", [h("h2", { id: "stats-tld-heading" }, "Names by top-level domain"), h("p.dim.small", "Share of all registered names, ordered by name count.")]),
          h("a.text-link.small", { href: "?Prices", onclick: Page.handleLinkClick }, "Current prices")
        ]),
        s.tlds.length ? h("table.table.table-collapse.stats-table", { "aria-label": "Registration counts and fees burned by top-level domain" }, [
          h("thead", [h("tr", [
            h("th", { scope: "col" }, "TLD"),
            h("th.num", { scope: "col" }, "Registered names"),
            h("th", { scope: "col" }, "Share of names"),
            h("th.num", { scope: "col" }, "Fees burned (EPIX)"),
            h("th", { scope: "col" }, "Registrations")
          ])]),
          h("tbody", s.tlds.map(function (entry) { return self.renderTld(entry); }))
        ]) : h("div.pad.stack-sm", [h("h3", "No top-level domains configured"), h("p", "Domain statistics will appear when a TLD is added to the chain.")])
      ]);
    }

    sortHeading(label, column) {
      var direction = column !== this.sort ? "none" : this.descending ? "descending" : "ascending";
      var disabled = column === "updated" && (!this.updates || !this.updates.size);
      return h("th", { scope: "col", "aria-sort": direction }, [
        h("button.xid-sort", { type: "button", onclick: this.handleSort, "data-sort": column, disabled: disabled }, [
          label, disabled ? null : h("span", { "aria-hidden": "true" }, direction === "none" ? "↕" : this.descending ? "↓" : "↑")
        ])
      ]);
    }

    renderIcons(entry) {
      if (!entry.profile && !entry.identities && !entry.xite) return null;
      var count = entry.identities;
      function icon(glyph, label, number) {
        return h("span.xid-icon", { key: label, role: "img", "aria-label": label, title: label }, [
          glyph, number > 1 ? String(number) : null
        ]);
      }
      return h("span.xid-icons", [
        entry.profile ? icon(Icons.user(), "Profile") : null,
        count ? icon(Icons.link(), count + " active linked " + (count === 1 ? "identity" : "identities"), count) : null,
        entry.xite ? icon(Icons.globe(), "Xite address") : null
      ]);
    }

    renderNames() {
      var self = this;
      var start = this.page * PAGE_SIZE;
      var rows = this.names.slice(start, start + PAGE_SIZE);
      var pages = Math.ceil(this.names.length / PAGE_SIZE);
      return h("div", { key: "results" }, [
        h("table.table.xid-table", { "aria-labelledby": "registered-xids-heading" }, [
          h("thead", [h("tr", [
            this.sortHeading("Name", "name"),
            this.sortHeading("Registered", "block"),
            this.sortHeading("Last updated", "updated")
          ])]),
          h("tbody", rows.map(function (entry) {
            var modified = self.updates && self.updates.get(entry.name);
            var date = modified && new Date(modified * 1000);
            return h("tr", { key: entry.name }, [
              h("th", { scope: "row" }, [h("div.xid-name", [
                h("a.text-link", { href: Page.nameUrl(Chain.DEFAULT_TLD, entry.name), onclick: Page.handleLinkClick }, entry.name + "." + Chain.DEFAULT_TLD),
                self.renderIcons(entry)
              ])]),
              h("td", entry.block == null ? "" : "Block " + Format.block(entry.block)),
              h("td", [date ? h("time", { datetime: date.toISOString(), title: date.toISOString() }, date.toLocaleString()) : null])
            ]);
          }))
        ]),
        pages > 1 ? h("nav.row-between.pad-sm.xid-pages", { "aria-label": "Registered names" }, [
          h("button.btn.btn-sm", { type: "button", onclick: this.previous, disabled: this.page === 0 }, "Previous"),
          h("span.mid", { role: "status" }, "Page " + (this.page + 1) + " of " + Format.integer(pages)),
          h("button.btn.btn-sm", { type: "button", onclick: this.next, disabled: this.page + 1 >= pages }, "Next")
        ]) : null
      ]);
    }

    renderDirectory() {
      var request = this.namesRequest;
      return h("section.card-flush.registered-xids", {
        "aria-labelledby": "registered-xids-heading", "aria-busy": request || this.updatesLoading ? "true" : "false"
      }, [
        h("div.xid-head", [
          h("h2", { id: "registered-xids-heading" }, "Registered .epix names"),
          h("p.mid.small", Page.isEmbedded
            ? "Registration blocks come from EpixChain. Update times come from xID data on this node."
            : "Registration blocks come from EpixChain. Open xID in EpixNet to see local update dates."),
          h("div.xid-legend", [
            h("span", [Icons.user(), "Profile"]),
            h("span", [Icons.link(), "Linked identity"]),
            h("span", [Icons.globe(), "Xite address"])
          ])
        ]),
        request ? h("p.xid-meta", { key: "loading", role: "status" }, [
          this.names ? "Refreshing registered names…" : "Loading registered names…",
          request.names.length ? " " + Format.integer(request.names.length) + " loaded" : null
        ]) : null,
        this.namesError ? h("div.msg.msg-err.row-between.xid-meta", { key: "names-error", role: "alert" }, [
          h("p", this.namesError), h("button.btn.btn-sm", { type: "button", onclick: this.fetchNames }, "Retry names")
        ]) : null,
        this.updatesError ? h("div.msg.msg-err.row-between.xid-meta", { key: "dates-error", role: "alert" }, [
          h("p", this.updatesError), h("button.btn.btn-sm", { type: "button", onclick: this.fetchUpdates }, "Retry dates")
        ]) : null,
        this.names && this.names.length ? this.renderNames() : this.names && !request && !this.namesError
          ? h("p.xid-meta", { key: "empty" }, "No .epix names registered yet.") : null
      ]);
    }

    render() {
      var s = this.stats;
      var refreshing = this.loading || this.updatesLoading || !!this.namesRequest;
      var status = this.loading ? (s ? "Refreshing chain statistics…" : "Loading chain statistics…") : this.refreshedAt ? "Last successful refresh: " : "Statistics have not loaded yet.";
      return h("div.stack.StatsPage", { key: "stats", "aria-busy": refreshing ? "true" : "false" }, [
        h("div.stats-head", [
          h("div.page-head", [h("h1", "Network statistics"), h("p", "Registration activity and fees burned across xID on EpixChain.")]),
          h("button.btn", { type: "button", onclick: this.handleRefresh, disabled: refreshing }, refreshing ? "Refreshing…" : "Refresh data")
        ]),
        h("p.stats-meta", { role: "status", "aria-live": "polite", "aria-atomic": "true" }, [
          status,
          !this.loading && this.refreshedAt ? h("time", { datetime: this.refreshedAt.toISOString() }, this.refreshedAt.toLocaleString()) : null
        ]),
        this.error ? h("div.msg.msg-err.row-between", { role: "alert" }, [h("p", this.error), h("button.btn.btn-sm", { type: "button", onclick: this.handleRefresh, disabled: this.loading }, "Retry")]) : null,
        (s || this.loading) ? this.renderMetrics() : null,
        s && s.totalNames === 0n ? h("div.card.stack-sm", [
          h("h2", "No registrations yet"),
          h("p.mid", "Totals will update after the first name is registered. Refresh to check for new registrations."),
          h("a.text-link", { href: "?Prices", onclick: Page.handleLinkClick }, "Explore registration prices")
        ]) : null,
        this.renderDirectory(),
        s ? this.renderDistribution() : null,
        s ? h("p.dim.small", "Totals come from the chain's registration counters. Fees burned exclude network gas fees. The average is the lifetime total divided by registered names, rounded to four decimal places.") : null
      ]);
    }
  }

  StatsPage.summarize = summarize;
  window.StatsPage = StatsPage;
})();
