(() => {
  const BTA = window.BTASpot;
  const {
    CAMPUS_OFFICE,
    MAX_FILES,
    MAX_BYTES,
    ALLOWED_MIMES,
    isAllowedImageFile,
    bindDropzone,
    PH_PHONE_RE,
    $,
    $$,
    esc,
    iconSvg,
    statusBadgeHtml,
    manilaNowParts,
    formatHumanDate,
    formatHumanTimestamp,
    formatRelativeTime,
    groupLocationsHtml,
    formatConfidence,
    showToast,
    setAlert,
    setFieldError,
    clearFormErrors,
    resetAuthForm,
    setButtonLoading,
    confirmAction,
    ensureCsrfToken,
    clearCsrfToken,
    apiFetch,
    renderGalleryHtml,
    openImageLightbox,
  } = BTA;

  const DRAFT_KEY = "btaspot_lost_report_draft_v1";

  const QUESTION_HINTS = {
    1: "State color, brand, model, size, or material.",
    2: "Describe scratches, stickers, keychains, patches, or wear.",
    3: "List items, cards, notes, or pockets inside (skip if not applicable).",
    4: "Mention initials, serial number, lockscreen photo, or distinctive marks.",
    5: "Note if you have a store receipt, box, or proof of purchase.",
  };

  const state = {
    user: null,
    categories: [],
    locations: [],
    items: [],
    reports: [],
    reportMatchesCount: new Map(),
    claims: [],
    claimsByItemId: new Map(),
    notifications: [],
    questions: [],
    selectedCategory: "",
    activeTab: "catalog",
    activeReportIdForMatches: null,
    pendingMatchDeletes: new Map(),
    files: {
      regId: [],
      report: [],
      claimEv: [],
    },
  };

  let onAuthChangeCallback = null;

  function clearStudentClientState() {
    state.user = null;
    state.items = [];
    state.reports = [];
    state.reportMatchesCount.clear();
    state.claims = [];
    state.claimsByItemId.clear();
    state.notifications = [];
    state.activeTab = "catalog";
    state.activeReportIdForMatches = null;
    state.pendingMatchDeletes.clear();
    try { sessionStorage.removeItem(DRAFT_KEY); } catch {}
    resetAuthForm("login-form");
    resetAuthForm("forgot-form");
    resetAuthForm("reset-password-form");
    resetAuthForm("profile-password-form");
    switchAuthPanel("login");
  }

  function pubFetch(path, options = {}, authSensitive = true) {
    return apiFetch("public", path, options, {
      onSessionExpired: authSensitive && state.user
        ? (msg) => {
          clearStudentClientState();
          if (onAuthChangeCallback) onAuthChangeCallback();
          showToast(msg, { isError: true });
        }
        : null,
    });
  }

  function updateReportContactBanner() {
    if (!state.user) return;
    const pref = state.user.default_contact_pref || "email";
    const dest = pref === "sms"
      ? `SMS · ${state.user.phone_number || "No phone on file"}`
      : `Email · ${state.user.email || "No email on file"}`;
    const strip = $("#report-contact-banner span");
    if (strip) {
      strip.innerHTML = `Match alerts will be sent via <strong>${esc(dest)}</strong>.`;
    }
  }

  function syncContactPrefHints(prefix) {
    const pref = $(`#${prefix}-pref`).value;
    const emailReq = $(`#${prefix}-email-req`);
    const phoneReq = $(`#${prefix}-phone-req`);
    const emailInput = $(`#${prefix}-email`);
    const phoneInput = $(`#${prefix}-phone`);
    const needEmail = pref === "email";
    const needSms = pref === "sms";
    if (emailReq) emailReq.textContent = needEmail ? "(Required)" : "(Optional)";
    if (phoneReq) phoneReq.textContent = needSms ? "(Required)" : "(Optional)";
    if (emailInput) {
      emailInput.required = needEmail;
      emailInput.setAttribute("aria-required", needEmail ? "true" : "false");
    }
    if (phoneInput) {
      phoneInput.required = needSms;
      phoneInput.setAttribute("aria-required", needSms ? "true" : "false");
    }
  }

  function fillProfileForms(user) {
    $("#prof-name").value = user.full_name || "";
    $("#prof-number").value = user.student_number || "";
    $("#prof-email").value = user.email || "";
    $("#prof-phone").value = user.phone_number || "";
    $("#prof-pref").value = user.default_contact_pref || "email";
    const passUser = $("#prof-pass-username");
    if (passUser) {
      const uid = user.student_number || user.email || "";
      passUser.value = uid;
      passUser.setAttribute("value", uid);
    }
    syncContactPrefHints("prof");
    $("#prof-current-pass").value = "";
    $("#prof-new-pass").value = "";
    $("#prof-confirm-pass").value = "";
  }

  function syncHeaderUser() {
    if (!state.user) return;
    $("#header-student-name").textContent = state.user.full_name || "Student";
    $("#header-student-number").textContent = state.user.student_number || "";
    fillProfileForms(state.user);
    updateReportContactBanner();
  }

  function switchAuthPanel(mode) {
    const isReset = mode === "reset";
    $("#auth-segmented").classList.toggle("hidden", isReset);
    $("#login-form").classList.toggle("hidden", mode !== "login");
    $("#register-form").classList.toggle("hidden", mode !== "register");
    $("#reset-panel").classList.toggle("hidden", !isReset);

    if (!isReset) {
      $("#auth-tab-login").classList.toggle("active", mode === "login");
      $("#auth-tab-login").setAttribute("aria-selected", mode === "login" ? "true" : "false");
      $("#auth-tab-register").classList.toggle("active", mode === "register");
      $("#auth-tab-register").setAttribute("aria-selected", mode === "register" ? "true" : "false");
    }
  }

  function switchTab(tab, historyMode = "push") {
    const validTabs = ["catalog", "report", "reports", "claims", "notifications", "profile"];
    const target = validTabs.includes(tab) ? tab : "catalog";
    state.activeTab = target;

    $$("[data-student-tab]").forEach((btn) => {
      const active = btn.dataset.studentTab === target;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    $("#open-notifications-btn").classList.toggle("active", target === "notifications");
    $("#open-profile-btn").classList.toggle("active", target === "profile");

    $$(".student-tab-panel").forEach((panel) => {
      panel.classList.toggle("hidden", panel.id !== `tab-${target}`);
    });

    const mode = historyMode === true ? "push" : (historyMode === false ? "none" : historyMode);
    const targetHash = `#${target}`;
    if (mode !== "none" && window.location.hash !== targetHash) {
      if (mode === "replace") {
        history.replaceState({ portalMode: "student", tab: target }, "", targetHash);
      } else {
        history.pushState({ portalMode: "student", tab: target }, "", targetHash);
      }
    }

    if (target === "catalog") loadItems(true);
    if (target === "report") {
      $("#report-form-layout").classList.remove("hidden");
      $("#report-confirmation-view").classList.add("hidden");
    }
    if (target === "reports") loadReports();
    if (target === "claims") loadClaims();
    if (target === "notifications") loadNotifications();
    if (target === "profile" && state.user) fillProfileForms(state.user);
  }

  function renderCategoryChips() {
    const container = $("#category-chips");
    if (!container) return;
    const current = state.selectedCategory;
    container.innerHTML = [
      `<button class="filter-chip ${current === "" ? "active" : ""}" type="button" data-chip-cat="">All Items</button>`,
      ...state.categories.map((c) => `
        <button class="filter-chip ${String(current) === String(c.category_id) ? "active" : ""}" type="button" data-chip-cat="${esc(c.category_id)}">
          ${esc(c.name)}
        </button>`),
    ].join("");
  }

  function populateLookups() {
    const catOpts = state.categories
      .map((c) => `<option value="${esc(c.category_id)}">${esc(c.name)}</option>`)
      .join("");
    $("#report-category").innerHTML = `<option value="">Select category</option>${catOpts}`;
    $("#filter-location").innerHTML = groupLocationsHtml(state.locations, "All locations");
    $("#report-location").innerHTML = groupLocationsHtml(state.locations, "Select location");
    renderCategoryChips();
  }

  async function loadLookups() {
    const [categories, locations] = await Promise.all([
      pubFetch("/categories"),
      pubFetch("/locations"),
    ]);
    state.categories = Array.isArray(categories) ? categories : [];
    state.locations = Array.isArray(locations) ? locations : [];
    populateLookups();
  }

  function indexClaims(claims) {
    state.claims = Array.isArray(claims) ? claims : [];
    const map = new Map();
    const priority = { approved: 3, pending: 2, rejected: 1 };
    for (const c of state.claims) {
      const id = Number(c.item_id);
      const prev = map.get(id);
      if (!prev || (priority[c.status] || 0) >= (priority[prev.status] || 0)) {
        map.set(id, c);
      }
    }
    state.claimsByItemId = map;
  }

  async function refreshClaimsIndex() {
    try {
      const claims = await pubFetch("/claims");
      indexClaims(claims);
    } catch {
      // Silent preload failure
    }
  }

  function updateGlobalMatchBanner(totalMatches) {
    const banner = $("#catalog-match-alert");
    const textEl = $("#catalog-match-alert-text");
    if (!banner || !textEl) return;
    if (totalMatches > 0) {
      textEl.innerHTML = `<strong>${totalMatches} ${totalMatches === 1 ? "possible match found" : "possible matches found"}</strong> for your active lost reports. Inspect them to verify ownership right away.`;
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
    }
  }

  function updateCatalogSummary(count) {
    const title = $("#filter-title").value.trim();
    const catId = state.selectedCategory;
    const locId = $("#filter-location").value;
    const dateVal = $("#filter-date").value;

    const chips = [];
    if (title) chips.push({ key: "title", label: `Search: "${title}"` });
    if (catId) {
      const cat = state.categories.find((c) => String(c.category_id) === String(catId));
      chips.push({ key: "category", label: cat ? cat.name : "Category" });
    }
    if (locId) {
      const loc = state.locations.find((l) => String(l.location_id) === String(locId));
      chips.push({ key: "location", label: loc ? loc.name : "Location" });
    }
    if (dateVal) chips.push({ key: "date", label: formatHumanDate(dateVal) });

    const countBadge = $("#active-filter-count");
    const drawerFilterCount = (locId ? 1 : 0) + (dateVal ? 1 : 0);
    countBadge.textContent = String(drawerFilterCount);
    countBadge.classList.toggle("hidden", drawerFilterCount === 0);

    $("#catalog-summary").textContent = `${count} unclaimed ${count === 1 ? "item" : "items"} held at desk`;
    $("#active-filters-chips").innerHTML = chips.map((ch) => `
      <button class="active-chip" type="button" data-clear-filter="${esc(ch.key)}">
        <span>${esc(ch.label)}</span>
        ${iconSvg("close", "icon-xs")}
      </button>
    `).join("");
  }

  function renderCatalogSkeletons() {
    const container = $("#catalog-container");
    container.className = "items-grid";
    container.innerHTML = Array.from({ length: 4 }).map(() => `
      <div class="skeleton-card" aria-hidden="true">
        <div class="skeleton-line w-40"></div>
        <div class="skeleton-line h-lg w-75"></div>
        <div class="skeleton-line w-100"></div>
        <div class="skeleton-line w-75"></div>
      </div>
    `).join("");
  }

  function renderItems(items) {
    const container = $("#catalog-container");
    updateCatalogSummary(items.length);

    if (!items.length) {
      const q = $("#filter-title").value.trim();
      container.className = "";
      container.innerHTML = `
        <div class="state-box">
          <h2>${q ? `No found items match "${esc(q)}"` : "No unclaimed items found"}</h2>
          <p>File a lost report so BTA-SPOT monitors incoming Black Thorne Academy turn-ins and notifies you immediately when a match arrives.</p>
          <div class="state-actions">
            <button class="btn btn-primary" type="button" data-pivot-report="${esc(q)}">
              ${q ? `Report "${esc(q)}" as Lost` : "Report a Lost Item"}
            </button>
            <button class="btn btn-secondary" type="button" id="empty-reset-filters-btn">Clear Filters</button>
          </div>
        </div>`;
      return;
    }

    container.className = "items-grid";
    container.innerHTML = items.map((item) => {
      const hasImages = Array.isArray(item.images) && item.images.length > 0;
      const existingClaim = state.claimsByItemId.get(Number(item.item_id));
      const hasActiveClaim = existingClaim && (existingClaim.status === "pending" || existingClaim.status === "approved");

      const topBlock = hasImages
        ? `<div class="item-photo">
             <img src="${esc(item.images[0].url)}" alt="${esc(item.title)}">
             ${item.images.length > 1 ? `<span class="photo-count tabular">${item.images.length} photos</span>` : ""}
           </div>`
        : `<div class="item-custody-bar">
             <span class="item-cat-label">
               ${iconSvg("tag", "icon-xs")}
               <span>${esc(item.category_name || "Found Item")}</span>
             </span>
             <span class="item-custody-note tabular">Ref #${esc(item.item_id)}</span>
           </div>`;

      const claimBadge = hasActiveClaim
        ? `<div class="item-meta-row">
             ${statusBadgeHtml(existingClaim.status, `Your Claim: ${existingClaim.status}`)}
           </div>`
        : "";

      const actionBtn = hasActiveClaim
        ? `<button class="btn btn-secondary btn-sm" type="button" data-view-claim="${esc(existingClaim.claim_id)}">View Your Claim</button>`
        : `<button class="btn btn-primary btn-sm" type="button" data-view-item="${esc(item.item_id)}">Inspect &amp; Claim</button>`;

      return `
        <article class="item-card">
          ${topBlock}
          <div class="item-body">
            ${hasImages ? `<div class="item-meta-row"><span class="category-tag">${iconSvg("tag", "icon-xs")}<span>${esc(item.category_name || "Uncategorized")}</span></span></div>` : ""}
            ${claimBadge}
            <h2 class="item-title">${esc(item.title)}</h2>
            <p class="item-desc">${esc(item.description || "No description provided.")}</p>
            <div class="item-location-line">
              ${iconSvg("pin", "icon-xs")}
              <span>${esc(item.location_found || "Campus")}</span>
            </div>
            <div class="item-card-foot">
              <span class="item-logged tabular">${esc(formatHumanDate(item.date_found, item.time_found))}</span>
              ${actionBtn}
            </div>
          </div>
        </article>`;
    }).join("");
  }

  async function loadItems(useFilters = false) {
    renderCatalogSkeletons();
    try {
      let path = "/items";
      if (useFilters) {
        const params = new URLSearchParams();
        const title = $("#filter-title").value.trim();
        const categoryId = state.selectedCategory;
        const locationId = $("#filter-location").value;
        const dateFound = $("#filter-date").value;
        if (title) params.set("title", title);
        if (categoryId) params.set("category_id", categoryId);
        if (locationId) params.set("location_id", locationId);
        if (dateFound) params.set("date_found", dateFound);
        const qs = params.toString();
        if (qs) path = `/items/search?${qs}`;
      }
      const items = await pubFetch(path);
      state.items = Array.isArray(items) ? items : [];
      renderItems(state.items);
    } catch (err) {
      const container = $("#catalog-container");
      container.className = "";
      container.innerHTML = `<div class="state-box"><h2>Unable to load found items</h2><p>${esc(err.message)}</p></div>`;
    }
  }

  function openItemModal(item) {
    const existingClaim = state.claimsByItemId.get(Number(item.item_id));
    const hasActiveClaim = existingClaim && (existingClaim.status === "pending" || existingClaim.status === "approved");

    $("#item-modal-title").textContent = item.title || "Found Item";
    $("#item-modal-sub").textContent = `${item.category_name || "Item"} · Found at ${item.location_found || "campus"}`;

    const imagesHtml = Array.isArray(item.images) && item.images.length
      ? `<h3 class="modal-section-heading">Photos</h3>
         ${renderGalleryHtml(item.images, { captionPrefix: item.title || "Found Item Photo", altFallback: item.title || "Found item photo", showHint: true })}`
      : "";

    $("#item-modal-body").innerHTML = `
      <dl class="detail-list">
        <div><dt>Category</dt><dd>${esc(item.category_name || "—")}</dd></div>
        <div><dt>Location Found</dt><dd>${esc(item.location_found || "—")}</dd></div>
        <div><dt>Date &amp; Time Found</dt><dd class="tabular">${esc(formatHumanDate(item.date_found, item.time_found))}</dd></div>
        <div><dt>Status</dt><dd>${statusBadgeHtml(item.status || "unclaimed", (item.status || "unclaimed") === "unclaimed" ? "Held at Desk" : "")}</dd></div>
      </dl>
      <h3 class="modal-section-heading">Item Description</h3>
      <p class="modal-desc-copy">${esc(item.description || "No description provided.")}</p>
      <div class="privacy-note">
        ${iconSvg("shield", "icon-sm")}
        <span>To claim this item, answer a few private ownership questions so the Black Thorne Academy Lost &amp; Found desk can confirm it belongs to you.</span>
      </div>
      ${imagesHtml}
    `;

    $("#item-modal-foot").innerHTML = `
      <button class="btn btn-secondary" type="button" data-close-modal>Close</button>
      ${hasActiveClaim
        ? `<button class="btn btn-primary" type="button" id="modal-view-existing-claim-btn">View Your Claim (${esc(existingClaim.status)})</button>`
        : `<button class="btn btn-primary" type="button" id="modal-claim-btn">Submit Ownership Claim</button>`}
    `;

    if (hasActiveClaim) {
      $("#modal-view-existing-claim-btn").addEventListener("click", () => {
        $("#item-modal").close();
        openClaimDetailModal(existingClaim.claim_id);
      });
    } else {
      $("#modal-claim-btn").addEventListener("click", () => {
        $("#item-modal").close();
        openClaimModal(item);
      });
    }
    $("#item-modal").showModal();
  }

  async function openClaimModal(item) {
    $("#claim-item-id").value = item.item_id;
    $("#claim-modal-title").textContent = `Claim: ${item.title}`;
    $("#claim-form").reset();
    $("#claim-item-id").value = item.item_id;
    state.files.claimEv = [];
    renderPreviewList("claimEv", "claim-evidence-preview");
    setAlert($("#claim-alert"), "");

    $("#claim-item-context").innerHTML = `
      <dl class="detail-list">
        <div><dt>Found Item</dt><dd>${esc(item.title)}</dd></div>
        <div><dt>Location Found</dt><dd>${esc(item.location_found || "Campus")}</dd></div>
        <div><dt>Category</dt><dd>${esc(item.category_name || "—")}</dd></div>
        <div><dt>Date Found</dt><dd class="tabular">${esc(formatHumanDate(item.date_found, item.time_found))}</dd></div>
      </dl>
    `;

    if (!state.questions.length) {
      try {
        const qs = await pubFetch("/claims/evidence-questions");
        state.questions = Array.isArray(qs) ? qs : [];
      } catch (err) {
        showToast(err.message, { isError: true });
        return;
      }
    }

    const textQuestions = state.questions.filter((q) => Number(q.question_id) !== 6);
    const q6 = state.questions.find((q) => Number(q.question_id) === 6);
    if (q6) {
      $("#claim-q6-label").textContent = `6. ${q6.label} of Ownership (Optional · up to 5 images, max 5 MB each)`;
    }

    $("#claim-questions-container").innerHTML = textQuestions.map((q) => `
      <div class="field span-2">
        <label for="q-${esc(q.question_id)}">${esc(q.question_id)}. ${esc(q.label)}</label>
        <textarea id="q-${esc(q.question_id)}" class="textarea" data-question-id="${esc(q.question_id)}" maxlength="2000"
          placeholder="${esc(QUESTION_HINTS[Number(q.question_id)] || "Provide identifying details if applicable")}"></textarea>
      </div>
    `).join("");

    $("#claim-modal").showModal();
  }

  async function refreshActiveReportMatchCounts() {
    const active = state.reports.filter((r) => r.status === "active");
    const counts = new Map();
    await Promise.all(active.map(async (r) => {
      try {
        const matches = await pubFetch(`/lost-reports/${r.lost_report_id}/matches`);
        counts.set(Number(r.lost_report_id), Array.isArray(matches) ? matches.length : 0);
      } catch {
        counts.set(Number(r.lost_report_id), 0);
      }
    }));
    state.reportMatchesCount = counts;
    let totalMatches = 0;
    for (const c of counts.values()) totalMatches += c;

    const navBadge = $("#matches-nav-badge");
    navBadge.textContent = String(totalMatches);
    navBadge.classList.toggle("hidden", totalMatches === 0);
    updateGlobalMatchBanner(totalMatches);
  }

  async function loadReports() {
    const container = $("#reports-container");
    container.innerHTML = `<div class="case-list">${Array.from({ length: 2 }).map(() => `<div class="skeleton-card"><div class="skeleton-line w-40"></div><div class="skeleton-line h-lg w-75"></div><div class="skeleton-line w-100"></div></div>`).join("")}</div>`;

    try {
      const reports = await pubFetch("/lost-reports");
      state.reports = Array.isArray(reports) ? reports : [];
      if (!state.reports.length) {
        container.innerHTML = `
          <div class="state-box">
            <h2>No lost reports yet</h2>
            <p>Submit a lost report whenever you misplace an item so BTA-SPOT watches incoming turn-ins for you.</p>
            <div class="state-actions">
              <button class="btn btn-primary" type="button" data-jump-tab="report">Report a Lost Item</button>
            </div>
          </div>`;
        updateGlobalMatchBanner(0);
        return;
      }

      await refreshActiveReportMatchCounts();

      container.innerHTML = `<div class="case-list">${state.reports.map((r) => {
        const matchCount = state.reportMatchesCount.get(Number(r.lost_report_id)) || 0;
        const matchBanner = r.status === "active" && matchCount > 0
          ? `<div class="match-banner">
               <span>${matchCount} ${matchCount === 1 ? "Possible Match Found" : "Possible Matches Found"}</span>
               <button class="btn btn-primary btn-sm" type="button" data-view-matches="${esc(r.lost_report_id)}">Inspect</button>
             </div>`
          : "";

        return `
          <article class="case-card">
            <div class="case-head">
              <span class="code-text">${esc(r.report_code)}</span>
              ${statusBadgeHtml(r.status)}
            </div>
            <h2 class="case-title">${esc(r.title)}</h2>
            <p class="item-desc">${esc(r.description || "No description provided.")}</p>
            <div class="case-meta tabular">
              <span>${esc(r.category_name || "Uncategorized")}</span>
              <span>${esc(r.location_lost || "Campus")}</span>
              <span>${esc(formatHumanDate(r.date_lost, r.time_lost))}</span>
            </div>
            ${matchBanner}
            <div class="case-foot">
              ${r.status === "active"
                ? `<button class="btn btn-secondary btn-sm" type="button" data-view-matches="${esc(r.lost_report_id)}">
                     ${matchCount > 0 ? `View Matches (${matchCount})` : "Check Matches"}
                   </button>`
                : `<span class="field-hint">No longer matching</span>`}
              ${r.status === "active"
                ? `<button class="btn btn-danger btn-sm" type="button" data-cancel-report="${esc(r.lost_report_id)}" data-report-code="${esc(r.report_code)}">Cancel Report</button>`
                : ""}
            </div>
          </article>`;
      }).join("")}</div>`;
    } catch (err) {
      container.innerHTML = `<div class="state-box"><h2>Unable to load reports</h2><p>${esc(err.message)}</p></div>`;
    }
  }

  function renderMatchCardHtml(m, reportId) {
    const conf = formatConfidence(m.semantic_score);
    const existingClaim = state.claimsByItemId.get(Number(m.item_id));
    const hasActiveClaim = existingClaim && (existingClaim.status === "pending" || existingClaim.status === "approved");
    const thumb = Array.isArray(m.images) && m.images[0]?.url
      ? `<img src="${esc(m.images[0].url)}" alt="${esc(m.title)}">`
      : iconSvg("tag", "icon-lg");

    const claimBtn = hasActiveClaim
      ? `<button class="btn btn-secondary btn-sm" type="button" data-view-claim="${esc(existingClaim.claim_id)}">Your Claim: ${esc(existingClaim.status)}</button>`
      : `<button class="btn btn-primary btn-sm" type="button" data-match-claim="${esc(m.item_id)}" data-match-title="${esc(m.title)}" data-match-loc="${esc(m.location_found || "")}" data-match-cat="${esc(m.category_name || "")}" data-match-date="${esc(m.date_found || "")}" data-match-time="${esc(m.time_found || "")}">Claim This Item</button>`;

    return `
      <div class="match-card" data-match-card="${esc(m.match_id)}">
        <div class="match-thumb">${thumb}</div>
        <div class="match-body">
          <div class="item-meta-row">
            <h3 class="match-title">${esc(m.title)}</h3>
            <span class="status-pill ${esc(conf.cls)} tabular">${iconSvg(conf.icon, "icon-xs")}<span>${esc(conf.label)}</span></span>
          </div>
          <p class="field-hint">${esc(m.description || "No description provided.")}</p>
          <p class="field-hint tabular">
            ${esc(m.category_name || "—")} · Found at ${esc(m.location_found || "—")} · ${esc(formatHumanDate(m.date_found, m.time_found))}
          </p>
          <div class="row-actions">
            ${claimBtn}
            <button class="btn btn-secondary btn-sm" type="button" data-match-detail="${esc(m.item_id)}">View Details</button>
            <button class="btn btn-ghost btn-sm" type="button" data-dismiss-match="${esc(m.match_id)}" data-dismiss-report="${esc(reportId)}">Not My Item</button>
          </div>
        </div>
      </div>`;
  }

  async function openMatchesModal(reportId) {
    state.activeReportIdForMatches = reportId;
    const report = state.reports.find((r) => Number(r.lost_report_id) === Number(reportId));
    $("#detail-modal-title").textContent = `Possible Matches (${report?.report_code || `#${reportId}`})`;
    $("#detail-modal-sub").textContent = report ? report.title : "Found items resembling your lost report";
    $("#detail-modal-body").innerHTML = `<div class="skeleton-card"><div class="skeleton-line w-75"></div><div class="skeleton-line w-100"></div></div>`;
    $("#detail-modal-foot").innerHTML = `<button class="btn btn-secondary" type="button" data-close-modal>Close</button>`;
    $("#detail-modal").showModal();

    try {
      const matches = await pubFetch(`/lost-reports/${reportId}/matches`);
      const visible = (Array.isArray(matches) ? matches : [])
        .filter((m) => !state.pendingMatchDeletes.has(String(m.match_id)));

      if (!visible.length) {
        $("#detail-modal-body").innerHTML = `
          <div class="state-box">
            <h3>No matches right now</h3>
            <p>Whenever a newly turned-in item resembles your report, it will appear here and trigger an alert.</p>
          </div>`;
        return;
      }
      $("#detail-modal-body").innerHTML = visible.map((m) => renderMatchCardHtml(m, reportId)).join("");
    } catch (err) {
      $("#detail-modal-body").innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
    }
  }

  async function loadClaims() {
    const container = $("#claims-container");
    container.innerHTML = `<div class="case-list">${Array.from({ length: 2 }).map(() => `<div class="skeleton-card"><div class="skeleton-line w-40"></div><div class="skeleton-line h-lg w-75"></div></div>`).join("")}</div>`;

    try {
      const claims = await pubFetch("/claims");
      indexClaims(claims);
      if (!state.claims.length) {
        container.innerHTML = `
          <div class="state-box">
            <h2>No claims submitted yet</h2>
            <p>Browse unclaimed found items and submit ownership details when you spot your property.</p>
            <div class="state-actions">
              <button class="btn btn-primary" type="button" data-jump-tab="catalog">Browse Found Items</button>
            </div>
          </div>`;
        return;
      }

      container.innerHTML = `<div class="case-list">${state.claims.map((c) => `
        <article class="case-card">
          <div class="case-head">
            <span class="code-text">${esc(c.claim_code)}</span>
            ${statusBadgeHtml(c.status)}
          </div>
          <h2 class="case-title">${esc(c.item_title || `Item #${c.item_id}`)}</h2>
          <div class="case-meta tabular">
            <span>Location: ${esc(c.item_location || "Campus")}</span>
            <span>Submitted ${esc(formatHumanTimestamp(c.created_at))}</span>
          </div>
          <div class="case-foot">
            <span class="field-hint">${c.status === "approved" ? "Ready for office pickup" : c.status === "pending" ? "Awaiting office review" : "Closed"}</span>
            <button class="btn btn-secondary btn-sm" type="button" data-view-claim="${esc(c.claim_id)}">View Progress &amp; Evidence</button>
          </div>
        </article>
      `).join("")}</div>`;
    } catch (err) {
      container.innerHTML = `<div class="state-box"><h2>Unable to load claims</h2><p>${esc(err.message)}</p></div>`;
    }
  }

  async function openClaimDetailModal(claimId) {
    $("#detail-modal-title").textContent = "Claim Evidence & Status";
    $("#detail-modal-sub").textContent = "";
    $("#detail-modal-body").innerHTML = `<div class="skeleton-card"><div class="skeleton-line w-75"></div><div class="skeleton-line w-100"></div></div>`;
    $("#detail-modal-foot").innerHTML = `<button class="btn btn-secondary" type="button" data-close-modal>Close</button>`;
    $("#detail-modal").showModal();

    try {
      const claim = await pubFetch(`/claims/${claimId}`);
      $("#detail-modal-title").textContent = `Claim ${claim.claim_code}`;
      $("#detail-modal-sub").textContent = claim.item_title || "";

      const step1Cls = "done";
      const step2Cls = claim.status === "pending" ? "current" : "done";
      const step3Cls = claim.status === "approved" ? "done" : claim.status === "rejected" ? "rejected" : "";
      const step3Label = claim.status === "approved"
        ? "Approved · Ready for Pickup"
        : claim.status === "rejected"
          ? "Claim Not Approved"
          : "Campus Pickup";

      const pickupHtml = claim.status === "approved"
        ? `<div class="pickup-callout">
             <strong>Ready for In-Person Pickup</strong>
             <div>${esc(CAMPUS_OFFICE.desk)} · ${esc(CAMPUS_OFFICE.building)} (${esc(CAMPUS_OFFICE.hours)}).</div>
             <div class="pickup-callout-line">${esc(CAMPUS_OFFICE.pickupRule)} Reference: <span class="code-text">${esc(claim.claim_code)}</span></div>
           </div>`
        : claim.status === "pending"
          ? `<div class="pickup-callout">
               <strong>Under Lost &amp; Found Verification</strong>
               <div>${esc(CAMPUS_OFFICE.pickupRule)} We will notify you as soon as review finishes.</div>
             </div>`
          : claim.status === "rejected"
            ? `<div class="pickup-callout rejected-callout">
                 <strong>Claim Not Approved</strong>
                 <div>${claim.rejection_reason
                   ? `<strong>Staff Note:</strong> ${esc(claim.rejection_reason)}`
                   : "The submitted ownership details did not sufficiently match the item held on file."}</div>
                 <div class="pickup-callout-line">Have additional proof or questions? Visit ${esc(CAMPUS_OFFICE.desk)} (${esc(CAMPUS_OFFICE.hours)}) with your Student ID.</div>
               </div>`
            : "";

      const evidenceHtml = Array.isArray(claim.evidence) && claim.evidence.length
        ? claim.evidence.map((ev) => `
          <div class="evidence-item">
            <div class="evidence-q">${esc(ev.question || `Question ${ev.question_id}`)}</div>
            ${ev.answer ? `<div class="evidence-a">${esc(ev.answer)}</div>` : ""}
            ${Array.isArray(ev.images) && ev.images.length
              ? renderGalleryHtml(ev.images, {
                  captionPrefix: ev.question || `Question ${ev.question_id} — Proof Photo`,
                  altFallback: "Claim evidence photo",
                  showHint: true,
                })
              : ""}
          </div>`).join("")
        : `<p class="field-hint">No evidence entries recorded.</p>`;

      const claimPhotosHtml = Array.isArray(claim.images) && claim.images.length
        ? `<h3 class="modal-section-heading">Additional Claim Photos</h3>${renderGalleryHtml(claim.images, {
            captionPrefix: `Claim ${claim.claim_code} — Additional Photo`,
            altFallback: "Additional claim photo",
            showHint: true,
          })}`
        : "";

      $("#detail-modal-body").innerHTML = `
        <div class="claim-steps">
          <div class="claim-step ${step1Cls}"><strong>1. Submitted</strong><span class="tabular">${esc(formatHumanTimestamp(claim.created_at))}</span></div>
          <div class="claim-step ${step2Cls}"><strong>2. Verification</strong><span>${claim.status === "pending" ? "In review" : "Completed"}</span></div>
          <div class="claim-step ${step3Cls}"><strong>3. ${esc(step3Label)}</strong><span>${claim.status === "approved" ? "Visit desk" : claim.status === "rejected" ? "Contact desk for help" : "Pending review"}</span></div>
        </div>
        ${pickupHtml}
        <dl class="detail-list">
          <div><dt>Status</dt><dd>${statusBadgeHtml(claim.status)}</dd></div>
          <div><dt>Item</dt><dd>${esc(claim.item_title || "—")}</dd></div>
          <div><dt>Location Found</dt><dd>${esc(claim.item_location || "—")}</dd></div>
          <div><dt>Submitted</dt><dd class="tabular">${esc(formatHumanTimestamp(claim.created_at))}</dd></div>
        </dl>
        <h3 class="modal-section-heading">Submitted Ownership Proof</h3>
        ${evidenceHtml}
        ${claimPhotosHtml}
      `;
    } catch (err) {
      $("#detail-modal-body").innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
    }
  }

  async function refreshUnreadCount() {
    try {
      const res = await pubFetch("/notifications/unread-count");
      const count = Number(res.unread || 0);
      const badge = $("#notif-badge");
      badge.textContent = String(count);
      badge.classList.toggle("hidden", count === 0);
      $("#notif-sr-label").textContent = `${count} unread notifications`;
      $("#mark-all-read-btn").disabled = count === 0;
    } catch {
      // Ignore badge error
    }
  }

  function parseNotificationTarget(description) {
    const text = String(description || "");
    const claimMatch = text.match(/\b((?:DEMO-)?CLM-[A-Z0-9-]+)\b/i);
    if (claimMatch) {
      return { type: "claim", code: claimMatch[1].toUpperCase(), label: "Open Claim" };
    }
    const reportMatch = text.match(/\b((?:DEMO-)?LR-[A-Z0-9-]+)\b/i);
    if (reportMatch) {
      return { type: "report", code: reportMatch[1].toUpperCase(), label: "Open Report" };
    }
    return null;
  }

  async function openNotificationTarget(notifId, targetType, targetCode) {
    const notif = state.notifications.find((n) => String(n.notification_id) === String(notifId));
    if (notif && notif.status === "unread") {
      try {
        await pubFetch(`/notifications/read/${notif.notification_id}`, { method: "PATCH" });
        notif.status = "read";
        refreshUnreadCount();
      } catch {
        // Non-blocking read mark
      }
    }

    if (targetType === "claim") {
      switchTab("claims");
      try {
        const claims = await pubFetch("/claims");
        state.claims = Array.isArray(claims) ? claims : [];
        const match = state.claims.find((c) => String(c.claim_code || "").toUpperCase() === targetCode);
        if (match) {
          openClaimDetailModal(match.claim_id);
        } else {
          showToast(`Claim ${targetCode} is no longer available.`, { isError: true });
        }
      } catch {
        showToast(`Unable to open claim ${targetCode}.`, { isError: true });
      }
      return;
    }

    if (targetType === "report") {
      switchTab("reports");
      try {
        const reports = await pubFetch("/lost-reports");
        state.reports = Array.isArray(reports) ? reports : [];
        const match = state.reports.find((r) => String(r.report_code || "").toUpperCase() === targetCode);
        if (!match) {
          showToast(`Lost report ${targetCode} is no longer available.`, { isError: true });
          return;
        }
        if (match.status === "active") {
          openMatchesModal(match.lost_report_id);
        } else {
          showToast(`Showing report ${targetCode} (${match.status}).`);
        }
      } catch {
        showToast(`Unable to open report ${targetCode}.`, { isError: true });
      }
    }
  }

  async function loadNotifications() {
    const container = $("#notifications-container");
    container.innerHTML = `<div class="notif-list"><div class="skeleton-card"><div class="skeleton-line w-75"></div><div class="skeleton-line w-40"></div></div></div>`;

    try {
      const rows = await pubFetch("/notifications");
      state.notifications = Array.isArray(rows) ? rows : [];
      if (!state.notifications.length) {
        const pref = state.user?.default_contact_pref === "sms"
          ? `SMS (${state.user.phone_number || "not set"})`
          : `Email (${state.user?.email || "not set"})`;
        container.innerHTML = `
          <div class="state-box">
            <h2>All caught up</h2>
            <p>We'll notify you here and via <strong>${esc(pref)}</strong> when a match or claim update arrives.</p>
            <div class="state-actions">
              <button class="btn btn-secondary" type="button" data-jump-tab="profile">Update Alert Preference</button>
            </div>
          </div>`;
        $("#mark-all-read-btn").disabled = true;
        return;
      }

      const unreadCount = state.notifications.filter((n) => n.status === "unread").length;
      $("#mark-all-read-btn").disabled = unreadCount === 0;

      container.innerHTML = `<div class="notif-list">${state.notifications.map((n) => {
        const target = parseNotificationTarget(n.description);
        const bodyHtml = target
          ? `<button class="notif-link-btn" type="button" data-open-notif-id="${esc(n.notification_id)}" data-open-notif-type="${esc(target.type)}" data-open-notif-code="${esc(target.code)}">
               <span class="notif-desc">${n.status === "unread" ? '<span class="unread-dot" aria-hidden="true"></span>' : ""}${esc(n.description)}</span>
               <span class="field-hint tabular notif-time">${esc(formatRelativeTime(n.created_at) || formatHumanTimestamp(n.created_at))}</span>
             </button>`
          : `<div>
               <div>${n.status === "unread" ? '<span class="unread-dot" aria-hidden="true"></span>' : ""}${esc(n.description)}</div>
               <div class="field-hint tabular notif-time">${esc(formatRelativeTime(n.created_at) || formatHumanTimestamp(n.created_at))}</div>
             </div>`;
        return `
        <div class="notif-item ${n.status === "unread" ? "unread" : ""}">
          ${bodyHtml}
          <div class="notif-action-group">
            ${target ? `<button class="btn btn-secondary btn-sm" type="button" data-open-notif-id="${esc(n.notification_id)}" data-open-notif-type="${esc(target.type)}" data-open-notif-code="${esc(target.code)}">${esc(target.label)}</button>` : ""}
            ${n.status === "unread" ? `<button class="btn btn-secondary btn-sm" type="button" data-read-notif="${esc(n.notification_id)}">Mark read</button>` : ""}
          </div>
        </div>`;
      }).join("")}</div>`;
      refreshUnreadCount();
    } catch (err) {
      container.innerHTML = `<div class="state-box"><h2>Unable to load notifications</h2><p>${esc(err.message)}</p></div>`;
    }
  }

  function renderPreviewList(fileKey, containerId, summaryLabelId) {
    const files = state.files[fileKey] || [];
    const container = document.getElementById(containerId);
    if (!container) return;
    if (summaryLabelId) {
      const labelEl = document.getElementById(summaryLabelId);
      if (labelEl) {
        labelEl.textContent = files.length ? files[0].name : "Upload a clear photo of your student ID";
      }
    }
    container.innerHTML = files.map((file, idx) => {
      const url = URL.createObjectURL(file);
      return `
        <span class="preview-chip">
          <button class="preview-open-btn" type="button" data-preview-file-key="${esc(fileKey)}" data-preview-file-index="${idx}" aria-label="Inspect full-resolution ${esc(file.name)}">
            <img src="${url}" alt="${esc(file.name)}">
            <span>${esc(file.name)}</span>
          </button>
          <button class="preview-remove" type="button" data-remove-file="${esc(fileKey)}" data-file-index="${idx}" aria-label="Remove ${esc(file.name)}">
            ${iconSvg("close", "icon-xs")}
          </button>
        </span>`;
    }).join("");
    $$("img", container).forEach((img) => {
      img.addEventListener("load", () => URL.revokeObjectURL(img.src), { once: true });
    });
  }

  function bindFilePicker(inputId, fileKey, previewId, maxAllowed, errorId, summaryLabelId, alertId) {
    const input = document.getElementById(inputId);
    if (!input) return;

    function handleIncoming(incoming) {
      if (errorId) setFieldError(errorId.replace(/^err-/, ""), "");
      const alertEl = alertId ? document.getElementById(alertId) : null;
      const accepted = maxAllowed === 1 ? [] : [...state.files[fileKey]];
      const errors = [];
      for (const file of incoming) {
        if (!isAllowedImageFile(file)) {
          errors.push(`"${file.name}" is not a supported image (use JPEG, PNG, or WebP).`);
          continue;
        }
        if (file.size > MAX_BYTES) {
          errors.push(`"${file.name}" exceeds the 5 MB file size limit.`);
          continue;
        }
        if (accepted.length >= maxAllowed) {
          errors.push(`Maximum of ${maxAllowed} ${maxAllowed === 1 ? "image" : "images"} allowed.`);
          break;
        }
        accepted.push(file);
      }
      if (errors.length) {
        if (errorId) setFieldError(errorId.replace(/^err-/, ""), errors[0]);
        if (alertEl) setAlert(alertEl, errors.join(" "), "error");
        showToast(errors[0], { isError: true });
      } else if (alertEl && alertEl.classList.contains("alert-error")) {
        setAlert(alertEl, "");
      }
      state.files[fileKey] = accepted;
      renderPreviewList(fileKey, previewId, summaryLabelId);
    }

    input.addEventListener("change", () => {
      handleIncoming(Array.from(input.files || []));
      input.value = "";
    });
    bindDropzone(input, handleIncoming);
  }

  function saveDraft() {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({
        title: $("#report-title").value,
        category_id: $("#report-category").value,
        location_id: $("#report-location").value,
        description: $("#report-description").value,
      }));
    } catch {
      // Ignore storage quota errors
    }
  }

  function restoreDraft() {
    const banner = $("#report-draft-banner");
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY);
      if (!raw) {
        banner?.classList.add("hidden");
        return;
      }
      const d = JSON.parse(raw);
      let restored = false;
      if (d.title) { $("#report-title").value = d.title; restored = true; }
      if (d.category_id) { $("#report-category").value = d.category_id; restored = true; }
      if (d.location_id) { $("#report-location").value = d.location_id; restored = true; }
      if (d.description) { $("#report-description").value = d.description; restored = true; }
      banner?.classList.toggle("hidden", !restored);
    } catch {
      banner?.classList.add("hidden");
    }
  }

  function setManilaDateLimits() {
    const { date } = manilaNowParts();
    $("#filter-date").max = date;
    $("#report-date").max = date;
    if (!$("#report-date").value) $("#report-date").value = date;
  }

  async function flushPendingMatchDeletes() {
    const entries = Array.from(state.pendingMatchDeletes.entries());
    state.pendingMatchDeletes.clear();
    for (const [matchId, pending] of entries) {
      clearTimeout(pending.timer);
      try {
        await pubFetch(`/lost-reports/${pending.reportId}/matches/${matchId}`, { method: "DELETE" });
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  function scheduleMatchDismissal(reportId, matchId) {
    const card = document.querySelector(`[data-match-card="${matchId}"]`);
    if (card) card.classList.add("hidden");

    const existingBanner = document.querySelector(`[data-undo-match-banner="${matchId}"]`);
    existingBanner?.remove();

    let banner = null;
    if (card && card.parentNode) {
      banner = document.createElement("div");
      banner.className = "inline-undo-banner";
      banner.dataset.undoMatchBanner = String(matchId);
      banner.setAttribute("role", "status");
      banner.innerHTML = `
        <span>Match hidden from your list.</span>
        <button class="btn btn-secondary btn-sm" type="button">Undo</button>
      `;
      card.parentNode.insertBefore(banner, card);
    }

    const undoDismiss = () => {
      const item = state.pendingMatchDeletes.get(String(matchId));
      if (item) {
        clearTimeout(item.timer);
        state.pendingMatchDeletes.delete(String(matchId));
      }
      banner?.remove();
      if (card) card.classList.remove("hidden");
    };

    banner?.querySelector("button")?.addEventListener("click", undoDismiss);

    const timer = setTimeout(async () => {
      state.pendingMatchDeletes.delete(String(matchId));
      banner?.remove();
      try {
        await pubFetch(`/lost-reports/${reportId}/matches/${matchId}`, { method: "DELETE" });
        await refreshActiveReportMatchCounts();
        if (state.activeTab === "reports") loadReports();
      } catch (err) {
        if (card) card.classList.remove("hidden");
        showToast(err.message, { isError: true });
      }
    }, 6000);

    state.pendingMatchDeletes.set(String(matchId), { reportId, timer });

    if (!banner) {
      showToast("Match hidden from your list.", {
        duration: 6000,
        undoLabel: "Undo",
        onUndo: undoDismiss,
      });
    }
  }

  async function enterStudentPortal(user, initialTab = "") {
    state.user = user;
    syncHeaderUser();
    setManilaDateLimits();
    if (onAuthChangeCallback) onAuthChangeCallback();

    try {
      await Promise.all([
        loadLookups(),
        refreshClaimsIndex(),
        pubFetch("/lost-reports").then((r) => { state.reports = Array.isArray(r) ? r : []; }).catch(() => {}),
      ]);
      await refreshActiveReportMatchCounts();
    } catch (err) {
      showToast(err.message, { isError: true });
    }
    restoreDraft();
    switchTab(initialTab || state.activeTab || "catalog", false);
    await refreshUnreadCount();
  }

  async function checkSession() {
    setManilaDateLimits();
    try {
      const me = await pubFetch("/auth/me", {}, false);
      state.user = me;
      syncHeaderUser();
      return me;
    } catch {
      state.user = null;
      return null;
    }
  }

  function bindEvents() {
    $$("[data-auth-mode]").forEach((btn) => {
      btn.addEventListener("click", () => switchAuthPanel(btn.dataset.authMode));
    });

    $("#open-forgot-btn").addEventListener("click", () => {
      $("#reset-password-form").classList.add("hidden");
      setAlert($("#forgot-alert"), "");
      setAlert($("#reset-alert"), "");
      switchAuthPanel("reset");
    });

    $("#back-to-login-btn").addEventListener("click", () => switchAuthPanel("login"));
    $("#show-reset-step2-btn").addEventListener("click", () => {
      $("#reset-password-form").classList.remove("hidden");
    });

    $("#reg-pref").addEventListener("change", () => syncContactPrefHints("reg"));
    $("#prof-pref").addEventListener("change", () => syncContactPrefHints("prof"));
    syncContactPrefHints("reg");

    bindFilePicker("reg-id", "regId", "reg-id-preview", 1, "err-reg-id", "reg-id-label", "register-alert");
    bindFilePicker("report-images", "report", "report-images-preview", MAX_FILES, "err-report-images", null, "report-alert");
    bindFilePicker("claim-evidence-images", "claimEv", "claim-evidence-preview", MAX_FILES, null, null, "claim-alert");

    $("#login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      clearFormErrors(form);
      setAlert($("#login-alert"), "");
      const identifier = $("#login-identifier").value.trim();
      const password = $("#login-password").value;
      let invalid = false;
      if (!identifier) { setFieldError("login-identifier", "Enter your email or student number."); invalid = true; }
      if (!password) { setFieldError("login-password", "Enter your password."); invalid = true; }
      if (invalid) return;

      const btn = e.submitter || $("button[type=submit]", form);
      setButtonLoading(btn, true, "Signing in…");
      try {
        const data = await pubFetch("/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ identifier, password }),
        }, false);
        await ensureCsrfToken("public", true);
        resetAuthForm(form);
        await enterStudentPortal(data.user, "catalog");
        showToast(`Signed in as ${data.user.full_name}.`);
      } catch (err) {
        setAlert($("#login-alert"), err.message, "error");
      } finally {
        setButtonLoading(btn, false);
      }
    });

    $("#register-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      clearFormErrors(form);
      setAlert($("#register-alert"), "");

      const fullName = $("#reg-name").value.trim();
      const studentNum = $("#reg-number").value.trim();
      const pref = $("#reg-pref").value;
      const email = $("#reg-email").value.trim();
      const phone = $("#reg-phone").value.trim();
      const pass = $("#reg-pass").value;
      const confirm = $("#reg-confirm").value;
      let invalid = false;

      if (!fullName) { setFieldError("reg-name", "Full name is required."); invalid = true; }
      if (!studentNum) { setFieldError("reg-number", "Student number is required."); invalid = true; }
      if (pref === "email" && !email) { setFieldError("reg-email", "Email is required when Email alerts are selected."); invalid = true; }
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setFieldError("reg-email", "Enter a valid email address."); invalid = true; }
      if (pref === "sms" && !phone) { setFieldError("reg-phone", "Phone number is required when SMS alerts are selected."); invalid = true; }
      if (phone && !PH_PHONE_RE.test(phone)) { setFieldError("reg-phone", "Use 09XXXXXXXXX or +639XXXXXXXXX."); invalid = true; }
      if (pass.length < 8) { setFieldError("reg-pass", "Password must be at least 8 characters."); invalid = true; }
      if (confirm !== pass) { setFieldError("reg-confirm", "Passwords do not match."); invalid = true; }
      if (!state.files.regId.length) { setFieldError("reg-id", "Upload one clear photo of your student ID."); invalid = true; }
      if (invalid) return;

      const btn = e.submitter || $("button[type=submit]", form);
      setButtonLoading(btn, true, "Submitting…");
      try {
        const fd = new FormData();
        fd.append("full_name", fullName);
        fd.append("student_number", studentNum);
        fd.append("default_contact_pref", pref);
        if (email) fd.append("email", email);
        if (phone) fd.append("phone_number", phone);
        fd.append("password", pass);
        fd.append("confirm_password", confirm);
        fd.append("student_id", state.files.regId[0]);

        const data = await pubFetch("/auth/register", { method: "POST", body: fd }, false);
        setAlert($("#register-alert"), data.message || "Registration submitted. Once reviewed by the Black Thorne Academy Lost & Found desk, we will notify you so you can sign in.", "success");
        form.reset();
        state.files.regId = [];
        renderPreviewList("regId", "reg-id-preview", "reg-id-label");
      } catch (err) {
        setAlert($("#register-alert"), err.message, "error");
      } finally {
        setButtonLoading(btn, false);
      }
    });

    $("#forgot-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      clearFormErrors(form);
      setAlert($("#forgot-alert"), "");
      const identifier = $("#forgot-identifier").value.trim();
      if (!identifier) {
        setFieldError("forgot-identifier", "Enter your email or student number.");
        return;
      }
      const btn = e.submitter || $("button[type=submit]", form);
      setButtonLoading(btn, true, "Sending…");
      try {
        const data = await pubFetch("/auth/forgot-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ identifier }),
        }, false);
        setAlert($("#forgot-alert"), data.message || "If the account is eligible, a 6-digit code has been sent.", "info");
        $("#reset-password-form").classList.remove("hidden");
      } catch (err) {
        setAlert($("#forgot-alert"), err.message, "error");
      } finally {
        setButtonLoading(btn, false);
      }
    });

    $("#reset-password-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      clearFormErrors(form);
      setAlert($("#reset-alert"), "");
      const token = $("#reset-token").value.trim();
      const password = $("#reset-pass").value;
      const confirmPass = $("#reset-confirm").value;
      let invalid = false;
      if (!token) { setFieldError("reset-token", "Enter your 6-digit reset code."); invalid = true; }
      if (password.length < 8) { setFieldError("reset-pass", "New password must be at least 8 characters."); invalid = true; }
      if (confirmPass !== password) { setFieldError("reset-confirm", "Passwords do not match."); invalid = true; }
      if (invalid) {
        form.querySelector('[aria-invalid="true"]')?.focus();
        return;
      }

      const btn = e.submitter || $("button[type=submit]", form);
      setButtonLoading(btn, true, "Updating…");
      try {
        const data = await pubFetch("/auth/reset-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token,
            password,
            confirm_password: confirmPass,
          }),
        }, false);
        setAlert($("#reset-alert"), data.message || "Password updated. You can now sign in.", "success");
        resetAuthForm(form);
      } catch (err) {
        setAlert($("#reset-alert"), err.message, "error");
      } finally {
        setButtonLoading(btn, false);
      }
    });

    $("#student-logout-btn").addEventListener("click", async () => {
      try {
        await pubFetch("/auth/logout", { method: "POST" }, false);
      } finally {
        await ensureCsrfToken("public", true).catch(() => clearCsrfToken("public"));
        clearStudentClientState();
        if (window.location.hash) {
          history.replaceState(null, "", window.location.pathname + window.location.search);
        }
        if (onAuthChangeCallback) onAuthChangeCallback();
        window.scrollTo({ top: 0, behavior: "instant" });
        showToast("Signed out.");
      }
    });

    $$("[data-student-tab]").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.studentTab));
    });

    $("#open-report-tab-btn").addEventListener("click", () => switchTab("report"));
    $("#open-notifications-btn").addEventListener("click", () => switchTab("notifications"));
    $("#open-profile-btn").addEventListener("click", () => switchTab("profile"));
    $("#report-edit-contact-btn").addEventListener("click", () => switchTab("profile"));

    $("#clear-report-draft-btn")?.addEventListener("click", () => {
      try { sessionStorage.removeItem(DRAFT_KEY); } catch {}
      $("#lost-report-form").reset();
      state.files.report = [];
      renderPreviewList("report", "report-images-preview");
      setManilaDateLimits();
      $("#report-draft-banner")?.classList.add("hidden");
      showToast("Saved draft cleared.");
    });

    $("#toggle-filters-btn").addEventListener("click", () => {
      const drawer = $("#catalog-filter-drawer");
      const open = drawer.classList.toggle("open");
      $("#toggle-filters-btn").setAttribute("aria-expanded", open ? "true" : "false");
    });

    let searchTimer = null;
    $("#filter-title").addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => loadItems(true), 240);
    });

    $("#filter-location").addEventListener("change", () => loadItems(true));
    $("#filter-date").addEventListener("change", () => loadItems(true));

    $("#filter-reset-btn").addEventListener("click", () => {
      $("#filter-title").value = "";
      state.selectedCategory = "";
      $("#filter-location").value = "";
      $("#filter-date").value = "";
      renderCategoryChips();
      loadItems(false);
    });

    $("#mark-all-read-btn").addEventListener("click", async () => {
      try {
        await pubFetch("/notifications/read-all", { method: "PATCH" });
        await loadNotifications();
        showToast("All notifications marked as read.");
      } catch (err) {
        showToast(err.message, { isError: true });
      }
    });

    ["report-title", "report-category", "report-location", "report-description"].forEach((id) => {
      document.getElementById(id)?.addEventListener("input", saveDraft);
      document.getElementById(id)?.addEventListener("change", saveDraft);
    });

    $("#lost-report-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      clearFormErrors(form);
      setAlert($("#report-alert"), "");

      const title = $("#report-title").value.trim();
      const catId = $("#report-category").value;
      const locId = $("#report-location").value;
      const dateVal = $("#report-date").value;
      const timeVal = $("#report-time").value;
      const { date: today, time: nowTime } = manilaNowParts();
      let invalid = false;

      if (!title) { setFieldError("report-title", "Enter what you lost."); invalid = true; }
      if (!catId) { setFieldError("report-category", "Select a category."); invalid = true; }
      if (!locId) { setFieldError("report-location", "Select where you last saw it."); invalid = true; }
      if (dateVal && dateVal > today) { setFieldError("report-date", "Date lost cannot be in the future."); invalid = true; }
      if (dateVal === today && timeVal && timeVal.slice(0, 5) > nowTime) {
        setFieldError("report-time", "Time lost cannot be later than the current time.");
        invalid = true;
      }
      if (invalid) return;

      const btn = e.submitter || $("button[type=submit]", form);
      setButtonLoading(btn, true, "Submitting & checking matches…");

      try {
        const fd = new FormData();
        fd.append("title", title);
        fd.append("category_id", catId);
        fd.append("location_id", locId);
        if (dateVal) fd.append("date_lost", dateVal);
        if (timeVal) fd.append("time_lost", timeVal);
        const desc = $("#report-description").value.trim();
        if (desc) fd.append("description", desc);
        for (const file of state.files.report) fd.append("images[]", file);

        const data = await pubFetch("/lost-reports/add", { method: "POST", body: fd });
        try { sessionStorage.removeItem(DRAFT_KEY); } catch {}
        form.reset();
        state.files.report = [];
        renderPreviewList("report", "report-images-preview");
        setManilaDateLimits();

        const report = data.lost_report || {};
        const reportId = report.lost_report_id;
        const prefText = state.user?.default_contact_pref === "sms"
          ? `SMS (${state.user.phone_number || "on file"})`
          : `Email (${state.user?.email || "on file"})`;

        $("#confirm-report-code").textContent = data.report_code || report.report_code || "";
        $("#confirm-report-summary").textContent = `Your report for "${title}" is active. We'll alert you via ${prefText} whenever a new turn-in resembles your item.`;

        let matches = [];
        if (reportId) {
          try {
            const m = await pubFetch(`/lost-reports/${reportId}/matches`);
            matches = Array.isArray(m) ? m : [];
          } catch {
            matches = [];
          }
        }

        const listEl = $("#instant-matches-list");
        if (matches.length) {
          $("#instant-matches-heading").textContent = `${matches.length} ${matches.length === 1 ? "Possible Match Found" : "Possible Matches Found"}`;
          listEl.innerHTML = matches.map((m) => renderMatchCardHtml(m, reportId)).join("");
        } else {
          $("#instant-matches-heading").textContent = "Monitoring Campus Turn-Ins";
          listEl.innerHTML = `
            <div class="state-box">
              <h3>No immediate matches yet</h3>
              <p>Nothing turned in so far closely matches your description. We'll notify you as soon as a matching item arrives at the Lost &amp; Found desk.</p>
            </div>`;
        }

        $("#report-form-layout").classList.add("hidden");
        $("#report-confirmation-view").classList.remove("hidden");
        refreshUnreadCount();
      } catch (err) {
        setAlert($("#report-alert"), err.message, "error");
      } finally {
        setButtonLoading(btn, false);
      }
    });

    $("#copy-report-code-btn").addEventListener("click", async () => {
      const code = $("#confirm-report-code").textContent.trim();
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code);
        showToast(`Copied ${code}`);
      } catch {
        showToast(code);
      }
    });

    $("#submit-another-report-btn").addEventListener("click", () => {
      $("#report-confirmation-view").classList.add("hidden");
      $("#report-form-layout").classList.remove("hidden");
      $("#report-title").focus();
    });

    $("#claim-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const btn = $("#claim-submit-btn");
      const alertEl = $("#claim-alert");
      setAlert(alertEl, "");

      const evidence = [];
      $$("[data-question-id]", form).forEach((ta) => {
        const answer = ta.value.trim();
        if (answer) {
          evidence.push({ question_id: Number(ta.dataset.questionId), answer });
        }
      });

      if (!evidence.length && !state.files.claimEv.length) {
        setAlert(alertEl, "Answer at least one ownership question or attach at least one supporting proof photo.", "error");
        form.querySelector("[data-question-id]")?.focus();
        return;
      }

      const fd = new FormData();
      fd.append("item_id", $("#claim-item-id").value);
      if (evidence.length) fd.append("evidence", JSON.stringify(evidence));
      for (const file of state.files.claimEv) fd.append("evidence_images[]", file);

      setButtonLoading(btn, true, "Submitting…");
      try {
        const data = await pubFetch("/claims/add", { method: "POST", body: fd });
        form.reset();
        state.files.claimEv = [];
        renderPreviewList("claimEv", "claim-evidence-preview");
        $("#claim-modal").close();
        await Promise.all([refreshClaimsIndex(), refreshUnreadCount()]);
        showToast(`Claim ${data.claim_code || ""} submitted for review.`);
        if (state.activeTab === "catalog") renderItems(state.items);
        if (state.activeTab === "claims") loadClaims();
      } catch (err) {
        setAlert(alertEl, err.message, "error");
      } finally {
        setButtonLoading(btn, false);
      }
    });

    $("#profile-contact-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      clearFormErrors(form);
      setAlert($("#profile-contact-alert"), "");

      const fullName = $("#prof-name").value.trim();
      const studentNum = $("#prof-number").value.trim();
      const pref = $("#prof-pref").value;
      const email = $("#prof-email").value.trim();
      const phone = $("#prof-phone").value.trim();
      let invalid = false;

      if (!fullName) { setFieldError("prof-name", "Full name is required."); invalid = true; }
      if (!studentNum) { setFieldError("prof-number", "Student number is required."); invalid = true; }
      if (pref === "email" && !email) { setFieldError("prof-email", "Email is required for Email alerts."); invalid = true; }
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setFieldError("prof-email", "Enter a valid email address."); invalid = true; }
      if (pref === "sms" && !phone) { setFieldError("prof-phone", "Phone number is required for SMS alerts."); invalid = true; }
      if (phone && !PH_PHONE_RE.test(phone)) { setFieldError("prof-phone", "Use 09XXXXXXXXX or +639XXXXXXXXX."); invalid = true; }
      if (invalid) return;

      const btn = e.submitter || $("button[type=submit]", form);
      setButtonLoading(btn, true, "Saving…");
      try {
        const data = await pubFetch("/auth/profile", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            full_name: fullName,
            student_number: studentNum,
            email,
            phone_number: phone,
            default_contact_pref: pref,
          }),
        });
        state.user = data.user || state.user;
        syncHeaderUser();
        setAlert($("#profile-contact-alert"), data.message || "Contact details updated.", "success");
      } catch (err) {
        setAlert($("#profile-contact-alert"), err.message, "error");
      } finally {
        setButtonLoading(btn, false);
      }
    });

    $("#profile-password-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      clearFormErrors(form);
      setAlert($("#profile-password-alert"), "");

      const currentPassword = $("#prof-current-pass").value;
      const newPassword = $("#prof-new-pass").value;
      const confirmPassword = $("#prof-confirm-pass").value;
      let invalid = false;

      if (!currentPassword) { setFieldError("prof-current-pass", "Enter your current password."); invalid = true; }
      if (newPassword.length < 8) { setFieldError("prof-new-pass", "New password must be at least 8 characters."); invalid = true; }
      if (confirmPassword !== newPassword) { setFieldError("prof-confirm-pass", "Passwords do not match."); invalid = true; }
      if (invalid) return;

      const btn = e.submitter || $("button[type=submit]", form);
      setButtonLoading(btn, true, "Updating…");
      try {
        const data = await pubFetch("/auth/profile", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            current_password: currentPassword,
            password: newPassword,
            confirm_password: confirmPassword,
          }),
        });
        form.reset();
        setAlert($("#profile-password-alert"), data.message || "Password updated.", "success");
      } catch (err) {
        setAlert($("#profile-password-alert"), err.message, "error");
      } finally {
        setButtonLoading(btn, false);
      }
    });

    $("#detail-modal").addEventListener("close", () => {
      flushPendingMatchDeletes();
    });

    document.addEventListener("click", async (e) => {
      const removeFileBtn = e.target.closest("[data-remove-file]");
      if (removeFileBtn) {
        const key = removeFileBtn.dataset.removeFile;
        const idx = Number(removeFileBtn.dataset.fileIndex);
        if (Array.isArray(state.files[key])) {
          state.files[key].splice(idx, 1);
          const map = {
            regId: ["reg-id-preview", "reg-id-label"],
            report: ["report-images-preview"],
            claimEv: ["claim-evidence-preview"],
          };
          if (map[key]) renderPreviewList(key, ...map[key]);
        }
        return;
      }

      const previewOpenBtn = e.target.closest("[data-preview-file-key]");
      if (previewOpenBtn) {
        const key = previewOpenBtn.dataset.previewFileKey;
        const idx = Number(previewOpenBtn.dataset.previewFileIndex || 0);
        const files = state.files[key] || [];
        if (files.length) {
          const revokeUrls = [];
          const items = files.map((file) => {
            const blobUrl = URL.createObjectURL(file);
            revokeUrls.push(blobUrl);
            return {
              src: blobUrl,
              caption: file.name,
              alt: file.name,
            };
          });
          openImageLightbox(items, idx, { revokeUrls });
        }
        return;
      }

      const jumpBtn = e.target.closest("[data-jump-tab]");
      if (jumpBtn) {
        switchTab(jumpBtn.dataset.jumpTab);
        return;
      }

      const chipCatBtn = e.target.closest("[data-chip-cat]");
      if (chipCatBtn) {
        state.selectedCategory = chipCatBtn.dataset.chipCat;
        renderCategoryChips();
        loadItems(true);
        return;
      }

      const clearChipBtn = e.target.closest("[data-clear-filter]");
      if (clearChipBtn) {
        const k = clearChipBtn.dataset.clearFilter;
        if (k === "title") $("#filter-title").value = "";
        if (k === "category") { state.selectedCategory = ""; renderCategoryChips(); }
        if (k === "location") $("#filter-location").value = "";
        if (k === "date") $("#filter-date").value = "";
        loadItems(true);
        return;
      }

      if (e.target.id === "empty-reset-filters-btn") {
        $("#filter-reset-btn").click();
        return;
      }

      const pivotBtn = e.target.closest("[data-pivot-report]");
      if (pivotBtn) {
        const term = pivotBtn.dataset.pivotReport || "";
        const cat = state.selectedCategory;
        const loc = $("#filter-location").value;
        switchTab("report");
        if (term) $("#report-title").value = term;
        if (cat) $("#report-category").value = cat;
        if (loc) $("#report-location").value = loc;
        saveDraft();
        $("#report-title").focus();
        return;
      }

      const viewItemBtn = e.target.closest("[data-view-item]");
      if (viewItemBtn) {
        const item = state.items.find((i) => Number(i.item_id) === Number(viewItemBtn.dataset.viewItem));
        if (item) openItemModal(item);
        return;
      }

      const matchDetailBtn = e.target.closest("[data-match-detail]");
      if (matchDetailBtn) {
        const targetId = Number(matchDetailBtn.dataset.matchDetail);
        let item = state.items.find((i) => Number(i.item_id) === targetId);
        if (!item && targetId > 0) {
          try {
            item = await pubFetch(`/items/${targetId}`);
          } catch {
            item = null;
          }
        }
        if (item && item.item_id) {
          $("#detail-modal").close();
          openItemModal(item);
        } else {
          showToast("This item is no longer unclaimed or available.", { isError: true });
        }
        return;
      }

      const matchesBtn = e.target.closest("[data-view-matches]");
      if (matchesBtn) {
        openMatchesModal(matchesBtn.dataset.viewMatches);
        return;
      }

      const cancelReportBtn = e.target.closest("[data-cancel-report]");
      if (cancelReportBtn) {
        const id = cancelReportBtn.dataset.cancelReport;
        const code = cancelReportBtn.dataset.reportCode || `#${id}`;
        const ok = await confirmAction({
          title: `Cancel Lost Report ${code}?`,
          message: "You will stop receiving match alerts for this report. This action cannot be undone.",
          confirmText: "Yes, Cancel Report",
          cancelText: "Keep Active",
          danger: true,
        });
        if (!ok) return;

        setButtonLoading(cancelReportBtn, true, "Cancelling…");
        try {
          await pubFetch(`/lost-reports/${id}/cancel`, { method: "PATCH" });
          showToast(`Lost report ${code} cancelled.`);
          await Promise.all([loadReports(), refreshUnreadCount()]);
        } catch (err) {
          showToast(err.message, { isError: true });
          setButtonLoading(cancelReportBtn, false);
        }
        return;
      }

      const dismissMatchBtn = e.target.closest("[data-dismiss-match]");
      if (dismissMatchBtn) {
        const matchId = dismissMatchBtn.dataset.dismissMatch;
        const reportId = dismissMatchBtn.dataset.dismissReport || state.activeReportIdForMatches;
        if (reportId) scheduleMatchDismissal(reportId, matchId);
        return;
      }

      const matchClaimBtn = e.target.closest("[data-match-claim]");
      if (matchClaimBtn) {
        $("#detail-modal").close();
        openClaimModal({
          item_id: Number(matchClaimBtn.dataset.matchClaim),
          title: matchClaimBtn.dataset.matchTitle || `Item #${matchClaimBtn.dataset.matchClaim}`,
          location_found: matchClaimBtn.dataset.matchLoc || "",
          category_name: matchClaimBtn.dataset.matchCat || "",
          date_found: matchClaimBtn.dataset.matchDate || "",
          time_found: matchClaimBtn.dataset.matchTime || "",
        });
        return;
      }

      const viewClaimBtn = e.target.closest("[data-view-claim]");
      if (viewClaimBtn) {
        openClaimDetailModal(viewClaimBtn.dataset.viewClaim);
        return;
      }

      const openNotifBtn = e.target.closest("[data-open-notif-id]");
      if (openNotifBtn) {
        openNotificationTarget(
          openNotifBtn.dataset.openNotifId,
          openNotifBtn.dataset.openNotifType,
          openNotifBtn.dataset.openNotifCode
        );
        return;
      }

      const readNotifBtn = e.target.closest("[data-read-notif]");
      if (readNotifBtn) {
        const id = readNotifBtn.dataset.readNotif;
        try {
          await pubFetch(`/notifications/read/${id}`, { method: "PATCH" });
          await loadNotifications();
        } catch (err) {
          showToast(err.message, { isError: true });
        }
      }
    });
  }

  function hasUnsavedClaim() {
    const form = $("#claim-form");
    if (!form) return false;
    const hasText = $$("[data-question-id]", form).some((ta) => ta.value.trim().length > 0);
    return hasText || state.files.claimEv.length > 0;
  }

  BTA.student = {
    getUser: () => state.user,
    getActiveTab: () => state.activeTab,
    setOnAuthChange: (fn) => { onAuthChangeCallback = fn; },
    resetAuthView: () => switchAuthPanel("login"),
    hasUnsavedClaim,
    checkSession,
    enterStudentPortal,
    switchTab,
    switchAuthPanel,
    init: bindEvents,
  };
})();
