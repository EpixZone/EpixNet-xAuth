// The xID precompile: reads through the node's RPC, writes through the
// connected wallet after an eth_call pre-flight against the node (wallets
// proxy eth_call and may swallow revert data; the node returns the clean
// Error(string) reason). A failed simulation never reaches the wallet.
(function () {
  var ADDRESS = "0x0000000000000000000000000000000000000900";
  var ZERO = "0x0000000000000000000000000000000000000000";
  var ABI = [
    "function register(string name, string tld) returns (bool success)",
    "function transferName(string name, string tld, address newOwner) returns (bool success)",
    "function updateProfile(string name, string tld, string avatar, string bio) returns (bool success)",
    "function setDNSRecord(string name, string tld, uint16 recordType, string value, uint32 ttl) returns (bool success)",
    "function deleteDNSRecord(string name, string tld, uint16 recordType) returns (bool success)",
    "function linkIdentity(string name, string tld, string identityAddress, string label, string rlnCommitment) returns (bool success)",
    "function unlinkIdentity(string name, string tld, string identityAddress) returns (bool success)",
    "function removeIdentity(string name, string tld, string identityAddress) returns (bool success)",
    "function setPrimaryName(string name, string tld) returns (bool success)",
    "function resolve(string name, string tld) view returns (address owner)",
    "function reverseResolve(address addr) view returns (string name, string tld)",
    "function reverseResolveBech32(string bech32Addr) view returns (string name, string tld)",
    "function reverseResolveByIdentity(string identityAddress) view returns (string name, string tld, bool found)",
    "function getProfile(string name, string tld) view returns (string avatar, string bio)",
    "function getDNSRecord(string name, string tld, uint16 recordType) view returns (string value, uint32 ttl)",
    "function getRegistrationFee(string name, string tld) view returns (uint256 fee)",
    "function getLinkedIdentities(string name, string tld) view returns (string[] addresses, string[] labels, uint64[] addedAts, bool[] actives, uint64[] revokedAts, int64[] revokedAtTimes)",
    "function getPrimaryName(address owner) view returns (string name, string tld)",
    "function getContentRoot(string name, string tld) view returns (string root, uint64 updatedAt)",
    "event NameRegistered(address indexed owner, string name, string tld)",
    "event NameTransferred(address indexed from, address indexed to, string name, string tld)",
    "event ProfileUpdated(address indexed owner, string name, string tld)",
    "event DNSRecordSet(string name, string tld, uint16 recordType, string value)",
    "event DNSRecordDeleted(string name, string tld, uint16 recordType)",
    "event IdentityLinked(string name, string tld, string identityAddress, string label)",
    "event IdentityUnlinked(string name, string tld, string identityAddress)",
    "event IdentityRemoved(string name, string tld, string identityAddress)",
    "event PrimaryNameSet(address indexed owner, string name, string tld)",
    "event ContentRootUpdated(string name, string tld, string root)"
  ];

  var DNS_RECORD_TYPES = [
    { type: 65280, label: "EPIXNET", title: "EpixNet xite (recommended)", field: "Xite address or URL", placeholder: "epix1... or your full EpixNet xite URL", help: "Point your name to a published xite. EpixNet uses this address when someone opens your name.", example: "Copy the epix1... xite address from its URL in EpixNet, or paste the full URL here." },
    { type: 1, label: "A", title: "A · IPv4 address", field: "IPv4 address", placeholder: "93.184.216.34", help: "Store the IPv4 address of a web server.", example: "Example: 93.184.216.34" },
    { type: 28, label: "AAAA", title: "AAAA · IPv6 address", field: "IPv6 address", placeholder: "2001:db8::1", help: "Store the IPv6 address of a web server.", example: "Example: 2001:db8::1" },
    { type: 5, label: "CNAME", title: "CNAME · Hostname alias", field: "Target hostname", placeholder: "www.example.com", help: "Store another hostname as the target for this name.", example: "Enter a hostname, without https:// or a page path." },
    { type: 16, label: "TXT", title: "TXT · Text or verification", field: "Text value", placeholder: "site-verification=your-code", help: "Store text such as a verification code or service policy.", example: "Paste the exact value your service provides. The service must support reading xID records." },
    { type: 15, label: "MX", title: "MX · Mail server", field: "Priority and mail hostname", placeholder: "10 mail.example.com", help: "Store a mail server hostname with its delivery priority. Lower numbers have higher priority.", example: "Example: 10 mail.example.com. This does not create an email account or configure Epix Mail." },
    { type: 2, label: "NS", title: "NS · Name server", field: "Name server hostname", placeholder: "ns1.example.com", help: "Store the hostname of a name server.", example: "Example: ns1.example.com. Saving this does not delegate the name in public DNS." },
    { type: 33, label: "SRV", title: "SRV · Service endpoint", field: "Priority, weight, port, and hostname", placeholder: "10 5 5060 sip.example.com", help: "Store a service location with priority, weight, port, and hostname.", example: "Example: 10 5 5060 sip.example.com. Use values supplied by your service." }
  ];

  // Identity limits, kept equal to the chain constants in EpixChain
  // x/xid/types/validation.go: MaxLinkedIdentitiesPerName,
  // MaxIdentityLabelLength and MaxIdentityAddressLength.
  var MAX_LINKED_IDENTITIES = 32;
  var MAX_IDENTITY_LABEL_BYTES = 64;
  var MAX_IDENTITY_ADDRESS_BYTES = 128;

  function utf8Length(value) {
    return new TextEncoder().encode(String(value || "")).length;
  }

  window.XidContract = {
    ADDRESS: ADDRESS,
    ZERO: ZERO,
    ABI: ABI,
    MAX_LINKED_IDENTITIES: MAX_LINKED_IDENTITIES,
    MAX_IDENTITY_LABEL_BYTES: MAX_IDENTITY_LABEL_BYTES,
    MAX_IDENTITY_ADDRESS_BYTES: MAX_IDENTITY_ADDRESS_BYTES,
    DNS_RECORD_TYPES: DNS_RECORD_TYPES,
    iface: null,

    recordInfo: function (type) {
      return DNS_RECORD_TYPES.find(function (r) { return r.type === Number(type); }) || DNS_RECORD_TYPES[0];
    },

    // Accept the address or a copied local/gateway URL, but store only the
    // xite address that EpixNet's resolver expects in an EPIXNET record.
    xiteAddress: function (input) {
      var value = String(input || "").trim();
      if (Bech32.isBech32Address(value)) return value;
      try {
        var url = new URL(value, "http://localhost");
        if (!/^(https?|epix):$/.test(url.protocol)) return null;
        // The native browser uses https://<address>.epix/; epix:// links
        // and raw-address hosts also identify the xite in the hostname.
        var host = url.hostname.toLowerCase();
        var addressHost = host.endsWith(".epix") ? host.slice(0, -5) : host;
        if (Bech32.isBech32Address(addressHost)) return addressHost;
        // A native xite host must not be replaced by an address-shaped
        // page path. Only ordinary HTTP gateways use the first path part.
        if (url.protocol === "epix:" || host.endsWith(".epix") || (host.indexOf("epix1") === 0 && host.indexOf(".") === -1)) return null;
        var part = decodeURIComponent(url.pathname).split("/").filter(Boolean)[0];
        return Bech32.isBech32Address(part) ? part : null;
      } catch (e) { return null; }
    },

    recordValue: function (type, input) {
      var value = Number(type) === 16 ? String(input || "") : String(input || "").trim();
      var error = "";
      if (Number(type) === 65280) {
        value = this.xiteAddress(value) || "";
        if (!value) error = "Enter a valid epix1... xite address or paste its EpixNet URL.";
      } else if (!value.trim()) error = "Enter a value for this record.";
      else if (Number(type) === 1 && !/^(\d{1,3}\.){3}\d{1,3}$/.test(value)) error = "Enter four IPv4 numbers separated by dots, such as 93.184.216.34.";
      else if (Number(type) === 1 && value.split(".").some(function (n) { return Number(n) > 255; })) error = "Each IPv4 number must be between 0 and 255.";
      else if (Number(type) === 28) {
        try { if (value.indexOf(":") === -1) throw new Error(); new URL("http://[" + value + "]/"); }
        catch (e) { error = "Enter a valid IPv6 address, such as 2001:db8::1."; }
      }
      if (new TextEncoder().encode(value).length > 1024) error = "Record values can contain up to 1,024 bytes.";
      return { value: value, error: error };
    },

    recordTtlError: function (value) {
      var ttl = Number(value);
      return !String(value).trim() || !Number.isInteger(ttl) || (ttl !== 0 && (ttl < 60 || ttl > 604800))
        ? "Use 0 for the default, or 60 to 604800 seconds (7 days)." : "";
    },

    interface: function () {
      if (!this.iface) this.iface = new ethers.Interface(ABI);
      return this.iface;
    },

    // A view call through the node, with endpoint failover. Returns the raw
    // ethers Result (index into it, or read named outputs).
    read: function (fn, args) {
      return Chain.withRpc(function (provider) {
        var contract = new ethers.Contract(ADDRESS, ABI, provider);
        return contract[fn].apply(contract, args || []);
      });
    },

    // Uses the RPC's gas estimate and current fee ceiling. The wallet still
    // sets the final transaction fee; an unavailable estimate is never zero.
    estimateNetworkFee: function (fn, args, from) {
      var data = this.interface().encodeFunctionData(fn, args || []);
      return Chain.withRpc(async function (provider) {
        var values = await Promise.all([
          provider.estimateGas({ from: from, to: ADDRESS, data: data }),
          provider.getFeeData()
        ]);
        var gas = values[0], fees = values[1] || {};
        var price = fees.maxFeePerGas === null || fees.maxFeePerGas === undefined ? fees.gasPrice : fees.maxFeePerGas;
        if (typeof gas !== "bigint" || gas <= 0n || typeof price !== "bigint" || price < 0n) {
          throw new Error("The network fee estimate is unavailable.");
        }
        return gas * price;
      });
    },

    checkRegistrationFee: async function (args, quoted) {
      if (typeof quoted !== "bigint" || quoted < 0n) {
        throw new Error("Review the current registration fee before trying again.");
      }
      var current = await this.read("getRegistrationFee", args);
      if (typeof current !== "bigint" || current < 0n) throw new Error("The current registration fee is unavailable.");
      if (current !== quoted) {
        var error = new Error("The registration price changed. Review the updated fee before confirming.");
        error.code = "REGISTRATION_FEE_CHANGED";
        error.currentFee = current;
        throw error;
      }
    },

    // getLinkedIdentities' six parallel arrays -> one object per identity.
    peersFrom: function (result) {
      var out = [];
      if (!result || !result[0]) return out;
      for (var i = 0; i < result[0].length; i++) {
        out.push({
          address: result[0][i],
          label: result[1][i],
          addedAt: result[2][i],
          active: result[3][i],
          revokedAt: result[4][i],
          revokedAtTime: result[5][i]
        });
      }
      return out;
    },

    // How many identity records a name holds. Active and revoked records both
    // count toward the limit; only removing a revoked one frees a slot.
    identitySlots: function (peers) {
      var list = peers || [];
      var revoked = list.filter(function (p) { return !p.active; }).length;
      return { used: list.length, max: MAX_LINKED_IDENTITIES, revoked: revoked, active: list.length - revoked, full: list.length >= MAX_LINKED_IDENTITIES };
    },

    // Why `address` cannot be linked to a name holding `peers`, or "". An
    // address the name already has a record for (active or revoked) does not
    // add a record, so it can always be linked again.
    linkLimitError: function (peers, address) {
      var slots = this.identitySlots(peers);
      if (!slots.full) return "";
      if ((peers || []).some(function (p) { return p.address === address; })) return "";
      if (slots.revoked > 0) {
        return "This name has " + slots.used + " of " + slots.max + " identity records, the most it can hold. Remove a revoked identity to free a slot, then link again.";
      }
      return "This name has " + slots.used + " of " + slots.max + " identity records and all of them are active. Revoke one you no longer use, then remove it to free a slot.";
    },

    // Checks the chain also makes, so a bad label or address is caught here.
    identityInputError: function (address, label) {
      if (utf8Length(address) > MAX_IDENTITY_ADDRESS_BYTES) return "This identity address is too long. It can be up to " + MAX_IDENTITY_ADDRESS_BYTES + " bytes.";
      if (utf8Length(label) > MAX_IDENTITY_LABEL_BYTES) return "This label is too long. Use up to " + MAX_IDENTITY_LABEL_BYTES + " bytes.";
      return "";
    },

    // Remove a revoked identity record from a name (owner only). The chain
    // refuses an active one; revoke it with unlinkIdentity first.
    removeIdentity: function (name, tld, address, onStatus) {
      return this.write("removeIdentity", [name, tld, address], onStatus);
    },

    // Simulate against the node, then send through the wallet and wait for
    // the receipt. `onStatus(status, hash?)` is called at every transition.
    write: async function (fn, args, onStatus, options) {
      var notify = onStatus || function () {};
      var data = this.interface().encodeFunctionData(fn, args || []);
      var from = Wallet.address, raw = Wallet.raw;
      var quoted = fn === "register" && options && options.registrationFee !== undefined;
      var assertWallet = function () {
        if (!from || !Wallet.address || Wallet.address.toLowerCase() !== String(from).toLowerCase() || Wallet.raw !== raw) {
          throw new Error("Your wallet changed. Review the details and try again.");
        }
      };
      if (!from) throw new Error("Connect your wallet first.");
      notify("simulating");
      if (quoted) {
        await this.checkRegistrationFee(args, options.registrationFee);
        assertWallet();
        var balance = await Chain.withRpc(function (provider) { return provider.getBalance(from); });
        if (typeof balance !== "bigint" || balance < 0n) throw new Error("Could not check your EPIX balance. Try again.");
        var networkFee = null;
        if (balance >= options.registrationFee) {
          try { networkFee = await this.estimateNetworkFee(fn, args, from); }
          catch (error) { /* The mandatory simulation below still checks spendable funds. */ }
        }
        assertWallet();
        var required = options.registrationFee + (networkFee === null ? 0n : networkFee);
        if (balance < required) {
          var low = new Error("Your wallet does not have enough EPIX on Epix for this registration.");
          low.code = "REGISTRATION_BALANCE_LOW";
          low.balance = balance;
          low.registrationFee = options.registrationFee;
          low.networkFee = networkFee;
          low.required = required;
          throw low;
        }
      }
      await Chain.withRpc(function (provider) {
        return provider.call({ from: from, to: ADDRESS, data: data });
      });
      // Set the gas limit here, with a margin, instead of leaving it to ethers,
      // which sends the bare estimate. A write can need a little more gas than
      // an estimate made a moment earlier when the chain moved in between, and
      // wallets such as MetaMask use the gas limit a page asks for as is. With
      // no estimate, ethers and the wallet decide as before.
      var gasLimit = null;
      try {
        var estimate = await Chain.withRpc(function (provider) {
          return provider.estimateGas({ from: from, to: ADDRESS, data: data });
        });
        if (typeof estimate === "bigint" && estimate > 0n) gasLimit = estimate * 13n / 10n;
      } catch (error) { /* the simulation above already passed */ }
      assertWallet();
      notify("pending");
      var signer = await Wallet.signer();
      if (quoted) await this.checkRegistrationFee(args, options.registrationFee);
      assertWallet();
      if (Wallet.chainOk === false) throw new Error("Switch your wallet to the Epix network.");
      if (signer.getAddress && (await signer.getAddress()).toLowerCase() !== String(from).toLowerCase()) {
        throw new Error("Your wallet changed. Review the details and try again.");
      }
      assertWallet();
      var contract = new ethers.Contract(ADDRESS, ABI, signer);
      // Bind the reviewed account and network into the request as well as
      // checking them above. A last-moment wallet switch must not reroute it.
      var overrides = { from: from, chainId: Chain.ID };
      if (gasLimit !== null) overrides.gasLimit = gasLimit;
      var tx = await contract[fn].apply(contract, (args || []).concat([overrides]));
      notify("confirming", tx.hash);
      var receipt = await tx.wait();
      if (!receipt || receipt.status !== 1) throw new Error("Transaction failed");
      notify("success", tx.hash);
      return receipt;
    },

    recordLabel: function (type) {
      for (var i = 0; i < DNS_RECORD_TYPES.length; i++) {
        if (DNS_RECORD_TYPES[i].type === type) return DNS_RECORD_TYPES[i].label;
      }
      return String(type);
    },

    recordPlaceholder: function (type) {
      for (var i = 0; i < DNS_RECORD_TYPES.length; i++) {
        if (DNS_RECORD_TYPES[i].type === type) return DNS_RECORD_TYPES[i].placeholder;
      }
      return "Value";
    }
  };
})();
