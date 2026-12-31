# xID

Decentralized identity and naming for EpixChain, served as an EpixNet xite.
Register human-readable names, manage profiles, configure DNS records and link
EpixNet identity addresses to a name, all on-chain.

This xite is the shared directory for private channels. Each linked identity
with channels enabled publishes its public key bundle under
`data/users/<name>.epix/`. The same bundle serves all apps. Each channel
xite hosts its own anonymous message pool. See
[Private channels for Xites](https://github.com/EpixZone/EpixNet/blob/main/docs/channels.md).

Address: `epix1xauthduuyn63k6kj54jzgp4l8nnjlhrsyaku8c`

## Features

### Name registration

- Register `name.epix` names from the UI
- Availability and fee shown as you type
- Length-based pricing, pulled from the chain's TLD config
- All registration fees are burned
- Names are permanent and do not expire
- Both registration entry points share the Clear name card, with the current
  name fee, network-fee estimate, exact EPIX balance, and funding help together.
  Editing a name discards its previous quote immediately. Each valid name is
  priced through `getRegistrationFee`; no registration tiers are hardcoded.
- A registration refreshes its quote before the wallet request and stops if
  the price changed. Amounts use integer base units for affordability checks.
  The wallet chooses the final network fee, and the chain's registration fee
  is not locked while a wallet approval is pending.
- From EpixChain v0.7.6 a registration is two wallet approvals: `commitName`
  with `sha256(name, 0x00, tld, 0x00, owner, secret)`, which hides the name,
  then `register(name, tld, secret)` once the latest block is past the
  commitment. The secret is kept in memory (and localStorage where allowed),
  so a registration stopped after the first approval continues from the
  second for about a day. The network-fee estimate covers both, with a
  10 million gas allowance for the registration, which can only be estimated
  after its commitment. Before the upgrade height the chain has no
  `getNameCommit`, and the page sends the old one-transaction registration.

### Name management

- **My Names**: every name the wallet owns, ten per page
- **Primary name**: mark one name as the primary for reverse resolution
- **Transfer**: move a name to another address (irreversible)

### Search and resolution

- **Name search**: accepts a name or full `name.epix`, with owner and fee
- **Forward resolve**: name to owner (EVM and bech32), avatar and bio
- **Reverse resolve**: every name owned by a `0x...` or `epix1...` address,
  following the chain's pagination cursor and showing ten results per page
- **Identity reverse lookup**: the name linked to an EpixNet identity address

### Profiles

- Open **My Names**, choose a name, then select **Add photo** or **Change photo**
  in the Profile card. Use **Edit** to change the picture and bio together.
  In EpixNet, choose a JPEG, PNG or WebP photo up to 8 MiB. Check the square
  crop and choose the linked xID for this name if prompted. The preview stays
  on your device. You can also use an avatar URL or remove the picture.
- **Publish photo and save** asks EpixNet to publish a public PNG up to
  256 × 256 pixels to the xID Lockr. Only the cropped pixels are sent.
  Publishing replaces this name's previous upload and may break the old link,
  even if you decline the subsequent wallet request. Retry **Save Profile**
  in the same editor to reuse the published picture.
- If no peer confirms a copy, choose **Retry publishing** or **Use locally
  hosted picture**. The latter lets your wallet save the link while your
  node is the only known source. Keep this node online until another peer
  saves your picture.
- Your wallet confirms the profile update. The chain stores the photo's
  EpixNet link with a digest that identifies this version. Other xites fetch
  and seed individual pictures on demand. Removing the link from your profile
  does not erase public copies.
- The public xID Lockr address is
  `epix1da5w4e578naeam55ww0uz4mfm0qplh9khr0vdff4et43ag0rykaqaza802`.
- Avatar URL and bio per name, stored on-chain through the xID precompile
- Search and profile views request 56px Gravatars for their 56px image slots.
  For other readable images, xID downloads the source once to create a square
  thumbnail with a center crop and Lanczos3 filtering. Each browser caches up
  to 32 PNG thumbnails for one day. Changing the URL selects a new image.
  If a host refuses cross-origin image access, xID retries with an ordinary
  image request and remembers to use that host's original image for that URL.
  [Gravatar sizing](https://docs.gravatar.com/sdk/images/#size),
  [vendored Pica 10.0.3 (MIT)](https://github.com/nodeca/pica/tree/10.0.3)
- Markdown bio editor with Bold, Italic, Heading, List, Quote, Code and Link
  controls, keyboard shortcuts, and a Write/Preview toggle
- Preview, saved profiles and search results use the same formatted display
- Bio size counter enforces the module's 512-byte limit, including formatting;
  avatar URLs are limited to 256 bytes
- Raw HTML stays text and image markup displays its alt text. Links are checked
  before rendering; profile markup cannot inject HTML or load embedded media.

Markdown is stored as source text. The parser is vendored
[Marked 15.0.12](https://github.com/markedjs/marked/tree/v15.0.12), under the MIT
license in `js/lib/marked.LICENSE.txt`. Its tokens are rendered as a small set
of maquette elements, without inserting generated HTML.

### Xite and other records

- **EpixNet xite** is the first and default record type (65280). A setup guide
  explains how to point a name to a published xite. Paste the full `epix1…`
  address or its EpixNet URL and check the preview before saving. Both legacy
  addresses (43 characters, Bech32) and hybrid addresses (63 characters,
  Bech32m) work. The record stores the address alone. Visitors need a node
  that supports the target format. Wallets and linked identities keep their
  existing account format.
- A, AAAA, NS, CNAME, MX, TXT and SRV include descriptions and examples.
  These are on-chain settings. This app does not provide public DNS hosting;
  a service must support reading xID records to use them.
- One value per record type, with edit, replace and delete actions.
- Optional TTL uses the chain default at `0`, or 60 to 604800 seconds.

### Linked identities

- Link an EpixNet identity address to a name, with an optional label
- Revoke an identity; revoked entries stay visible with their revoke date
  (or block number for older records)
- A name holds up to 32 identity records, active and revoked together. The
  owner sees "N of 32 identity records". A revoked identity can be removed to
  free its slot, after a confirmation. Its old signed content no longer shows
  as signed by the name, and the key can only be linked to the same name again.
- At the limit, linking a new address stops before the wallet opens and says
  to remove a revoked identity (or to revoke one and then remove it). Linking
  an address the name already lists still works. The limit is
  `XidContract.MAX_LINKED_IDENTITIES`, matching the chain's
  `MaxLinkedIdentitiesPerName`.
- Each name has a shared 512 KiB limit for channel key bundles and the
  signed user manifest. That leaves an average of 16 KiB for each of the
  chain's 32 identity records. Files left by removed devices still count.
  The same limit applies to new clones. Profile and DNS limits are unchanged.
- Storage grows with published files. The quota reserves no space. In a
  [v6 publication test](https://github.com/EpixZone/EpixNet-xAuth/pull/27),
  a single device used 10,176 bytes including its manifest. At that size,
  a full copy for one million single-device names would contain about
  10.2 GB across two million files, before filesystem and index overhead.
- From EpixChain v0.7.6 linking needs the identity's signature over a
  statement naming the chain, name, owner and identity. The page asks this
  node for it with the `identityLinkProof` command, so an identity can only be
  linked from the computer that holds it (an older node, or one without the
  key, gets a plain message before the wallet opens). Re-linking an identity
  that is active on the name, to change its label or commitment, sends no
  signature and works from anywhere.
- The content root is computed from the active identities
- The node sends users here with `?linkIdentity=<address>&returnTo=/<xite>/`
  to link the identity it just minted. The page shows a three-step wizard
  (connect wallet, choose or register a name, link and return). EpixTalk and
  EpixPost are identified by name, and registration keeps the return context.
- A primary name is preselected but requires confirmation. The wizard checks
  the exact active identity on-chain and the local certificate before returning.
  An incomplete confirmation offers retry; a pre-existing local certificate
  offers a manual return because it cannot prove the originating xite's selection.

### Prices and stats

- Price tiers for every TLD and a fee calculator
- Registered names, total fees burned, lifetime average burn per name and active
  TLDs, with a per-TLD distribution and last successful refresh time
- Refresh failures preserve the last successful snapshot. Totals come from the
  chain's counters, with a link to the xID module account's burn transactions.
- Stats lists every registered `.epix` name, ten per page. The highest
  registration block comes first. Select Name, Registered or Last updated
  to sort the full list. Select the same heading again to reverse the order.
- Icons show a profile, an active linked identity or a xite address. A number
  beside the link icon counts multiple active identities. Select a name for
  its details. Back to Stats keeps the page and sort order.
- EpixChain returns names alphabetically. Stats follows the pagination cursor
  from `/xid/v1/state_snapshot` before sorting. Paging and sorting reuse the
  results. Refresh data reads the chain again.
- Last updated comes from the name's signed user manifest on the local
  EpixNet node. Publishing or regenerating an identity bundle can change it.
  Dates refresh when user data arrives or the node reconnects. Missing dates
  stay blank and sort last in both directions.

## Wallets

Wallet discovery uses [epixkit](https://github.com/EpixZone/epixkit): every
installed EIP-6963 wallet shows up in the picker, and only installed ones. In
the EpixNet browser the built-in Epix Wallet is listed first. Reads go to the
node's configured EVM RPC list with failover. Writes are simulated against the
node first, so a revert reason is shown without the wallet ever opening.

## Layout

```
index.html            page shell, script order
content.json          xite manifest, distribution rules and directory include
css/all.css           stylesheet on the Epix UI kit tokens (indigo accent)
img/                  logo and favicon
js/lib/               vendored libraries: maquette, epixframe, epixkit, ethers v6
js/utils/             Text, Bech32, Format, Rest and the shared xite helpers
js/wallet/            Chain, TxErrors, XidContract, TxState, Wallet
js/RegistrationCard.js shared form, costs, recovery messages and funding help
js/Icons.js           inline SVG icons
js/Layout.js          sidebar shell
js/pages/             one class per page
js/XidApp.js          the app: boot, routing, wrapper messages
data/users/           user content rules for the key bundles (signed include)
data-default/         template used when the xite is cloned
archive/react/        the previous React source, kept until the publish lands
```

Routes are query strings: `?` (Register), `?Search`, `?MyNames`,
`?Name/<tld>/<name>`, `?Prices`, `?Stats`, `?LinkIdentity`.

## Development

There is no build step. Add the folder as an owned xite on a node (or copy the
files into the xite's data directory) and reload. The wrapper supplies the
chain endpoints through `serverInfo`; a copy opened outside the wrapper falls
back to the public endpoints after two seconds.

Run the regression suite with Node.js 18 or later. It uses built-in test tools
and the vendored libraries, with mocked network and wallet interactions:

```sh
node --test tests/*.test.cjs
```

The suite covers lookups and pagination, registration and return-flow recovery,
record validation, Markdown rendering and editing, transaction errors, stale
account reads, routing and stats.
Local tests do not submit transactions. For an end-to-end release check, use an
owned test name and an EpixNet node to confirm wallet signing, certificate
selection and return navigation from EpixTalk or EpixPost.

The browser regression checks both registration flows against a running node
serving the current checkout. Install Playwright and its Chromium browser in
your test environment, then run:

```sh
EPIX_PLAYWRIGHT_MODULE=/absolute/path/to/playwright \
  node tests/registration-browser.cjs --run-live
```

The linked identities checks need no node. They serve this checkout from a
local static server, block all other requests, and save screenshots of the
identities card at 390px and 1280px in light and dark:

```sh
EPIX_PLAYWRIGHT_MODULE=/absolute/path/to/playwright \
  node tests/identities-browser.cjs
```

Screenshots go to `test-results/identities-browser` unless
`EPIX_XAUTH_BROWSER_OUTPUT` is set.

`EPIX_XAUTH_URL` overrides the local xAuth URL. Screenshots and results go to
`test-results/registration-browser` unless `EPIX_XAUTH_BROWSER_OUTPUT` is set.
The live-read cases compare displayed fees with independent current-chain
queries at several name lengths. The remaining cases simulate wallet states,
transactions, and node confirmation in an isolated browser. They never sign,
broadcast, spend EPIX, or write a real identity certificate.

When the bundle quota changes, update both `data/users/content.json` and
`data-default/users/content-default.json`. Before publishing, the owner must
re-sign the user directory include and the root manifest that lists the clone
template. Nodes enforce the new quota once they receive the signed update.

Signing needs the owner key, which is not in this repository:

```
epix-server siteSign epix1xauthduuyn63k6kj54jzgp4l8nnjlhrsyaku8c <OWNER_PRIVATEKEY> --full
```

## License

MIT
