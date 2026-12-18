// Only on-chain registrations create rows. Local manifests supply optional
// publication dates independently, including for names on later pages.
(function () {
  // Keep only the fields needed by Stats. No profile images or linked xites
  // are requested while browsing the registry.
  function summary(domain) {
    var record = domain.record;
    var label = Text.nameInput(record.name);
    if (!label.valid || label.name !== record.name) throw new Error("Invalid registered name.");
    var profile = domain.profile || {};
    var hasProfile = [profile.avatar, profile.bio].some(function (value) {
      return typeof value === "string" && value.trim();
    }) || (Array.isArray(profile.metadata) && profile.metadata.length > 0);
    var target = (domain.dns_records || []).find(function (r) {
      return r && (r.record_type === 65280 || r.record_type === "65280");
    });
    var block = record.registered_at;
    var validBlock = typeof block === "string" ? /^\d+$/.test(block) : Number.isSafeInteger(block) && block >= 0;
    return {
      name: label.name,
      block: validBlock ? BigInt(block) : null,
      profile: hasProfile,
      identities: (domain.identities || []).filter(function (id) { return id && id.active === true; }).length,
      xite: !!target && typeof target.value === "string" && Bech32.isBech32Address(target.value)
    };
  }

  class XidDirectory {
    constructor() {
      this.names = [];
      this.seen = new Set();
      this.cursors = new Set();
      this.key = "";
      this.complete = false;
    }

    async loadNext() {
      if (this.complete) return;
      var res = await Rest.snapshot(this.key);
      var data = res.ok && res.data;
      var pagination = data && data.pagination;
      if (!pagination || typeof pagination !== "object" || Array.isArray(pagination) ||
          !Array.isArray(data.domains) || (pagination.next_key != null && typeof pagination.next_key !== "string")) {
        throw new Error("Invalid registration page.");
      }
      var next = pagination.next_key || "";
      if (next && (this.cursors.has(next) || !data.domains.length)) throw new Error("Invalid registration cursor.");

      // Validate the page before advancing, so a retry starts at the same key.
      var entries = [];
      for (var domain of data.domains) {
        var record = domain && domain.record;
        if (!record || typeof record.tld !== "string" || !record.tld) throw new Error("Invalid registration.");
        if (record.tld === Chain.DEFAULT_TLD) entries.push(summary(domain));
      }
      for (var entry of entries) {
        if (this.seen.has(entry.name)) continue;
        this.seen.add(entry.name);
        this.names.push(entry);
      }
      if (next) this.cursors.add(next);
      this.key = next;
      this.complete = !next;
    }

    static async updates() {
      if (!Page.isEmbedded) throw new Error("Open this xite in EpixNet to see update dates.");
      // Wrapper requests can remain unresolved if the websocket disconnects
      // mid-query. Release the loading state so retry/reconnect can recover.
      var timer, rows;
      try {
        rows = await Promise.race([
          Page.cmd("fileQuery", { dir_inner_path: "data/users/*/content.json", query: "" }),
          new Promise(function (_, reject) {
            timer = setTimeout(function () { reject(new Error("The xID data directory did not respond. Please try again.")); }, 15000);
          })
        ]);
      } finally {
        clearTimeout(timer);
      }
      if (!Array.isArray(rows)) throw new Error("Could not read the xID data directory.");

      var dates = new Map();
      rows.forEach(function (row) {
        if (!row || typeof row.inner_path !== "string") return;
        // fileQuery returns the matched directory as inner_path, not the
        // manifest's own inner_path field. Ignore unrelated folders/files.
        var label = Text.nameInput(row.inner_path);
        if (!label.valid || row.inner_path !== label.name + "." + label.tld ||
            !Number.isFinite(row.modified) || row.modified <= 0) return;
        if (!row.files || typeof row.files !== "object" || Array.isArray(row.files) ||
            !Object.keys(row.files).some(function (file) { return /^data(?:-[0-9a-z]+)?\.json$/.test(file); })) return;
        var date = new Date(row.modified * 1000);
        if (!Number.isFinite(date.getTime())) return;
        if (row.modified > (dates.get(label.name) || 0)) dates.set(label.name, row.modified);
      });
      return dates;
    }
  }

  window.XidDirectory = XidDirectory;
})();
