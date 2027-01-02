// Name detail: owner and primary status, profile, linked identities with the
// content root, DNS records, and (owner only) transfer.
(function () {
  function txLine(prefix, tx) {
    if (!tx.hash) return null;
    return h("p.tx-line", [
      prefix,
      h("a.text-link", { href: tx.explorerUrl, target: "_blank", rel: "noreferrer" }, tx.hash.slice(0, 16) + "...")
    ]);
  }

  function errLine(tx) {
    return tx.errorText ? h("p.text-err.small", { role: "alert" }, tx.errorText) : null;
  }

  // A failed write in plain words, with the chain's own text under
  // Technical details (the same box the registration card uses).
  function errBox(tx, key) {
    if (!tx.errorText) return null;
    var friendly = tx.friendlyErrorText || tx.errorText;
    return h("div.registration-error.msg.msg-err.stack-sm", { key: key, role: "alert" }, [
      h("p", friendly),
      tx.errorDetails && tx.errorDetails !== friendly ? h("details", [
        h("summary", "Technical details"),
        h("pre.registration-technical", tx.errorDetails)
      ]) : null
    ]);
  }

  class ProfileSection {
    constructor(page) {
      this.page = page;
      this.editing = false;
      this.editAvatar = "";
      this.editBio = "";
      this.previewing = false;
      this.linkOpen = false;
      this.linkUrl = "";
      this.selection = { start: 0, end: 0 };
      this.restoreSelection = false;
      this.restoreEditFocus = false;
      this.tx = new TxState();
      this.clearPhoto();
      ["handlePhoto", "handleRemovePhoto", "handleUndoPhoto", "handleSelectIdentity", "handleUseLocalPhoto",
        "handleEdit", "handleEditNode", "handleCancel", "handleSave", "handleAvatarInput", "handleBioInput",
        "handleBioSelection", "handleBioNode", "handleBioKey", "handleFormat", "handleToolMouseDown",
        "handlePreview", "handleWrite", "handleLinkToggle", "handleLinkUrlInput", "handleLinkNode", "handleLinkKey", "handleInsertLink", "handleRetry"].forEach(function (key) {
        this[key] = this[key].bind(this);
      }, this);
    }

    reset() {
      this.clearPhoto();
      this.editing = this.previewing = this.linkOpen = false;
      this.restoreSelection = this.restoreEditFocus = false;
      this.linkUrl = "";
      this.bioElement = null;
      this.tx.reset();
    }
    handleEdit() { return this.beginEdit(false); }
    beginEdit(photoOnly) {
      if (!this.page.isOwner() || this.page.profileLoading || this.page.profileError) return false;
      this.clearPhoto();
      this.photoOnly = photoOnly;
      this.editAvatar = this.page.avatar;
      this.editBio = this.page.bio;
      this.previewing = this.linkOpen = false;
      this.linkUrl = "";
      this.selection = { start: this.editBio.length, end: this.editBio.length };
      this.editing = true;
      this.restoreSelection = !photoOnly;
      this.restoreEditFocus = false;
      this.tx.reset();
      Page.render();
      return false;
    }
    handleEditNode(element) {
      if (this.restoreEditFocus && !element.disabled) { this.restoreEditFocus = false; element.focus(); }
    }
    handleCancel() { if (!this.busy) { this.clearPhoto(); this.editing = false; this.restoreEditFocus = true; Page.render(); } return false; }
    handleRetry() { this.page.loadProfile(); return false; }
    clearPhoto() {
      this.photoTask = null;
      this.photo = "";
      this.photoAttached = false;
      this.localPhotoUrl = "";
      this.photoError = "";
    }
    get busy() { return this.tx.isBusy || !!this.photoTask; }
    get needsUpload() { return !!this.photo && !this.photoAttached; }
    get directory() { return this.page.name + "." + this.page.tld; }
    get needsIdentity() { return !!this.photo && Page.site_info?.xid_directory !== this.directory; }
    get canChoosePhoto() {
      return Page.isEmbedded && this.page.tld === "epix" && /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(this.page.name);
    }

    setAvatar(value) {
      if (this.busy) return;
      this.clearPhoto();
      this.editAvatar = value;
      Page.render();
    }
    handleAvatarInput(e) { this.setAvatar(e.target.value); }
    handleRemovePhoto() { this.setAvatar(""); return false; }
    handleUndoPhoto() { this.setAvatar(this.page.avatar); return false; }

    // Only the active editor can apply a late reply or start a wallet action.
    // Navigation, a wallet change, or losing ownership invalidates the task.
    async photoAction(label, action, apply) {
      if (!this.editing || this.busy || !this.page.isOwner() || !this.canChoosePhoto) return;
      var task = this.photoTask = { label: label };
      this.photoError = "";
      Page.render();
      try {
        var result = await action();
        if (this.photoTask !== task || !this.page.isOwner()) return;
        this.photoTask = null;
        apply(result);
      } catch (error) {
        if (this.photoTask === task) {
          var message = error?.message || error?.error;
          this.photoError = typeof message === "string" ? message : "Could not update the photo. Please retry.";
        }
      } finally {
        if (this.photoTask === task) this.photoTask = null;
        Page.render();
      }
    }
    handlePhoto(event) {
      var file = event.target.files[0];
      if (!file) return;
      event.target.value = "";
      if (!this.editing) this.beginEdit(true);
      return this.photoAction("Preparing preview…", () => ProfileAvatar.preparePhoto(file), png => {
        this.photo = png;
        this.photoAttached = false;
        this.localPhotoUrl = "";
      });
    }
    handleSelectIdentity() {
      return this.photoAction("Choosing identity…", async () => {
        if (await Page.cmd("certXid", []) !== "ok") throw new Error("Select the identity linked to " + this.directory + " to upload.");
        var info = await Page.cmd("siteInfo", {});
        if (!info || info.error) throw new Error("Could not check the selected xID. Try again.");
        return info;
      }, info => { Page.site_info = info; });
    }
    handleBioInput(e) {
      if (this.busy) return;
      this.editBio = e.target.value;
      this.handleBioSelection(e);
      Page.render();
    }
    handleBioSelection(e) {
      if (!this.restoreSelection) this.selection = { start: e.target.selectionStart || 0, end: e.target.selectionEnd || 0 };
    }
    handleBioNode(element) {
      this.bioElement = element;
      if (this.restoreSelection && !this.busy) {
        this.restoreSelection = false;
        element.focus();
        element.setSelectionRange(this.selection.start, this.selection.end);
      }
    }
    handleToolMouseDown(e) { e.preventDefault(); }
    applyEdit(result) {
      this.editBio = result.value;
      this.selection = { start: result.start, end: result.end };
      this.restoreSelection = true;
      Page.render();
    }
    handleFormat(e) {
      if (this.busy || this.previewing) return false;
      this.applyEdit(ProfileEditor.format(this.editBio, this.selection.start, this.selection.end, e.currentTarget.getAttribute("data-format")));
      return false;
    }
    handleBioKey(e) {
      this.handleBioSelection(e);
      if (!(e.ctrlKey || e.metaKey) || e.altKey || this.busy || e.isComposing) return;
      var key = e.key.toLowerCase();
      if (key === "b" || key === "i") {
        e.preventDefault();
        this.applyEdit(ProfileEditor.format(this.editBio, this.selection.start, this.selection.end, key === "b" ? "bold" : "italic"));
      } else if (key === "k") { e.preventDefault(); this.handleLinkToggle(); }
    }
    handlePreview() { this.previewing = true; this.linkOpen = false; Page.render(); return false; }
    handleWrite() { this.previewing = false; this.restoreSelection = true; Page.render(); return false; }
    handleLinkToggle() {
      if (this.busy || this.previewing) return false;
      this.linkOpen = !this.linkOpen;
      this.linkUrl = "";
      this.restoreSelection = !this.linkOpen;
      Page.render();
      return false;
    }
    handleLinkUrlInput(e) { if (!this.busy) { this.linkUrl = e.target.value; Page.render(); } }
    handleLinkNode(element) { if (!this.busy) element.focus(); }
    handleLinkKey(e) {
      if (e.key === "Enter") { e.preventDefault(); this.handleInsertLink(); }
      else if (e.key === "Escape") { e.preventDefault(); this.handleLinkToggle(); }
    }
    handleInsertLink() {
      var href = ProfileMarkdown.safeHref(this.linkUrl);
      if (this.busy || this.previewing || !href) return false;
      this.linkOpen = false;
      this.applyEdit(ProfileEditor.link(this.editBio, this.selection.start, this.selection.end, href));
      return false;
    }
    bioBytes() { return new TextEncoder().encode(this.editBio).length; }
    validationMessage() {
      if (this.bioBytes() > 512) return "Your bio is too long. Shorten it to 512 bytes, including formatting.";
      if (this.needsUpload) return "";
      if (window.EpixAvatar?.isLockr?.(this.editAvatar) && !EpixAvatar.isProfilePicture(this.editAvatar)) return "Use a valid xID Lockr photo link.";
      if (new TextEncoder().encode(this.editAvatar).length > 256) return "Your avatar URL is too long. Use a URL of 256 bytes or fewer.";
      return "";
    }

    canSave() {
      if (this.photoOnly && !this.photo && this.editAvatar === this.page.avatar) return false;
      return this.editing && this.page.isOwner() && !this.page.profileLoading && !this.page.profileError &&
        !this.busy && !this.needsIdentity && !this.validationMessage();
    }

    handleSave() {
      if (!this.canSave()) return false;
      if (!this.needsUpload) {
        this.saveProfile();
        return false;
      }
      this.photoAction("Publishing photo…", () => ProfileAvatar.publishPhoto(this.directory, this.photo), file => {
        this.localPhotoUrl = file.published ? "" : file.url;
        if (file.published) this.attachPhoto(file.url);
      });
      return false;
    }

    // A local signature is enough to seed the picture, but the user must
    // decide whether to put the link on chain before another peer has a copy.
    handleUseLocalPhoto() {
      if (this.localPhotoUrl && this.needsUpload && this.canSave()) this.attachPhoto(this.localPhotoUrl);
      return false;
    }

    attachPhoto(url) {
      // Reuse the verified reference if the wallet declines and the user retries.
      this.editAvatar = url;
      this.photoAttached = true;
      if (this.canSave()) this.saveProfile();
    }

    saveProfile() {
      var self = this, page = this.page;
      var bio = this.photoOnly ? page.bio : this.editBio;
      this.tx.run("updateProfile", [page.name, page.tld, this.editAvatar, bio], function () {
        self.clearPhoto();
        self.editing = false;
        self.restoreEditFocus = true;
        page.loadProfile();
      });
    }

    photoPreview() {
      if (this.photo) return h("img.avatar", { key: "preview", src: this.photo, alt: "Cropped photo preview" });
      if (this.editAvatar && this.editAvatar === this.page.avatar) return ProfileAvatar.render(this.editAvatar, "Current profile picture");
      return h("div.avatar-empty", "?");
    }
    photoPicker() {
      if (!this.canChoosePhoto) return null;
      var disabled = this.busy || this.page.profileLoading || !!this.page.profileError;
      var label = this.page.avatar ? "Change photo" : "Add photo";
      if (this.editing) label = this.photo || this.editAvatar ? "Replace photo" : "Choose photo";
      return h("label.btn.btn-sm.btn-soft-accent.photo-picker", { classes: { disabled: disabled } }, [
        label,
        h("input", { type: "file", accept: "image/png,image/jpeg,image/webp", id: "profile-photo",
          onchange: this.handlePhoto, disabled: disabled, "aria-describedby": this.editing ? "photo-help" : undefined })
      ]);
    }
    renderPhoto() {
      var canRestore = !this.photoOnly && (this.photo || this.editAvatar !== this.page.avatar);
      return h("div.stack-sm.profile-photo", { key: "photo" }, [
        h("div.field", "Profile picture"),
        h("div.row-gap", [
          this.photoPreview(),
          this.photoPicker(),
          this.photo || this.editAvatar ? h("button.btn.btn-sm", { type: "button", onclick: this.handleRemovePhoto, disabled: this.busy }, "Remove photo") : null,
          canRestore ? h("button.btn.btn-ghost.btn-sm", { type: "button", onclick: this.handleUndoPhoto, disabled: this.busy }, "Restore link") : null
        ]),
        h("p.small.mid", { id: "photo-help", "aria-live": "polite" }, this.photoHelp()),
        this.localPhotoUrl && this.needsUpload ? h("button.btn.btn-sm", {
          key: "use-local", type: "button", onclick: this.handleUseLocalPhoto, disabled: !this.canSave(), "aria-describedby": "photo-help"
        }, "Use locally hosted picture") : null,
        this.needsIdentity ? h("div.row-gap", { key: "identity" }, [
          h("button.btn.btn-sm", { type: "button", onclick: this.handleSelectIdentity, disabled: this.busy }, "Choose xID"),
          h("span.small.mid", "Select the identity linked to " + this.directory + " to publish its picture.")
        ]) : null,
        this.photoTask ? h("output.small", { key: "progress" }, this.photoTask.label) : null,
        this.photoError ? h("p.text-err.small", { key: "photo-error", role: "alert" }, this.photoError) : null,
        this.canChoosePhoto ? h("details.profile-format-help", [
          h("summary", "Where are photos stored?"),
          h("p", "The xID Lockr hosts public pictures. EpixNet fetches and seeds individual pictures as people view them."),
          h("code", EpixAvatar.profileAddress)
        ]) : null,
        !this.photo && !this.photoOnly ? h("details.photo-url", [
          h("summary", "Use an avatar URL"),
          h("label.field", { for: "profile-avatar" }, "Avatar URL"),
          h("input.input", { id: "profile-avatar", type: "text", value: this.editAvatar, placeholder: "https://example.com/avatar.png",
            "aria-describedby": "avatar-url-help", oninput: this.handleAvatarInput, disabled: this.busy }),
          h("p.profile-format-help", { id: "avatar-url-help" }, [
            "Use a direct HTTPS image link from Gravatar (", h("code", "gravatar.com/avatar/…"), ") or another public image host. ",
            "Open it in a private window to check that it shows just your photo. Saving publishes the URL on-chain and costs gas."
          ])
        ]) : null
      ]);
    }
    photoHelp() {
      if (this.localPhotoUrl) return "Signed locally. No other peer has confirmed a copy yet. Keep this node online until another peer saves your picture.";
      if (this.photoAttached) return "Your photo is public on xID Lockr. Confirm the wallet transaction to update your profile.";
      if (this.needsUpload) return "EpixNet will ask to publish this crop to the public xID Lockr. It replaces any previous upload for this name, even if you decline the wallet request that follows.";
      if (!this.editAvatar && this.page.avatar) return "Saving removes the link from this profile. Other people may still have copies.";
      if (!Page.isEmbedded) return "Open xID in EpixNet to upload a photo.";
      if (!this.canChoosePhoto) return "Photo uploads are available for .epix names.";
      return "JPEG, PNG or WebP up to 8 MiB. You can preview the square crop before publishing.";
    }
    saveLabel() {
      if (this.tx.isPending) return "Confirming...";
      if (this.tx.isConfirming) return "Waiting for tx...";
      if (this.localPhotoUrl && this.needsUpload) return "Retry publishing";
      return this.needsUpload ? "Publish photo and save" : "Save Profile";
    }

    renderEditor() {
      var self = this, bytes = this.bioBytes(), busy = this.busy;
      var tools = [["bold", "Bold"], ["italic", "Italic"], ["heading", "Heading"], ["list", "List"], ["quote", "Quote"], ["code", "Code"]];
      return h("div.profile-editor", { key: "bio-editor" }, [
        h("div.profile-editor-head", [
          h("label.field", { for: this.previewing ? undefined : "profile-bio", id: "profile-bio-label" }, "Bio"),
          h("div.profile-editor-tabs", { role: "group", "aria-label": "Bio editor mode" }, [
            h("button.btn.btn-sm", { type: "button", onclick: this.handleWrite, classes: { "is-active": !this.previewing }, "aria-pressed": this.previewing ? "false" : "true" }, "Write"),
            h("button.btn.btn-sm", { type: "button", onclick: this.handlePreview, classes: { "is-active": this.previewing }, "aria-pressed": this.previewing ? "true" : "false" }, "Preview")
          ])
        ]),
        !this.previewing ? h("div.profile-format-toolbar", { key: "format-toolbar", role: "group", "aria-label": "Bio formatting" }, [
          tools.map(function (tool) {
            return h("button.profile-format-button", { key: tool[0], type: "button", "data-format": tool[0], onclick: self.handleFormat, onmousedown: self.handleToolMouseDown, disabled: busy, title: tool[1], "aria-label": tool[1] }, tool[1]);
          }),
          h("button.profile-format-button", { key: "link", type: "button", onclick: this.handleLinkToggle, onmousedown: this.handleToolMouseDown, disabled: busy, "aria-expanded": this.linkOpen ? "true" : "false" }, "Link")
        ]) : null,
        this.linkOpen && !this.previewing ? h("div.profile-link-form.stack-sm", { key: "link-form" }, [
          h("label.field", { for: "profile-link-url" }, "Link URL"),
          h("input.input", { id: "profile-link-url", type: "text", value: this.linkUrl, placeholder: "https://example.com", oninput: this.handleLinkUrlInput, onkeydown: this.handleLinkKey, afterCreate: this.handleLinkNode, disabled: busy, "aria-describedby": "profile-link-help", "aria-invalid": this.linkUrl && !ProfileMarkdown.safeHref(this.linkUrl) ? "true" : "false" }),
          h("p.small.mid", { id: "profile-link-help" }, this.linkUrl && !ProfileMarkdown.safeHref(this.linkUrl) ? "Use an https://, http://, mailto:, or local xite link." : "The selected text becomes the link label."),
          h("div.row-gap", [
            h("button.btn.btn-sm", { type: "button", onclick: this.handleInsertLink, disabled: busy || !ProfileMarkdown.safeHref(this.linkUrl) }, "Insert link"),
            h("button.btn.btn-ghost.btn-sm", { type: "button", onclick: this.handleLinkToggle, disabled: busy }, "Cancel link")
          ])
        ]) : null,
        this.previewing ? h("div.profile-preview", { key: "preview", role: "region", "aria-label": "Bio preview", tabindex: "0" }, [
          this.editBio.trim() ? ProfileMarkdown.render(this.editBio, "preview-bio") : h("p.dim", "Your formatted bio will appear here.")
        ]) : h("textarea.textarea.profile-bio-input", {
          key: "write", id: "profile-bio", rows: "6", value: this.editBio, placeholder: "Tell people about yourself…", oninput: this.handleBioInput,
          onselect: this.handleBioSelection, onkeyup: this.handleBioSelection, onclick: this.handleBioSelection, onkeydown: this.handleBioKey,
          afterCreate: this.handleBioNode, afterUpdate: this.handleBioNode, disabled: busy, "aria-describedby": "profile-bio-help profile-bio-count", "aria-invalid": bytes > 512 ? "true" : "false"
        }),
        h("div.profile-editor-footer", [
          h("span.small.mid", { id: "profile-bio-help" }, "Markdown supported. Formatting counts toward the limit."),
          h("span.profile-byte-count", { id: "profile-bio-count", classes: { "is-over-limit": bytes > 512 } }, bytes + " / 512 bytes")
        ]),
        h("details.profile-format-help", [
          h("summary", "Formatting help"),
          h("p.small.mid", "Select text, then choose a formatting button. Use Ctrl or ⌘ with B for bold, I for italic, or K for a link. Preview shows how your saved bio will look."),
          h("p.small.mid", "You can also type Markdown, such as **bold**, *italic*, or - a list item. HTML and embedded images are displayed as text.")
        ])
      ]);
    }

    render() {
      var page = this.page, tx = this.tx;
      var body;
      if (this.editing && page.isOwner()) {
        body = h("div.stack-sm", [
          this.renderPhoto(),
          this.photoOnly ? null : this.renderEditor(),
          this.validationMessage() ? h("p.text-err.small", { key: "profile-validation", role: "alert" }, this.validationMessage()) : null,
          page.profileError ? h("div.msg.msg-err", { key: "profile-read-error", role: "alert" }, [page.profileError, h("button.btn.btn-sm", { type: "button", onclick: this.handleRetry }, "Retry profile")]) : null,
          h("div.row-gap", [
            h("button.btn.btn-primary", { type: "button", onclick: this.handleSave, disabled: !this.canSave() }, this.saveLabel()),
            h("button.btn", { type: "button", onclick: this.handleCancel, disabled: this.busy }, "Cancel")
          ]),
          txLine("Tx: ", tx),
          errLine(tx)
        ]);
      } else {
        body = h("div.row-gap", { style: "gap:16px" }, [
          page.avatar
            ? ProfileAvatar.render(page.avatar, "avatar")
            : h("div.avatar-empty", "?"),
          h("div.profile-bio", [
            page.profileLoading ? h("p.mid", { role: "status" }, "Loading profile...")
              : page.profileError ? h("div.stack-sm", [h("p.text-err", { role: "alert" }, page.profileError), h("button.btn.btn-sm", { type: "button", onclick: this.handleRetry }, "Retry profile")])
              : page.bio ? ProfileMarkdown.render(page.bio, "saved-bio") : h("p.mid", "No bio set")
          ])
        ]);
      }
      return h("div.card", { key: "profile" }, [
        h("div.card-head-inline.profile-head", [
          h("h2", "Profile"),
          page.isOwner() && !this.editing ? h("div.row-gap", [
            this.photoPicker(),
            h("button.btn.btn-ghost.btn-sm", { type: "button", onclick: this.handleEdit, afterCreate: this.handleEditNode, afterUpdate: this.handleEditNode, disabled: page.profileLoading || !!page.profileError }, "Edit")
          ]) : null
        ]),
        body
      ]);
    }
  }

  class LinkedIdentitiesSection {
    constructor(page) {
      this.page = page;
      this.adding = false;
      this.identityAddress = "";
      this.identityLabel = "";
      this.copied = false;
      this.copyTimer = null;
      this.addTx = new TxState();
      this.revokeTx = new TxState();
      this.removeTx = new TxState();
      this.confirmRemove = "";
      this.removedAddress = "";
      this.removedNote = "";
      this.prefilled = false;
      this.checking = false;
      this.linkError = "";
      ["handleToggle", "handleCopy", "handleLinkVisitor", "handleLink", "handleAddressInput", "handleLabelInput",
        "handleRevokeClick", "handleRemoveClick", "handleRemoveCancel", "handleRemoveConfirm", "handleShowRevoked"].forEach(function (key) {
        this[key] = this[key].bind(this);
      }, this);
    }

    reset() {
      this.adding = false;
      this.identityAddress = "";
      this.identityLabel = "";
      this.prefilled = false;
      this.checking = false;
      this.linkError = "";
      this.confirmRemove = "";
      this.clearRemoved();
      this.addTx.reset();
      this.revokeTx.reset();
      this.removeTx.reset();
    }

    // Drop the note from the last removal. It is about the list as it was,
    // so it goes once the owner links or revokes another identity.
    clearRemoved() {
      this.removedAddress = "";
      this.removedNote = "";
    }

    // The record limit message for linking `address`, or "". Skipped while
    // the list is unknown; the chain check before the wallet still applies.
    limitReason(address) {
      var page = this.page;
      return page.identitiesLoading || page.identitiesError ? "" : XidContract.linkLimitError(page.identities, address);
    }

    // Why a link would be refused, or "": the record limit first, then the
    // label and address lengths the chain checks.
    linkBlockedReason(address, label) {
      return this.limitReason(address) || XidContract.identityInputError(address, label);
    }

    // `?linkIdentity=` pre-fills and opens the form once the owner is known.
    onOwnerChanged() {
      var page = this.page;
      if (page.linkIdentityParam && page.isOwner() && !this.prefilled) {
        this.identityAddress = page.linkIdentityParam;
        this.adding = true;
        this.prefilled = true;
      }
    }

    handleToggle() { this.adding = !this.adding; Page.render(); return false; }
    handleAddressInput(e) { this.identityAddress = e.target.value; this.linkError = ""; Page.render(); }
    handleLabelInput(e) { this.identityLabel = e.target.value; this.linkError = ""; Page.render(); }

    handleCopy() {
      var self = this;
      var auth = Page.auth_address;
      if (auth && navigator.clipboard) navigator.clipboard.writeText(auth);
      this.copied = true;
      if (this.copyTimer) clearTimeout(this.copyTimer);
      this.copyTimer = setTimeout(function () { self.copied = false; Page.render(); }, 2000);
      Page.render();
      return false;
    }

    handleLinkVisitor() {
      this.identityAddress = Page.auth_address || "";
      this.adding = true;
      Page.render();
      return false;
    }

    // The RLN commitment (anonymous mail membership) to link with: this
    // node's when it holds the identity, otherwise the one already on chain
    // (linking again replaces it, so a label edit must carry it over),
    // otherwise "". Throws when the address is linked and the chain cannot
    // be read.
    async commitmentFor(name, tld, address) {
      var own = "";
      try {
        var res = await new Promise(function (resolve, reject) {
          var timer = setTimeout(function () { reject(new Error("timeout")); }, 10000);
          Promise.resolve(Page.cmd("identityRlnCommitment", { auth_address: address })).then(
            function (value) { clearTimeout(timer); resolve(value); },
            function (err) { clearTimeout(timer); reject(err); });
        });
        if (res && !res.error && /^[0-9a-f]{64}$/.test(res.commitment || "")) own = res.commitment;
      } catch (e) { own = ""; }
      if (own) return own;
      if (!this.page.identities.some(function (p) { return p.address === address && p.active; })) return "";
      var current = await Rest.identities(tld, name);
      var entry = ((current && current.identities) || []).find(function (i) { return i.address === address && i.active; });
      return (entry && entry.rln_commitment) || "";
    }

    async handleLink() {
      var self = this, page = this.page;
      if (!this.identityAddress || this.addTx.isBusy || this.checking) return false;
      var name = page.name, tld = page.tld, address = this.identityAddress, label = this.identityLabel;
      // Stop here, before any node command or wallet prompt, when the chain
      // would refuse the link anyway.
      var blocked = this.linkBlockedReason(address, label);
      if (blocked) { this.linkError = blocked; Page.render(); return false; }
      this.checking = true;
      this.linkError = "";
      this.clearRemoved();
      Page.render();
      var commitment = null;
      try { commitment = await this.commitmentFor(name, tld, address); } catch (e) { commitment = null; }
      this.checking = false;
      if (page.name !== name || page.tld !== tld) { Page.render(); return false; }
      if (commitment === null) {
        this.linkError = "Could not read this identity's mail membership from the chain, and linking it again without it would remove it. Try again when the chain is reachable.";
        Page.render();
        return false;
      }
      this.addTx.run("linkIdentity", [name, tld, address, label, commitment], function () {
        // Tell the wrapper (an iframe overlay listens) that the identity landed.
        if (page.linkIdentityParam) {
          window.parent.postMessage({ type: "xid-identity-linked", address: page.linkIdentityParam }, "*");
        }
        self.adding = false;
        self.identityAddress = "";
        self.identityLabel = "";
        page.loadIdentities();
      }).then(function (receipt) {
        // The list this page holds was out of date (another tab or device
        // filled the name). Read it again so the limit message shows the
        // right advice.
        if (!receipt && TxErrors.mentions(self.addTx.error, /too many linked identities/i) && page.name === name && page.tld === tld) {
          page.loadIdentities();
        }
      });
      return false;
    }

    handleRevokeClick(e) {
      return this.unlink(e.currentTarget.getAttribute("data-address"));
    }

    unlink(addr) {
      var page = this.page;
      if (this.revokeTx.isBusy || this.removeTx.isBusy) return false;
      this.clearRemoved();
      this.revokeTx.run("unlinkIdentity", [page.name, page.tld, addr], function () { page.loadIdentities(); });
      return false;
    }

    // Remove asks first: it cannot be undone, and it changes what the key's
    // old content shows.
    handleRemoveClick(e) {
      if (this.removeTx.isBusy) return false;
      this.confirmRemove = e.currentTarget.getAttribute("data-address");
      this.clearRemoved();
      this.removeTx.reset();
      Page.render();
      return false;
    }

    handleRemoveCancel() {
      if (this.removeTx.isBusy) return false;
      this.confirmRemove = "";
      this.removeTx.reset();
      Page.render();
      return false;
    }

    handleRemoveConfirm() {
      var self = this, page = this.page, addr = this.confirmRemove;
      var peer = page.identities.find(function (p) { return p.address === addr; });
      if (!addr || !peer || peer.active || !page.isOwner() || this.removeTx.isBusy || this.revokeTx.isBusy) return false;
      var name = page.name, tld = page.tld;
      this.removeTx.run("removeIdentity", [name, tld, addr], function () {
        if (page.name !== name || page.tld !== tld) return;
        self.confirmRemove = "";
        self.removedAddress = addr;
        self.removedNote = "Identity removed. Its slot is free.";
        if (self.linkError) self.linkError = "";
        page.loadIdentities();
      }).then(function (receipt) {
        // Already removed somewhere else: the item is about to leave the
        // list, so say so outside it.
        if (receipt || !TxErrors.mentions(self.removeTx.error, /linked identity not found/i)) return;
        if (page.name !== name || page.tld !== tld) return;
        self.confirmRemove = "";
        self.removedAddress = addr;
        self.removedNote = "This identity was already removed. The list is now up to date.";
        page.loadIdentities();
        Page.render();
      });
      return false;
    }

    // From the limit message to the first revoked identity's Remove button.
    handleShowRevoked() {
      var target = typeof document !== "undefined" && document.getElementById("identity-remove-first");
      if (target) {
        target.scrollIntoView({ block: "center", behavior: "smooth" });
        target.focus({ preventScroll: true });
      }
      return false;
    }

    renderVisitor() {
      var auth = Page.auth_address;
      if (!auth) return null;
      var page = this.page;
      var linked = page.identities.some(function (p) { return p.address === auth && p.active; });
      return h("div.subcard-sm.row-between", { style: "margin-bottom:16px" }, [
        h("div", { style: "min-width:0" }, [
          h("p.field", { style: "margin-bottom:4px" }, "Your EpixNet Identity"),
          h("p.mono.break", auth)
        ]),
        h("div.row-gap", { style: "flex:none" }, [
          h("button.btn.btn-sm", { type: "button", onclick: this.handleCopy }, this.copied ? "Copied!" : "Copy"),
          page.isOwner() && !linked ? h("button.btn.btn-sm.btn-primary", { type: "button", onclick: this.handleLinkVisitor }, "Link as Identity") : null,
          linked ? h("span.pill.pill-ok", "Authorized Identity") : null
        ])
      ]);
    }

    renderForm() {
      var tx = this.addTx, page = this.page;
      var limit = this.limitReason(this.identityAddress), full = !!limit;
      var blocked = limit || XidContract.identityInputError(this.identityAddress, this.identityLabel);
      var slots = XidContract.identitySlots(page.identities);
      return h("div.subcard.stack-sm", { key: "identity-form", style: "margin-bottom:16px" }, [
        h("div.grid-2", [
          h("div", [h("label.field", { for: "identity-address" }, "Identity Address"), h("input.input", { id: "identity-address", type: "text", value: this.identityAddress, placeholder: "0x... or epix1...", oninput: this.handleAddressInput, "aria-describedby": blocked ? "identity-link-blocked" : undefined })]),
          h("div", [h("label.field", { for: "identity-label" }, "Label (optional)"), h("input.input", { id: "identity-label", type: "text", value: this.identityLabel, placeholder: "laptop, server, etc.", oninput: this.handleLabelInput })])
        ]),
        blocked ? h("div.msg.msg-warn.stack-sm.identity-limit", { key: "identity-link-blocked", id: "identity-link-blocked", role: "status" }, [
          h("p", blocked),
          full && slots.revoked > 0 ? h("button.btn.btn-sm", { type: "button", onclick: this.handleShowRevoked }, "Show revoked identities") : null,
          full ? h("p.small", "Linking an address this name already lists (to change its label or turn it back on) still works.") : null
        ]) : null,
        h("button.btn.btn-primary", { type: "button", onclick: this.handleLink, disabled: tx.isBusy || this.checking || !this.identityAddress || !!blocked },
          this.checking ? "Checking..." : tx.isPending ? "Confirming..." : tx.isConfirming ? "Waiting for tx..." : "Link Identity"),
        this.linkError && this.linkError !== blocked ? h("div.msg.msg-err", { key: "identity-link-error", role: "alert" }, this.linkError) : null,
        txLine("Tx: ", tx),
        // At the limit the message above already says what to do.
        full && TxErrors.mentions(tx.error, /too many linked identities/i) ? null : errBox(tx, "identity-link-tx-error")
      ]);
    }

    renderRemoveConfirm(peer) {
      var tx = this.removeTx, page = this.page, full = page.name + "." + page.tld;
      return h("div.identity-confirm.stack-sm", { key: "remove-confirm", role: "group", "aria-labelledby": "identity-confirm-title" }, [
        h("p.identity-confirm-title", { id: "identity-confirm-title" }, "Remove this revoked identity?"),
        h("ul.identity-confirm-list", [
          h("li", "This frees one of the " + XidContract.MAX_LINKED_IDENTITIES + " identity records on " + full + "."),
          h("li", "Content this key signed before it was revoked will no longer show as signed by " + full + "."),
          h("li", "The key can still only be linked to " + full + " again, never to another name.")
        ]),
        h("div.row-gap", [
          h("button.btn.btn-danger.btn-sm", { type: "button", onclick: this.handleRemoveConfirm, disabled: tx.isBusy || this.revokeTx.isBusy },
            tx.isPending ? "Confirm in wallet..." : tx.isConfirming ? "Removing..." : "Remove identity"),
          h("button.btn.btn-sm", { type: "button", onclick: this.handleRemoveCancel, disabled: tx.isBusy }, "Keep it")
        ]),
        txLine("Remove tx: ", tx),
        errBox(tx, "identity-remove-error")
      ]);
    }

    renderIdentity(peer, firstRevoked) {
      var page = this.page, owner = page.isOwner();
      var revokedDate = !peer.active ? Format.date(peer.revokedAtTime) : "";
      var confirming = owner && !peer.active && this.confirmRemove === peer.address;
      return h("div.identity-item", { key: peer.address, classes: { "is-revoked": !peer.active, "is-confirming": confirming } }, [
        h("div.row-between", [
          h("div.row-gap", [
            peer.active ? h("span.pill.pill-ok", "Active") : h("span.pill.pill-bad", "Revoked"),
            peer.label ? h("span.chip", peer.label) : null
          ]),
          owner && peer.active
            ? h("button.btn-link.warn", { type: "button", onclick: this.handleRevokeClick, "data-address": peer.address, disabled: this.revokeTx.isBusy || this.removeTx.isBusy }, "Revoke")
            : owner && !confirming
              ? h("button.btn-link.danger", { type: "button", id: firstRevoked ? "identity-remove-first" : undefined, onclick: this.handleRemoveClick, "data-address": peer.address, disabled: this.removeTx.isBusy || this.revokeTx.isBusy, "aria-label": "Remove revoked identity " + peer.address }, "Remove")
              : null
        ]),
        h("p.mono.identity-addr.break", { style: "margin-top:4px", classes: { "is-revoked": !peer.active } }, peer.address),
        h("div.meta-row", [
          peer.addedAt > 0n ? h("span", { key: "added" }, "Added block #" + Format.block(peer.addedAt)) : null,
          !peer.active && revokedDate ? h("span", { key: "revoked-date" }, "Revoked " + revokedDate) : null,
          !peer.active && !revokedDate && peer.revokedAt > 0n ? h("span", { key: "revoked-block" }, "Revoked block #" + Format.block(peer.revokedAt)) : null
        ]),
        confirming ? this.renderRemoveConfirm(peer) : null
      ]);
    }

    renderSlots() {
      var slots = XidContract.identitySlots(this.page.identities);
      return h("div.identity-slots", { key: "identity-slots", classes: { "is-full": slots.full } }, [
        h("p.identity-count", [h("strong", slots.used + " of " + slots.max), " identity records"]),
        h("p.small.mid", !slots.full
          ? "Active and revoked identities both count. Remove a revoked identity to free its slot."
          : slots.revoked > 0
            ? "This name is full. Remove a revoked identity before you link a new one."
            : "This name is full and every identity is active. Revoke one, then remove it, before you link a new one.")
      ]);
    }

    render() {
      var self = this, page = this.page;
      var owner = page.isOwner();
      var list;
      if (page.identitiesLoading) list = h("p.dim", "Loading identities...");
      else if (page.identitiesError) list = h("p.text-err", { role: "alert" }, page.identitiesError);
      else if (page.identities.length === 0) list = h("p.dim", "No linked identities.");
      else {
        var firstRevoked = page.identities.find(function (p) { return !p.active; });
        list = h("div", { key: "identity-list" }, [
          h("div", page.identities.map(function (p) { return self.renderIdentity(p, p === firstRevoked); })),
          txLine("Revoke tx: ", this.revokeTx),
          errBox(this.revokeTx, "identity-revoke-error")
        ]);
      }
      // Shown after the list, so it stays visible when the removed identity
      // was the last one and the list is now empty.
      var removed = this.removedAddress ? h("div.identity-removed", { key: "identity-removed", role: "status" }, [
        h("p.text-ok", this.removedNote),
        txLine("Remove tx: ", this.removeTx)
      ]) : null;
      return h("div.card", { key: "identities" }, [
        h("div.card-head-inline", [
          h("h2", "Linked Identities"),
          owner ? h("button.btn.btn-ghost.btn-sm", { type: "button", onclick: this.handleToggle }, this.adding ? "Cancel" : "+ Link Identity") : null
        ]),
        owner && !page.identitiesLoading && !page.identitiesError ? this.renderSlots() : null,
        this.renderVisitor(),
        this.adding && owner ? this.renderForm() : null,
        owner && page.identities.some(function (p) { return !p.active; }) ? h("div.msg.msg-warn", { style: "margin-bottom:16px" }, [
          h("strong", "Warning:"),
          " If an identity key was compromised, you must manually update the content root on each site where that identity had access to remove any unauthorized content."
        ]) : null,
        list,
        removed,
        h("div", { key: "content-root", style: "margin-top:16px;padding-top:16px;border-top:1px solid var(--epix-border)" }, [
          h("div.row-between", { style: "margin-bottom:8px" }, [
            h("h3.overline", "Content Root"),
            h("span.dim.small", "Auto-computed from active identities")
          ]),
          page.contentRoot
            ? h("div", [
                h("p.mono.break", page.contentRoot),
                h("p.dim.small", "Updated at Block #" + Format.block(page.contentRootUpdatedAt))
              ])
            : h("p.dim", page.contentRootError || "No content root (no active identities).")
        ])
      ]);
    }
  }

  class DnsRecordsSection {
    constructor(page) {
      this.page = page;
      this.records = [];
      this.loading = true;
      this.error = "";
      this.showAdd = false;
      this.recordType = 65280;
      this.recordValue = "";
      this.recordTTL = "3600";
      this.setTx = new TxState();
      this.delTx = new TxState();
      ["handleToggle", "handleAdd", "handleTypeChange", "handleValueInput", "handleTtlInput", "handleDeleteClick", "handleEditClick", "fetchRecords"].forEach(function (method) { this[method] = this[method].bind(this); }, this);
    }

    reset() {
      this.records = [];
      this.loading = true;
      this.error = "";
      this.showAdd = false;
      this.recordType = 65280;
      this.recordValue = "";
      this.recordTTL = "3600";
      this.setTx.reset();
      this.delTx.reset();
    }

    async fetchRecords() {
      var page = this.page, token = page.beginRead("dns");
      this.loading = true;
      this.error = "";
      Page.render();
      try {
        var res = await Rest.dns(page.tld, page.name);
        if (!page.isCurrent("dns", token)) return;
        if (!res.ok || !res.data || !Array.isArray(res.data.records)) throw new Error();
        this.records = res.data.records;
      } catch (e) {
        if (!page.isCurrent("dns", token)) return;
        this.error = "Could not load records. Try again before making changes.";
      }
      this.loading = false;
      Page.render();
    }

    existing(type) { return this.records.find(function (r) { return Number(r.record_type) === Number(type); }); }
    choose(type) {
      var record = this.existing(type);
      this.recordType = Number(type);
      this.recordValue = record ? record.value : "";
      this.recordTTL = record ? String(record.ttl) : "3600";
      this.setTx.reset();
    }
    handleToggle() {
      if (this.setTx.isBusy || this.delTx.isBusy) return false;
      this.showAdd = !this.showAdd;
      if (this.showAdd) this.choose(65280);
      Page.render();
      return false;
    }
    handleEditClick(e) {
      if (this.setTx.isBusy || this.delTx.isBusy) return false;
      this.choose(e.currentTarget.getAttribute("data-type"));
      this.showAdd = true;
      Page.render();
      return false;
    }
    handleTypeChange(e) { if (!this.setTx.isBusy && !this.delTx.isBusy) this.choose(e.target.value); Page.render(); }
    handleValueInput(e) { this.recordValue = e.target.value; Page.render(); }
    handleTtlInput(e) { this.recordTTL = e.target.value; Page.render(); }

    handleAdd() {
      var self = this, page = this.page;
      var checked = XidContract.recordValue(this.recordType, this.recordValue);
      if (!page.isOwner() || checked.error || XidContract.recordTtlError(this.recordTTL) || this.setTx.isBusy || this.delTx.isBusy || this.loading || this.error) return false;
      this.setTx.run("setDNSRecord", [page.name, page.tld, this.recordType, checked.value, Number(this.recordTTL)], function () {
        self.showAdd = false;
        self.recordValue = "";
        self.fetchRecords();
      });
      return false;
    }
    handleDeleteClick(e) { return this.del(Number(e.currentTarget.getAttribute("data-type"))); }
    del(type) {
      var self = this, page = this.page;
      if (!page.isOwner() || this.delTx.isBusy || this.setTx.isBusy) return false;
      this.delTx.run("deleteDNSRecord", [page.name, page.tld, type], function () { self.fetchRecords(); });
      return false;
    }

    renderForm() {
      var tx = this.setTx, type = this.recordType;
      var info = XidContract.recordInfo(type), epixnet = type === 65280;
      var existing = this.existing(type);
      var checked = XidContract.recordValue(type, this.recordValue);
      var valueError = this.recordValue ? checked.error : "";
      var ttlError = XidContract.recordTtlError(this.recordTTL);
      return h("div.record-form.stack-sm", { key: "record-form" }, [
        h("div", [
          h("label.field", { for: "dns-type" }, "What would you like to connect?"),
          h("select.select", { id: "dns-type", onchange: this.handleTypeChange, value: String(type), disabled: tx.isBusy || this.delTx.isBusy },
            XidContract.DNS_RECORD_TYPES.map(function (rt) {
              return h("option", { key: String(rt.type), value: String(rt.type) }, rt.title);
            }))
        ]),
        h("div.record-help.stack-sm", { id: "dns-type-help" }, [
          h("p", { style: "font-weight:600" }, info.help),
          epixnet ? h("ol.guide-steps", [
            h("li", "Publish your xite and open it in EpixNet."),
            h("li", "Copy its epix1... address from the address bar. You can also paste the full xite URL below."),
            h("li", "Save the record and confirm the transaction in your wallet.")
          ]) : h("p.small.mid", "These records store settings on EpixChain. This app does not provide public DNS hosting; a service must support xID records to use them."),
          epixnet ? h("p.small.mid", "Use the xite's address here. Your wallet address and linked login identity have different roles. This record points visitors to your xite; it does not publish content or grant account access.") : null
        ]),
        h("div", [
          h("label.field", { for: "dns-value" }, info.field),
          h("input.input.input-mono", { id: "dns-value", type: "text", value: this.recordValue, placeholder: info.placeholder, oninput: this.handleValueInput, disabled: tx.isBusy || this.delTx.isBusy, autocomplete: "off", "aria-describedby": "dns-value-help dns-value-error", "aria-invalid": valueError ? "true" : "false" }),
          h("p.dim.small", { id: "dns-value-help", style: "margin-top:6px" }, info.example),
          h("p.text-err.small", { id: "dns-value-error", role: "status" }, valueError)
        ]),
        epixnet && checked.value && !checked.error ? h("div.record-preview", [
          h("p.overline", "Your xite destination"),
          h("p.break", [h("strong", this.page.name + "." + this.page.tld), " → ", h("span.mono", checked.value)]),
          h("p.dim.small", "After confirmation, EpixNet can resolve your name to this xite. Existing resolver caches may take time to update.")
        ]) : null,
        h("details.record-advanced", [
          h("summary", "Cache duration (advanced)"),
          h("div.stack-sm", [
            h("label.field", { for: "dns-ttl" }, "TTL in seconds"),
            h("input.input", { id: "dns-ttl", type: "number", min: "0", max: "604800", step: "1", value: this.recordTTL, oninput: this.handleTtlInput, disabled: tx.isBusy || this.delTx.isBusy, "aria-describedby": "dns-ttl-help", "aria-invalid": ttlError ? "true" : "false" }),
            h("p.dim.small", { id: "dns-ttl-help" }, "Suggested cache duration for compatible clients. 3600 means one hour. Use 0 for the default, or 60 to 604800 seconds. Clients may use their own cache duration.")
          ])
        ]),
        ttlError ? h("p.text-err.small", { role: "alert" }, ttlError) : null,
        existing ? h("p.small.mid", "Saving replaces the existing " + info.label + " value. Each name has one record per type.") : null,
        h("button.btn.btn-primary", { type: "button", onclick: this.handleAdd, disabled: tx.isBusy || this.delTx.isBusy || !!checked.error || !!ttlError || this.loading || !!this.error },
          tx.isPending ? "Confirm in wallet..." : tx.isConfirming ? "Saving..." : epixnet ? "Save xite address" : existing ? "Update record" : "Save record")
      ]);
    }

    render() {
      var self = this, page = this.page, owner = page.isOwner();
      var records = this.records.slice().sort(function (a, b) { return (Number(a.record_type) === 65280 ? -1 : 1) - (Number(b.record_type) === 65280 ? -1 : 1); });
      return h("section.card.stack-sm", { key: "dns", "aria-labelledby": "records-heading" }, [
        h("div.card-head-inline", [
          h("h2", { id: "records-heading" }, "Xite & other records"),
          owner ? h("button.btn.btn-ghost.btn-sm", { type: "button", onclick: this.handleToggle, disabled: this.setTx.isBusy || this.delTx.isBusy || this.loading || !!this.error, "aria-expanded": this.showAdd ? "true" : "false" }, this.showAdd ? "Cancel" : "+ Set a record") : null
        ]),
        h("p.mid", "Use an EpixNet record to give your published xite a memorable .epix address. Standard DNS records are available for compatible services."),
        this.showAdd && owner ? this.renderForm() : null,
        this.loading ? h("p.dim", { role: "status" }, "Loading records...")
          : this.error ? h("div.stack-sm", [h("p.text-err", { role: "alert" }, this.error), h("button.btn.btn-sm", { type: "button", onclick: this.fetchRecords }, "Retry")])
          : !records.length ? h("div.record-empty", [h("p", "No xite destination or other records yet."), h("p.small.dim", owner ? "Choose Set a record to connect your xite. EpixNet is selected for you." : "The owner has not set a xite destination.")])
          : h("div.stack-sm", records.map(function (r) {
              var type = Number(r.record_type), info = XidContract.recordInfo(type);
              return h("div.subcard-sm", { key: String(type) }, [
                h("div.row-between", [
                  h("div.row-gap", { key: "record-meta" }, [h("span.chip", XidContract.recordLabel(type)), h("span.small.mid", type === 65280 ? "Xite destination" : info.title)]),
                  owner ? h("div.row-gap", { key: "record-actions" }, [
                    h("button.btn-link", { type: "button", onclick: self.handleEditClick, "data-type": String(type), disabled: self.setTx.isBusy || self.delTx.isBusy }, "Edit"),
                    h("button.btn-link.danger", { type: "button", onclick: self.handleDeleteClick, "data-type": String(type), disabled: self.delTx.isBusy || self.setTx.isBusy }, "Delete")
                  ]) : null
                ]),
                h("p.mono.break", { style: "margin-top:8px" }, r.value),
                h("p.dim.small", { style: "margin-top:4px" }, "Cache duration: " + (Number(r.ttl) === 0 ? "client default" : r.ttl + " seconds"))
              ]);
            })),
        h("div", { role: "status", "aria-live": "polite" }, [
          h("div", { key: "record-save-status" }, [
            this.setTx.isSuccess ? h("p.text-ok", "Record saved. Resolver caches may take time to update.") : null,
            txLine("Saved record: ", this.setTx), errLine(this.setTx)
          ]),
          h("div", { key: "record-delete-status" }, [
            this.delTx.isSuccess ? h("p.text-ok", "Record deleted.") : null,
            txLine("Deleted record: ", this.delTx), errLine(this.delTx)
          ])
        ])
      ]);
    }
  }

  class TransferSection {
    constructor(page) {
      this.page = page;
      this.expanded = false;
      this.recipient = "";
      this.acknowledged = false;
      this.revokedByTransfer = 0;
      this.tx = new TxState();
      this.handleToggle = this.handleToggle.bind(this);
      this.handleInput = this.handleInput.bind(this);
      this.handleAcknowledge = this.handleAcknowledge.bind(this);
      this.handleTransfer = this.handleTransfer.bind(this);
    }

    reset() { this.expanded = false; this.recipient = ""; this.acknowledged = false; this.revokedByTransfer = 0; this.tx.reset(); }
    handleToggle() { this.expanded = !this.expanded; Page.render(); return false; }
    handleInput(e) { this.recipient = e.target.value; Page.render(); }
    handleAcknowledge(e) { this.acknowledged = !!e.target.checked; Page.render(); }

    // A transfer revokes every active linked identity of the name (EpixChain
    // v0.7.6 on). Returns how many that is, or null while the list is not
    // known (still loading, or it failed to load).
    activeIdentities() {
      var page = this.page;
      if (page.identitiesLoading || page.identitiesError) return null;
      return (page.identities || []).filter(function (p) { return p.active; }).length;
    }

    // The owner has to tick the box unless the name is known to have no
    // active identity.
    needsAcknowledgement() { return this.activeIdentities() !== 0; }
    normalized() { return this.recipient ? Bech32.normalizeToEvmAddress(this.recipient) : null; }
    isSelf() {
      var n = this.normalized();
      return !!(n && Wallet.address && n.toLowerCase() === Wallet.address.toLowerCase());
    }

    handleTransfer() {
      var page = this.page;
      var to = this.normalized();
      if (!to || this.isSelf() || this.tx.isBusy) return false;
      if (this.needsAcknowledgement() && !this.acknowledged) return false;
      this.revokedByTransfer = this.activeIdentities() || 0;
      this.tx.run("transferName", [page.name, page.tld, to], function () { page.loadOwner(); page.loadIdentities(); });
      return false;
    }

    renderIdentityWarning() {
      var page = this.page, full = page.name + "." + page.tld;
      var active = this.activeIdentities();
      if (active === 0) return null;
      var lead = active === null
        ? "A transfer revokes every linked identity of " + full + "."
        : active === 1
          ? full + " has 1 linked identity. The transfer revokes it."
          : full + " has " + active + " linked identities. The transfer revokes all of them.";
      return h("div.msg.msg-warn", { key: "transfer-identity-warning", id: "transfer-identity-warning" }, [
        h("p", [h("strong", "Linked identities are revoked. "), lead]),
        h("ul.small", { style: "margin:8px 0 0;padding-left:18px" }, [
          h("li", "Those keys can no longer sign as " + full + " on any site. What they signed before the transfer stays valid."),
          h("li", "The new owner starts with no active identity and has to link again."),
          h("li", "This also happens when you move the name to another wallet of your own.")
        ]),
        h("label.small", { for: "transfer-acknowledge", style: "display:flex;gap:8px;align-items:flex-start;margin-top:10px;cursor:pointer" }, [
          h("input", { id: "transfer-acknowledge", type: "checkbox", checked: this.acknowledged, onchange: this.handleAcknowledge, style: "margin-top:2px" }),
          h("span", "I understand that the linked identities will be revoked.")
        ])
      ]);
    }

    render() {
      var page = this.page, tx = this.tx;
      var normalized = this.normalized();
      var form = h("div.card", { style: "margin-top:16px" }, [
        h("h2", "Transfer"),
        h("p.mid", { style: "margin:4px 0 16px" }, ["Transfer ownership of ", h("span", { style: "color:var(--epix-text);font-weight:500" }, page.name + "." + page.tld), " to another address. This is irreversible."]),
        h("div.stack-sm", [
          h("div", [
            h("label.field", { for: "transfer-recipient" }, "Recipient Address"),
            h("input.input.input-mono", { id: "transfer-recipient", type: "text", value: this.recipient, placeholder: "0x... or epix1...", oninput: this.handleInput }),
            this.recipient && !normalized ? h("p.text-err.small", { style: "margin-top:4px" }, "Invalid address") : null,
            this.isSelf() ? h("p.text-warn.small", { style: "margin-top:4px" }, "Cannot transfer to yourself") : null
          ]),
          this.renderIdentityWarning(),
          h("button.btn.btn-danger.btn-block", { type: "button", onclick: this.handleTransfer, disabled: tx.isBusy || !normalized || this.isSelf() || (this.needsAcknowledgement() && !this.acknowledged) },
            tx.isPending ? "Confirm in Wallet..." : tx.isConfirming ? "Transferring..." : "Transfer Name"),
          tx.hash ? h("div.tx-box", [
            h("p.mid.small", { style: "margin-bottom:4px" }, "Transaction"),
            h("a.text-link.mono.small.break", { href: tx.explorerUrl, target: "_blank", rel: "noreferrer" }, tx.hash.slice(0, 20) + "..."),
            tx.isSuccess ? h("p.text-ok", { style: "margin-top:8px" }, "Transfer successful! Name ownership has been transferred." +
              (this.revokedByTransfer === 1 ? " Its linked identity was revoked." : this.revokedByTransfer > 1 ? " Its " + this.revokedByTransfer + " linked identities were revoked." : "")) : null
          ]) : null,
          errLine(tx)
        ])
      ]);
      return h("div", { key: "transfer" }, [
        h("button.disclosure", { type: "button", onclick: this.handleToggle, "aria-expanded": this.expanded ? "true" : "false", classes: { "is-open": this.expanded } }, [h("span.disclosure-tri", "▶"), "Transfer Name"]),
        this.expanded ? form : null
      ]);
    }
  }

  class NameDetailPage {
    constructor() {
      this.tld = Chain.DEFAULT_TLD;
      this.name = "";
      this.linkIdentityParam = null;
      this.owner = null;
      this.resolveLoading = true;
      this.avatar = "";
      this.bio = "";
      this.identities = [];
      this.identitiesLoading = true;
      this.contentRoot = "";
      this.contentRootUpdatedAt = 0n;
      this.primaryName = "";
      this.primaryTld = "";
      this.readSeq = 0;
      this.reads = {};
      this.resolveError = "";
      this.profileError = "";
      this.profileLoading = true;
      this.identitiesError = "";
      this.contentRootError = "";
      this.primaryTx = new TxState();
      this.profile = new ProfileSection(this);
      this.linked = new LinkedIdentitiesSection(this);
      this.dns = new DnsRecordsSection(this);
      this.transfer = new TransferSection(this);
      this.handleSetPrimary = this.handleSetPrimary.bind(this);
      this.handleRetry = this.handleRetry.bind(this);
    }

    beginRead(key) { this.reads[key] = ++this.readSeq; return this.readSeq; }
    isCurrent(key, token) { return this.reads[key] === token; }
    leave() { this.reads = {}; this.profile.clearPhoto(); }
    handleRetry() { this.enter(this.tld, this.name, this.linkIdentityParam); return false; }

    enter(tld, name, linkParam) {
      this.reads = {};
      var changed = tld !== this.tld || name !== this.name;
      this.tld = tld;
      this.name = name;
      this.linkIdentityParam = linkParam;
      if (changed) {
        this.owner = null;
        this.avatar = "";
        this.bio = "";
        this.identities = [];
        this.contentRoot = "";
        this.contentRootUpdatedAt = 0n;
        this.primaryTx.reset();
        this.profile.reset();
        this.linked.reset();
        this.dns.reset();
        this.transfer.reset();
      }
      this.loadOwner();
      this.loadProfile();
      this.loadIdentities();
      this.loadPrimary();
      this.dns.fetchRecords();
    }

    onWalletChanged() {
      this.primaryName = "";
      this.primaryTld = "";
      this.primaryTx.reset();
      this.profile.reset();
      this.linked.reset();
      this.dns.reset();
      this.transfer.reset();
      // Wallet startup also notifies pages that have never been opened.
      // Registration and identity linking do not have a selected name yet.
      if (!this.name) return;
      this.loadPrimary();
      this.dns.fetchRecords();
      this.linked.onOwnerChanged();
    }

    isOwner() {
      return !!(Wallet.address && this.owner && Wallet.address.toLowerCase() === this.owner.toLowerCase());
    }

    isPrimary() {
      return this.primaryName === this.name && this.primaryTld === this.tld;
    }

    loadOwner() {
      var self = this;
      var token = this.beginRead("owner");
      this.resolveError = "";
      this.resolveLoading = true;
      Page.render();
      XidContract.read("resolve", [this.name, this.tld]).then(function (owner) {
        if (!self.isCurrent("owner", token)) return;
        self.owner = String(owner);
        self.resolveLoading = false;
        if (!self.isOwner()) self.profile.reset();
        self.linked.onOwnerChanged();
        Page.render();
      }).catch(function () {
        if (!self.isCurrent("owner", token)) return;
        self.owner = null;
        self.resolveError = "Could not load this name. Check your connection and try again.";
        self.resolveLoading = false;
        Page.render();
      });
    }

    loadProfile() {
      var self = this;
      var token = this.beginRead("profile");
      this.profileError = "";
      this.profileLoading = true;
      Page.render();
      XidContract.read("getProfile", [this.name, this.tld]).then(function (r) {
        if (!self.isCurrent("profile", token)) return;
        self.avatar = String(r[0] || "");
        self.bio = String(r[1] || "");
        self.profileLoading = false;
        Page.render();
      }).catch(function () {
        if (!self.isCurrent("profile", token)) return;
        self.profileError = "Could not load the profile. Refresh this name to try again.";
        self.profileLoading = false;
        Page.render();
      });
    }

    loadIdentities() {
      var self = this;
      var token = this.beginRead("identities");
      this.identitiesError = "";
      this.identitiesLoading = true;
      XidContract.read("getLinkedIdentities", [this.name, this.tld]).then(function (r) {
        if (!self.isCurrent("identities", token)) return;
        self.identities = XidContract.peersFrom(r);
        self.identitiesLoading = false;
        self.linked.onOwnerChanged();
        Page.render();
      }).catch(function () {
        if (!self.isCurrent("identities", token)) return;
        self.identitiesError = "Could not load linked identities. Refresh this name to try again.";
        self.identitiesLoading = false;
        Page.render();
      });
      this.loadContentRoot();
    }

    loadContentRoot() {
      var self = this;
      var token = this.beginRead("root");
      this.contentRootError = "";
      XidContract.read("getContentRoot", [this.name, this.tld]).then(function (r) {
        if (!self.isCurrent("root", token)) return;
        self.contentRoot = String(r[0] || "");
        self.contentRootUpdatedAt = r[1] || 0n;
        Page.render();
      }).catch(function () {
        if (!self.isCurrent("root", token)) return;
        self.contentRootError = "Could not load the content root.";
        Page.render();
      });
    }

    loadPrimary() {
      var self = this;
      var token = this.beginRead("primary");
      if (!Wallet.address) { this.primaryName = ""; this.primaryTld = ""; Page.render(); return; }
      XidContract.read("getPrimaryName", [Wallet.address]).then(function (r) {
        if (!self.isCurrent("primary", token)) return;
        self.primaryName = String(r[0] || "");
        self.primaryTld = String(r[1] || "");
        Page.render();
      }).catch(function () {});
    }

    handleSetPrimary() {
      var self = this;
      if (this.primaryTx.isBusy) return false;
      this.primaryTx.run("setPrimaryName", [this.name, this.tld], function () { self.loadPrimary(); });
      return false;
    }

    renderBackLink(owner) {
      var href = this.fromStats ? "?Stats" : owner ? "?MyNames" : "?Search";
      var label = this.fromStats ? "Stats" : owner ? "My Names" : "Search";
      return h("a.back-link", { href: href, onclick: Page.handleLinkClick }, "← Back to " + label);
    }

    render() {
      if (this.resolveLoading && this.owner === null) {
        return h("p.mid", { key: "name-loading", style: "padding:32px 0" }, "Loading...");
      }
      if (this.resolveError || this.owner === XidContract.ZERO) {
        return h("div.stack", { key: "name-unavailable" }, [
          this.renderBackLink(false),
          h("h1.break", this.name + "." + this.tld),
          this.resolveError
            ? h("div.card.stack-sm", [h("p.text-err", { role: "alert" }, this.resolveError), h("button.btn", { type: "button", onclick: this.handleRetry }, "Try again")])
            : h("div.card.stack-sm", [h("p.mid", "This name is not registered."), h("a.btn.btn-primary", { href: "?Register&name=" + encodeURIComponent(this.name + "." + this.tld), onclick: Page.handleLinkClick }, "Register this name")])
        ]);
      }
      var owner = this.isOwner(), primary = this.isPrimary(), tx = this.primaryTx;
      return h("div.stack.NameDetailPage", { key: "name-" + this.tld + "-" + this.name }, [
        h("div", [
          this.renderBackLink(owner),
          h("div.row-between", [h("h1.break", { style: "font-size:24px" }, [this.name, h("span.dim", "." + this.tld)]), h("button.btn.btn-sm", { type: "button", onclick: this.handleRetry }, "Refresh")]),
          this.owner ? h("p.mid", { style: "margin-top:4px" }, [
            "Owner: ", h("span.mono", { style: "color:var(--epix-text)" }, Text.truncateAddress(this.owner)),
            owner ? h("span.pill.pill-accent", { style: "margin-left:8px" }, "You") : null,
            primary ? h("span.pill.pill-ok", { style: "margin-left:8px" }, "Primary Name") : null
          ]) : null,
          owner && !primary ? h("button.btn.btn-primary", { type: "button", onclick: this.handleSetPrimary, disabled: tx.isBusy, style: "margin-top:12px" },
            tx.isPending ? "Confirming..." : tx.isConfirming ? "Setting..." : "Set as Primary Name") : null,
          tx.isSuccess ? h("p.text-ok", { style: "margin-top:4px" }, "Primary name updated!") : null,
          errLine(tx)
        ]),
        this.profile.render(),
        this.linked.render(),
        this.dns.render(),
        owner ? this.transfer.render() : null
      ]);
    }
  }

  window.NameDetailPage = NameDetailPage;
})();
