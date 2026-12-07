(() => {
  const BTA = window.BTASpot;
  const {
    MAX_FILES,
    MAX_BYTES,
    ALLOWED_MIMES,
    isAllowedImageFile,
    bindDropzone,
    $,
    $$,
    esc,
    iconSvg,
    statusBadgeHtml,
    formatRole,
    manilaNowParts,
    formatHumanDate,
    formatHumanTimestamp,
    groupLocationsHtml,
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

  const state = {
    admin: null,
    available: true,
    categories: [],
    locations: [],
    allItems: [],
    allClaims: [],
    allReports: [],
    activeTab: "dashboard",
    editorItemImages: [],
    newItemFiles: [],
    itemEditorSnapshot: null,
  };

  let onAuthChangeCallback = null;

  function clearStaffClientState() {
    state.admin = null;
    state.allItems = [];
    state.allClaims = [];
    state.allReports = [];
    state.activeTab = "dashboard";
    state.editorItemImages = [];
    state.newItemFiles = [];
    resetAuthForm("staff-login-form");
    resetAuthForm("add-admin-form");
  }

  function adminFetch(path, options = {}, authSensitive = true) {
    return apiFetch("admin", path, options, {
      onSessionExpired: authSensitive && state.admin
        ? (msg) => {
          clearStaffClientState();
          closeMobileDrawer();
          if (onAuthChangeCallback) onAuthChangeCallback();
          showToast(msg, { isError: true });
        }
        : null,
    });
  }

  function closeMobileDrawer(restoreFocus = false) {
    const rail = $("#staff-rail");
    const backdrop = $("#staff-backdrop");
    const menuBtn = $("#staff-mobile-menu-btn");
    const wasOpen = Boolean(rail?.classList.contains("open"));
    rail?.classList.remove("open");
    backdrop?.classList.remove("open");
    menuBtn?.setAttribute("aria-expanded", "false");
    if (restoreFocus && wasOpen) {
      menuBtn?.focus();
    }
  }

  function allowedTabsForRole(role) {
    return $$("[data-staff-tab]")
      .filter((btn) => (btn.dataset.roles || "").split(",").includes(role))
      .map((btn) => btn.dataset.staffTab);
  }

  function syncRoleNavigation() {
    if (!state.admin) return;
    const role = state.admin.role || "admin";
    $("#header-staff-name").textContent = state.admin.name || "Staff";
    $("#header-staff-role").textContent = formatRole(role);

    $$("[data-staff-tab]").forEach((btn) => {
      const roles = (btn.dataset.roles || "").split(",");
      btn.classList.toggle("hidden", !roles.includes(role));
    });

    $("#staff-rail-add-wrap").classList.toggle("hidden", role === "ac_reviewer");
    $("#staff-admin-group-lbl").classList.toggle("hidden", role !== "super_admin");
  }

  function switchTab(tab, historyMode = "push") {
    const role = state.admin?.role || "admin";
    const allowed = allowedTabsForRole(role);
    const target = allowed.includes(tab) ? tab : (allowed[0] || "users");
    state.activeTab = target;

    $$("[data-staff-tab]").forEach((btn) => {
      const active = btn.dataset.staffTab === target;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });

    $$(".staff-tab-panel").forEach((panel) => {
      panel.classList.toggle("hidden", panel.id !== `staff-tab-${target}`);
    });

    closeMobileDrawer();

    const mode = historyMode === true ? "push" : (historyMode === false ? "none" : historyMode);
    const targetHash = `#staff-${target}`;
    if (mode !== "none" && window.location.hash !== targetHash) {
      if (mode === "replace") {
        history.replaceState({ portalMode: "staff", tab: target }, "", targetHash);
      } else {
        history.pushState({ portalMode: "staff", tab: target }, "", targetHash);
      }
    }

    if (target === "dashboard") loadDashboard();
    if (target === "items") loadItems();
    if (target === "claims") loadClaims();
    if (target === "reports") loadReports();
    if (target === "users") loadUsersAndRegistrations();
    if (target === "admins") loadAdmins();
    if (target === "settings") loadSettings();
  }

  async function loadDashboard() {
    const kpiEl = $("#dashboard-kpis");
    const queuesEl = $("#dashboard-queues");
    kpiEl.innerHTML = Array.from({ length: 4 }).map(() => `<div class="ledger-cell"><div class="skeleton-line w-40"></div><div class="skeleton-line h-lg w-75"></div></div>`).join("");
    queuesEl.innerHTML = "";

    try {
      const [d, claims, regs, items, reports] = await Promise.all([
        adminFetch("/dashboard"),
        adminFetch("/claims").catch(() => []),
        adminFetch("/registration-requests").catch(() => []),
        adminFetch("/items").catch(() => []),
        adminFetch("/lost-reports").catch(() => []),
      ]);

      state.allItems = Array.isArray(items) ? items : [];
      state.allReports = Array.isArray(reports) ? reports : [];

      const counters = [
        { label: "Pending Claims", value: d.pending_claims, sub: `${d.total_claims} total claims`, tab: "claims", filter: "pending" },
        { label: "Pending Registrations", value: d.pending_registrations, sub: `${d.total_users} total students`, tab: "users", filter: "" },
        { label: "Unclaimed Found Items", value: d.unclaimed_items, sub: "Held at desk", tab: "items", filter: "unclaimed" },
        { label: "Active Lost Reports", value: d.active_lost_reports, sub: `${d.total_lost_reports} total reports`, tab: "reports", filter: "active" },
      ];

      kpiEl.innerHTML = counters.map((c) => `
        <button class="ledger-cell" type="button" data-kpi-tab="${esc(c.tab)}" data-kpi-filter="${esc(c.filter)}">
          <span class="ledger-label">
            <span>${esc(c.label)}</span>
            ${iconSvg("arrow", "icon-xs")}
          </span>
          <span class="ledger-value tabular">${esc(c.value ?? 0)}</span>
          <span class="ledger-sub tabular">${esc(c.sub)}</span>
        </button>
      `).join("");

      const pendingClaims = (Array.isArray(claims) ? claims : []).filter((c) => c.status === "pending");
      const pendingRegs = Array.isArray(regs) ? regs : [];
      const unclaimedItems = state.allItems.filter((i) => i.status === "unclaimed").slice(0, 5);
      const activeReports = state.allReports.filter((r) => r.status === "active").slice(0, 5);

      const regBadge = $("#pending-reg-badge");
      regBadge.textContent = String(pendingRegs.length);
      regBadge.classList.toggle("hidden", pendingRegs.length === 0);

      const claimsBadge = $("#pending-claims-badge");
      claimsBadge.textContent = String(pendingClaims.length);
      claimsBadge.classList.toggle("hidden", pendingClaims.length === 0);

      queuesEl.innerHTML = `
        <div class="queue-panel">
          <div class="queue-head">
            <h2>Claims Awaiting Review</h2>
            <button class="btn-link" type="button" data-kpi-tab="claims" data-kpi-filter="pending">View all</button>
          </div>
          ${pendingClaims.length
            ? `<div class="queue-list">${pendingClaims.slice(0, 5).map((c) => `
                <div class="queue-row">
                  <div class="queue-row-main">
                    <div class="queue-row-title"><span class="code-text">${esc(c.claim_code)}</span> · <strong>${esc(c.item_title || `Item #${c.item_id}`)}</strong></div>
                    <div class="field-hint">${esc(c.full_name)} (${esc(c.student_number || "")})</div>
                  </div>
                  <button class="btn btn-primary btn-sm" type="button" data-inspect-claim="${esc(c.claim_id)}">Review</button>
                </div>`).join("")}</div>`
            : `<div class="queue-empty-bar"><span>All ownership claims have been reviewed.</span></div>`}
        </div>

        <div class="queue-panel">
          <div class="queue-head">
            <h2>Pending Student Registrations</h2>
            <button class="btn-link" type="button" data-kpi-tab="users" data-kpi-filter="">View all</button>
          </div>
          ${pendingRegs.length
            ? `<div class="queue-list">${pendingRegs.slice(0, 5).map((u) => `
                <div class="queue-row">
                  <div class="queue-row-main">
                    <div class="queue-row-title"><strong>${esc(u.full_name)}</strong></div>
                    <div class="field-hint tabular">${esc(u.student_number)} · ${esc(u.email || u.phone_number || "")}</div>
                  </div>
                  <button class="btn btn-secondary btn-sm" type="button" data-inspect-user="${esc(u.user_id)}">Inspect ID</button>
                </div>`).join("")}</div>`
            : `<div class="queue-empty-bar"><span>All student ID requests are up to date.</span></div>`}
        </div>

        <div class="queue-panel">
          <div class="queue-head">
            <h2>Unclaimed Items at Desk</h2>
            <button class="btn-link" type="button" data-kpi-tab="items" data-kpi-filter="unclaimed">Manage inventory</button>
          </div>
          ${unclaimedItems.length
            ? `<div class="queue-list">${unclaimedItems.map((i) => `
                <div class="queue-row">
                  <div class="queue-row-main">
                    <div class="queue-row-title"><strong>${esc(i.title)}</strong></div>
                    <div class="field-hint tabular">${esc(i.category_name || "Item")} · ${esc(i.location_found || "Campus")} · ${esc(formatHumanDate(i.date_found, i.time_found))}</div>
                  </div>
                  <button class="btn btn-secondary btn-sm" type="button" data-edit-item="${esc(i.item_id)}">Edit</button>
                </div>`).join("")}</div>`
            : `<div class="queue-empty-bar"><span>No unclaimed items currently held at the desk.</span></div>`}
        </div>

        <div class="queue-panel">
          <div class="queue-head">
            <h2>Active Student Lost Reports</h2>
            <button class="btn-link" type="button" data-kpi-tab="reports" data-kpi-filter="active">All reports</button>
          </div>
          ${activeReports.length
            ? `<div class="queue-list">${activeReports.map((r) => `
                <div class="queue-row">
                  <div class="queue-row-main">
                    <div class="queue-row-title"><span class="code-text">${esc(r.report_code)}</span> · <strong>${esc(r.title)}</strong></div>
                    <div class="field-hint tabular">${esc(r.full_name || "Student")} · ${esc(r.location_lost || "Campus")} · ${esc(formatHumanDate(r.date_lost, r.time_lost))}</div>
                  </div>
                  <button class="btn btn-secondary btn-sm" type="button" data-admin-matches="${esc(r.report_code)}">Matches</button>
                </div>`).join("")}</div>`
            : `<div class="queue-empty-bar"><span>No active student lost reports at this time.</span></div>`}
        </div>
      `;
    } catch (err) {
      kpiEl.innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
    }
  }

  async function loadLookups() {
    const [categories, locations] = await Promise.all([
      adminFetch("/categories"),
      adminFetch("/locations"),
    ]);
    state.categories = Array.isArray(categories) ? categories : [];
    state.locations = Array.isArray(locations) ? locations : [];

    const catOpts = state.categories.map((c) => `<option value="${esc(c.category_id)}">${esc(c.name)}</option>`).join("");
    $("#item-category").innerHTML = catOpts;
    $("#admin-item-filter-cat").innerHTML = `<option value="">All categories</option>${catOpts}`;
    $("#item-location").innerHTML = groupLocationsHtml(state.locations);
  }

  function renderFilteredItems() {
    const container = $("#admin-items-container");
    const countEl = $("#admin-items-count");
    const q = $("#admin-item-search").value.trim().toLowerCase();
    const catId = $("#admin-item-filter-cat").value;
    const status = $("#admin-item-filter-status").value;

    const rows = state.allItems.filter((i) =>
      (!q || `${i.title} ${i.description || ""} ${i.location_found || ""}`.toLowerCase().includes(q))
      && (!catId || String(i.category_id) === String(catId))
      && (!status || i.status === status));

    countEl.textContent = `Showing ${rows.length} of ${state.allItems.length} logged items`;

    if (!rows.length) {
      container.innerHTML = `<div class="state-box"><h2>No matching found items</h2><p>Adjust your search filters or log a new item turned in at the desk.</p></div>`;
      return;
    }

    container.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Photo</th>
              <th>Item</th>
              <th>Category &amp; Location</th>
              <th>Date Found</th>
              <th>Status</th>
              <th class="col-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map((i) => {
              const thumb = Array.isArray(i.images) && i.images[0]?.url
                ? `<button class="thumb-mini-btn" type="button" data-lightbox-src="${esc(i.images[0].url)}" data-lightbox-caption="${esc(i.title)}" data-lightbox-alt="${esc(i.title)}" aria-label="View full-resolution photo of ${esc(i.title)}"><img class="thumb-mini" src="${esc(i.images[0].url)}" alt="${esc(i.title)}"></button>`
                : `<div class="thumb-mini-placeholder" aria-hidden="true">${iconSvg("tag", "icon-sm")}</div>`;
              return `
                <tr>
                  <td data-label="Photo">${thumb}</td>
                  <td data-label="Item">
                    <span class="cell-primary">${esc(i.title)}</span>
                    <span class="cell-secondary">${esc(i.description || "No description")}</span>
                  </td>
                  <td data-label="Location">
                    <span class="cell-primary">${esc(i.category_name || "—")}</span>
                    <span class="cell-secondary">${esc(i.location_found || "—")}</span>
                  </td>
                  <td data-label="Date Found" class="tabular">${esc(formatHumanDate(i.date_found, i.time_found))}</td>
                  <td data-label="Status">${statusBadgeHtml(i.status)}</td>
                  <td data-label="Actions" class="col-right">
                    <div class="row-actions row-actions-end">
                      <button class="btn btn-secondary btn-sm" type="button" data-edit-item="${esc(i.item_id)}">Edit</button>
                      ${i.status !== "unclaimed" ? `<button class="btn btn-secondary btn-sm" type="button" data-item-status="unclaimed" data-item-id="${esc(i.item_id)}">Unclaimed</button>` : ""}
                      ${i.status !== "claimed" ? `<button class="btn btn-success btn-sm" type="button" data-item-status="claimed" data-item-id="${esc(i.item_id)}">Claimed</button>` : ""}
                      ${i.status !== "archived" ? `<button class="btn btn-ghost btn-sm" type="button" data-item-status="archived" data-item-id="${esc(i.item_id)}" data-item-title="${esc(i.title)}">Archive</button>` : ""}
                    </div>
                  </td>
                </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>`;
  }

  async function loadItems() {
    const container = $("#admin-items-container");
    container.innerHTML = `<div class="skeleton-card"><div class="skeleton-line w-75"></div><div class="skeleton-line w-100"></div></div>`;
    try {
      const rows = await adminFetch("/items");
      state.allItems = Array.isArray(rows) ? rows : [];
      renderFilteredItems();
    } catch (err) {
      container.innerHTML = `<div class="state-box"><h2>Unable to load items</h2><p>${esc(err.message)}</p></div>`;
    }
  }

  function renderFilteredClaims() {
    const container = $("#admin-claims-container");
    const countEl = $("#admin-claims-count");
    const q = $("#admin-claim-search").value.trim().toLowerCase();
    const status = $("#admin-claim-filter-status").value;

    const rows = state.allClaims.filter((c) =>
      (!q || `${c.claim_code} ${c.full_name} ${c.student_number || ""} ${c.item_title || ""}`.toLowerCase().includes(q))
      && (!status || c.status === status));

    countEl.textContent = `Showing ${rows.length} of ${state.allClaims.length} ownership claims`;

    if (!rows.length) {
      container.innerHTML = `<div class="state-box"><h2>No matching claims</h2><p>Adjust your search filters to view other claim records.</p></div>`;
      return;
    }

    container.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Claim Code</th>
              <th>Claimant</th>
              <th>Found Item</th>
              <th>Submitted</th>
              <th>Status</th>
              <th class="col-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map((c) => `
              <tr>
                <td data-label="Claim Code"><span class="code-text">${esc(c.claim_code)}</span></td>
                <td data-label="Claimant">
                  <span class="cell-primary">${esc(c.full_name)}</span>
                  <span class="cell-secondary tabular">${esc(c.student_number || "")}</span>
                </td>
                <td data-label="Found Item">
                  <span class="cell-primary">${esc(c.item_title || `Item #${c.item_id}`)}</span>
                  <span class="cell-secondary">${esc(c.item_location || "")}</span>
                </td>
                <td data-label="Submitted" class="tabular">${esc(formatHumanTimestamp(c.created_at))}</td>
                <td data-label="Status">${statusBadgeHtml(c.status)}</td>
                <td data-label="Actions" class="col-right">
                  <div class="row-actions row-actions-end">
                    <button class="btn ${c.status === "pending" ? "btn-primary" : "btn-secondary"} btn-sm" type="button" data-inspect-claim="${esc(c.claim_id)}">
                      ${c.status === "pending" ? "Review Evidence" : "View Decision"}
                    </button>
                  </div>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>`;
  }

  async function loadClaims() {
    const container = $("#admin-claims-container");
    container.innerHTML = `<div class="skeleton-card"><div class="skeleton-line w-75"></div><div class="skeleton-line w-100"></div></div>`;
    try {
      const rows = await adminFetch("/claims");
      state.allClaims = Array.isArray(rows) ? rows : [];
      const pendingCount = state.allClaims.filter((c) => c.status === "pending").length;
      const badge = $("#pending-claims-badge");
      badge.textContent = String(pendingCount);
      badge.classList.toggle("hidden", pendingCount === 0);
      renderFilteredClaims();
    } catch (err) {
      container.innerHTML = `<div class="state-box"><h2>Unable to load claims</h2><p>${esc(err.message)}</p></div>`;
    }
  }

  async function inspectClaim(claimId) {
    const modal = $("#admin-detail-modal");
    modal.classList.add("modal-lg");
    $("#admin-detail-title").textContent = "Review Claim Evidence";
    $("#admin-detail-sub").textContent = "";
    $("#admin-detail-body").innerHTML = `<div class="skeleton-card"><div class="skeleton-line w-75"></div><div class="skeleton-line w-100"></div></div>`;
    $("#admin-detail-foot").innerHTML = `<button class="btn btn-secondary" type="button" data-close-modal>Close</button>`;
    modal.showModal();

    try {
      const claim = await adminFetch(`/claims/${claimId}`);
      let foundItem = null;
      if (claim.item_id) {
        try {
          foundItem = await adminFetch(`/items/${claim.item_id}`);
        } catch {
          foundItem = null;
        }
      }

      $("#admin-detail-title").textContent = `Claim ${claim.claim_code}`;
      $("#admin-detail-sub").textContent = `${claim.full_name} (${claim.student_number}) · ${claim.item_title}`;

      const itemPhotosHtml = foundItem && Array.isArray(foundItem.images) && foundItem.images.length
        ? `<h4 class="modal-section-heading">Staff Photos</h4>${renderGalleryHtml(foundItem.images, {
            captionPrefix: `${foundItem.title || "Found Item"} — Staff Photo`,
            altFallback: foundItem.title || "Staff item photo",
            showHint: true,
          })}`
        : `<p class="field-hint">No staff photos uploaded for this item.</p>`;

      const leftColHtml = foundItem
        ? `<div class="split-col">
             <h3>Found Item On File</h3>
             <dl class="detail-list">
               <div><dt>Title</dt><dd>${esc(foundItem.title)}</dd></div>
               <div><dt>Status</dt><dd>${statusBadgeHtml(foundItem.status)}</dd></div>
               <div><dt>Category</dt><dd>${esc(foundItem.category_name || "—")}</dd></div>
               <div><dt>Location Found</dt><dd>${esc(foundItem.location_found || "—")}</dd></div>
               <div><dt>Date Found</dt><dd class="tabular">${esc(formatHumanDate(foundItem.date_found, foundItem.time_found))}</dd></div>
               <div><dt>Surrendered By</dt><dd>${esc(foundItem.submitted_by || "—")}</dd></div>
             </dl>
             <p class="modal-desc-copy">${esc(foundItem.description || "No description recorded.")}</p>
             ${itemPhotosHtml}
           </div>`
        : `<div class="split-col"><h3>Found Item On File</h3><p class="field-hint">Item details unavailable.</p></div>`;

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
        : `<p class="field-hint">No written or photo evidence submitted.</p>`;

      const claimPhotosHtml = Array.isArray(claim.images) && claim.images.length
        ? `<h4 class="modal-section-heading">Additional Claim Photos</h4>${renderGalleryHtml(claim.images, {
            captionPrefix: `Claim ${claim.claim_code} — Supporting Photo`,
            altFallback: "Additional claim photo",
            showHint: true,
          })}`
        : "";

      const rejectionBannerHtml = claim.status === "rejected" && claim.rejection_reason
        ? `<div class="pickup-callout rejected-callout"><strong>Recorded Rejection Reason</strong><div>${esc(claim.rejection_reason)}</div></div>`
        : "";

      const rightColHtml = `
        <div class="split-col">
          <h3>Claimant &amp; Ownership Proof</h3>
          ${rejectionBannerHtml}
          <dl class="detail-list">
            <div><dt>Claim Status</dt><dd>${statusBadgeHtml(claim.status)}</dd></div>
            <div><dt>Submitted</dt><dd class="tabular">${esc(formatHumanTimestamp(claim.created_at))}</dd></div>
            <div><dt>Contact</dt><dd>${esc(claim.email || claim.phone_number || "—")}</dd></div>
            <div><dt>Preferred Channel</dt><dd>${esc(claim.contact_preference || "—")}</dd></div>
          </dl>
          ${evidenceHtml}
          ${claimPhotosHtml}
        </div>`;

      $("#admin-detail-body").innerHTML = `<div class="split-review">${leftColHtml}${rightColHtml}</div>`;
      $("#admin-detail-foot").innerHTML = `
        <button class="btn btn-secondary" type="button" data-close-modal>Close</button>
        ${claim.status !== "pending" ? `<button class="btn btn-secondary" type="button" data-claim-decision="pending" data-claim-id="${esc(claim.claim_id)}" data-claim-code="${esc(claim.claim_code)}">Reset to Pending</button>` : ""}
        ${claim.status !== "rejected" ? `<button class="btn btn-danger" type="button" data-claim-decision="rejected" data-claim-id="${esc(claim.claim_id)}" data-claim-code="${esc(claim.claim_code)}">Reject Claim</button>` : ""}
        ${claim.status !== "approved" ? `<button class="btn btn-success" type="button" data-claim-decision="approved" data-claim-id="${esc(claim.claim_id)}" data-claim-code="${esc(claim.claim_code)}">Approve Claim</button>` : ""}
      `;
    } catch (err) {
      $("#admin-detail-body").innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
    }
  }

  function renderFilteredReports() {
    const container = $("#admin-reports-container");
    const countEl = $("#admin-reports-count");
    const q = $("#admin-report-search").value.trim().toLowerCase();
    const status = $("#admin-report-filter-status").value;

    const rows = state.allReports.filter((r) =>
      (!q || `${r.report_code} ${r.full_name} ${r.title} ${r.description || ""}`.toLowerCase().includes(q))
      && (!status || r.status === status));

    countEl.textContent = `Showing ${rows.length} of ${state.allReports.length} student lost reports`;

    if (!rows.length) {
      container.innerHTML = `<div class="state-box"><h2>No matching lost reports</h2><p>Adjust your search filters to view other reports.</p></div>`;
      return;
    }

    container.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Code</th>
              <th>Student</th>
              <th>Report</th>
              <th>Category &amp; Location</th>
              <th>Status</th>
              <th class="col-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map((r) => `
              <tr>
                <td data-label="Code"><span class="code-text">${esc(r.report_code)}</span></td>
                <td data-label="Student">
                  <span class="cell-primary">${esc(r.full_name)}</span>
                  <span class="cell-secondary">${esc(r.email || r.phone_number || "")}</span>
                </td>
                <td data-label="Report">
                  <span class="cell-primary">${esc(r.title)}</span>
                  <span class="cell-secondary">${esc(r.description || "No description")}</span>
                </td>
                <td data-label="Location">
                  <span class="cell-primary">${esc(r.category_name || "—")}</span>
                  <span class="cell-secondary">${esc(r.location_lost || "—")}</span>
                </td>
                <td data-label="Status">${statusBadgeHtml(r.status)}</td>
                <td data-label="Actions" class="col-right">
                  <div class="row-actions row-actions-end">
                    ${r.status === "active" ? `<button class="btn btn-secondary btn-sm" type="button" data-admin-matches="${esc(r.report_code)}">Matches</button>` : ""}
                    ${r.status !== "resolved" ? `<button class="btn btn-success btn-sm" type="button" data-report-status="resolved" data-report-id="${esc(r.lost_report_id)}" data-report-code="${esc(r.report_code)}">Resolve</button>` : ""}
                    ${r.status !== "cancelled" ? `<button class="btn btn-danger btn-sm" type="button" data-report-status="cancelled" data-report-id="${esc(r.lost_report_id)}" data-report-code="${esc(r.report_code)}">Cancel</button>` : ""}
                  </div>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>`;
  }

  async function loadReports() {
    const container = $("#admin-reports-container");
    container.innerHTML = `<div class="skeleton-card"><div class="skeleton-line w-75"></div><div class="skeleton-line w-100"></div></div>`;
    try {
      const rows = await adminFetch("/lost-reports");
      state.allReports = Array.isArray(rows) ? rows : [];
      renderFilteredReports();
    } catch (err) {
      container.innerHTML = `<div class="state-box"><h2>Unable to load lost reports</h2><p>${esc(err.message)}</p></div>`;
    }
  }

  async function inspectReportMatches(reportCode) {
    const modal = $("#admin-detail-modal");
    modal.classList.remove("modal-lg");
    $("#admin-detail-title").textContent = `Matches for ${reportCode}`;
    $("#admin-detail-sub").textContent = "Unclaimed items resembling this student lost report";
    $("#admin-detail-body").innerHTML = `<div class="skeleton-card"><div class="skeleton-line w-75"></div></div>`;
    $("#admin-detail-foot").innerHTML = `<button class="btn btn-secondary" type="button" data-close-modal>Close</button>`;
    modal.showModal();

    try {
      const rows = await adminFetch(`/lost-reports/matches/${encodeURIComponent(reportCode)}`);
      if (!Array.isArray(rows) || !rows.length) {
        $("#admin-detail-body").innerHTML = `<div class="state-box"><h3>No qualifying matches</h3><p>No unclaimed items scored above threshold for this report.</p></div>`;
        return;
      }
      $("#admin-detail-body").innerHTML = rows.map((m) => `
        <div class="panel">
          <div class="item-meta-row">
            <strong>${esc(m.title)}</strong>
            ${statusBadgeHtml("approved", `Match: ${Math.round(Number(m.semantic_score || 0))}%`)}
          </div>
          <p class="field-hint">${esc(m.description || "No description")}</p>
          <p class="field-hint tabular">${esc(m.category_name || "—")} · ${esc(m.location_found || "—")}</p>
        </div>
      `).join("");
    } catch (err) {
      $("#admin-detail-body").innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
    }
  }

  async function loadUsersAndRegistrations() {
    const pendingEl = $("#pending-regs-container");
    const usersEl = $("#all-users-container");
    pendingEl.innerHTML = `<div class="skeleton-card"><div class="skeleton-line w-75"></div></div>`;
    usersEl.innerHTML = `<div class="skeleton-card"><div class="skeleton-line w-75"></div></div>`;

    try {
      const [pending, allUsers] = await Promise.all([
        adminFetch("/registration-requests"),
        adminFetch("/users"),
      ]);

      const badge = $("#pending-reg-badge");
      const count = Array.isArray(pending) ? pending.length : 0;
      badge.textContent = String(count);
      badge.classList.toggle("hidden", count === 0);

      if (!count) {
        pendingEl.innerHTML = `<div class="state-box"><h3>No pending registrations</h3><p>All student ID verification requests have been reviewed.</p></div>`;
      } else {
        pendingEl.innerHTML = `
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Student</th>
                  <th>Student Number</th>
                  <th>Contact</th>
                  <th>Submitted</th>
                  <th class="col-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                ${pending.map((u) => `
                  <tr>
                    <td data-label="Student"><span class="cell-primary">${esc(u.full_name)}</span></td>
                    <td data-label="Student Number"><span class="code-text">${esc(u.student_number)}</span></td>
                    <td data-label="Contact">
                      <span class="cell-primary">${esc(u.email || u.phone_number || "—")}</span>
                      <span class="cell-secondary">Pref: ${esc(u.default_contact_pref)}</span>
                    </td>
                    <td data-label="Submitted" class="tabular">${esc(formatHumanTimestamp(u.created_at))}</td>
                    <td data-label="Actions" class="col-right">
                      <div class="row-actions row-actions-end">
                        <button class="btn btn-secondary btn-sm" type="button" data-inspect-user="${esc(u.user_id)}">Inspect ID</button>
                        <button class="btn btn-success btn-sm" type="button" data-review-user="approve" data-user-id="${esc(u.user_id)}" data-user-name="${esc(u.full_name)}">Approve</button>
                        <button class="btn btn-danger btn-sm" type="button" data-review-user="reject" data-user-id="${esc(u.user_id)}" data-user-name="${esc(u.full_name)}">Reject</button>
                      </div>
                    </td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>`;
      }

      if (!Array.isArray(allUsers) || !allUsers.length) {
        usersEl.innerHTML = `<div class="state-box"><h3>No student accounts</h3></div>`;
      } else {
        usersEl.innerHTML = `
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Full Name</th>
                  <th>Student Number</th>
                  <th>Contact</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                ${allUsers.map((u) => `
                  <tr>
                    <td data-label="ID" class="tabular">#${esc(u.user_id)}</td>
                    <td data-label="Full Name"><span class="cell-primary">${esc(u.full_name)}</span></td>
                    <td data-label="Student Number"><span class="code-text">${esc(u.student_number)}</span></td>
                    <td data-label="Contact">
                      <span class="cell-primary">${esc(u.email || u.phone_number || "—")}</span>
                      <span class="cell-secondary">${esc(u.default_contact_pref)}</span>
                    </td>
                    <td data-label="Status">${statusBadgeHtml(u.registration_status)}</td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>`;
      }
    } catch (err) {
      pendingEl.innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
      usersEl.innerHTML = "";
    }
  }

  async function inspectStudentRegistration(userId) {
    const modal = $("#admin-detail-modal");
    modal.classList.remove("modal-lg");
    $("#admin-detail-title").textContent = "Inspect Student Registration";
    $("#admin-detail-sub").textContent = "";
    $("#admin-detail-body").innerHTML = `<div class="skeleton-card"><div class="skeleton-line w-75"></div></div>`;
    $("#admin-detail-foot").innerHTML = `<button class="btn btn-secondary" type="button" data-close-modal>Close</button>`;
    modal.showModal();

    try {
      const u = await adminFetch(`/users/${userId}`);
      $("#admin-detail-title").textContent = u.full_name || "Student Registration";
      $("#admin-detail-sub").textContent = u.student_number || "";
      const idImgHtml = u.student_id_image?.url
        ? renderGalleryHtml([u.student_id_image], {
            captionPrefix: `${u.full_name || "Student"} — Student ID`,
            altFallback: "Uploaded Student ID",
            imgClass: "id-preview-img",
            showHint: true,
          })
        : `<p class="field-hint">No Student ID image stored (automatically purged after review or claim handling).</p>`;

      $("#admin-detail-body").innerHTML = `
        <dl class="detail-list">
          <div><dt>Status</dt><dd>${statusBadgeHtml(u.registration_status)}</dd></div>
          <div><dt>Preferred Channel</dt><dd>${esc(u.default_contact_pref)}</dd></div>
          <div><dt>Email</dt><dd>${esc(u.email || "—")}</dd></div>
          <div><dt>Phone</dt><dd>${esc(u.phone_number || "—")}</dd></div>
        </dl>
        <h3 class="modal-section-heading">Uploaded Student ID</h3>
        ${idImgHtml}
      `;

      $("#admin-detail-foot").innerHTML = `
        <button class="btn btn-secondary" type="button" data-close-modal>Close</button>
        ${u.registration_status === "pending"
          ? `<button class="btn btn-danger" type="button" data-review-user="reject" data-user-id="${esc(u.user_id)}" data-user-name="${esc(u.full_name)}">Reject Registration</button>
             <button class="btn btn-success" type="button" data-review-user="approve" data-user-id="${esc(u.user_id)}" data-user-name="${esc(u.full_name)}">Approve Registration</button>`
          : ""}
      `;
    } catch (err) {
      $("#admin-detail-body").innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
    }
  }

  async function loadAdmins() {
    const container = $("#admins-list-container");
    container.innerHTML = `<div class="skeleton-card"><div class="skeleton-line w-75"></div></div>`;
    try {
      const admins = await adminFetch("/admins");
      container.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Name</th>
                <th>Role</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              ${admins.map((a) => `
                <tr>
                  <td data-label="ID" class="tabular">#${esc(a.admin_id)}</td>
                  <td data-label="Name"><span class="cell-primary">${esc(a.name)}</span></td>
                  <td data-label="Role"><span class="category-tag">${esc(formatRole(a.role))}</span></td>
                  <td data-label="Created" class="tabular">${esc(formatHumanTimestamp(a.created_at))}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>`;
    } catch (err) {
      container.innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
    }
  }

  async function loadSettings() {
    const summaryEl = $("#settings-status-summary");
    summaryEl.innerHTML = `<div class="skeleton-card"><div class="skeleton-line w-75"></div></div>`;

    const badgeForHealth = (status) => {
      if (status === "running") return statusBadgeHtml("approved", "Running");
      if (status === "configured") return statusBadgeHtml("approved", "Configured");
      if (status === "degraded") return statusBadgeHtml("pending", "Degraded (Stub)");
      if (status === "placeholder") return statusBadgeHtml("pending", "Placeholder Key");
      if (status === "unavailable") return statusBadgeHtml("rejected", "Unavailable");
      return statusBadgeHtml("pending", "Unconfigured");
    };

    try {
      const health = await adminFetch("/system-health");
      const cards = [
        health.email,
        health.sms,
        health.semantic,
      ].filter(Boolean);

      summaryEl.innerHTML = cards.map((entry) => {
        const meta = entry.model
          ? `<p class="settings-meta">Active engine: <code>${esc(entry.model)}</code>${entry.dimensions !== null && entry.dimensions !== undefined ? ` (${esc(entry.dimensions)} dims)` : ""}</p>`
          : "";
        return `
          <div class="kpi-box health-card">
            <div class="kpi-label health-card-head">
              <span>${esc(entry.name)}</span>
              ${badgeForHealth(entry.status)}
            </div>
            <p class="settings-note">${esc(entry.summary)}</p>
            ${meta}
          </div>`;
      }).join("");
    } catch (err) {
      summaryEl.innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
    }
  }

  function renderNewItemFilePreviews() {
    const el = $("#item-images-preview");
    el.innerHTML = state.newItemFiles.map((file, idx) => {
      const url = URL.createObjectURL(file);
      return `
        <span class="preview-chip">
          <button class="preview-open-btn" type="button" data-preview-staff-file="${idx}" aria-label="Inspect full-resolution ${esc(file.name)}">
            <img src="${url}" alt="${esc(file.name)}">
            <span>${esc(file.name)}</span>
          </button>
          <button class="preview-remove" type="button" data-remove-new-item-file="${idx}" aria-label="Remove ${esc(file.name)}">
            ${iconSvg("close", "icon-xs")}
          </button>
        </span>`;
    }).join("");
    $$("img", el).forEach((img) => {
      img.addEventListener("load", () => URL.revokeObjectURL(img.src), { once: true });
    });
  }

  function renderExistingItemPhotos(itemId) {
    const wrap = $("#edit-existing-photos-wrap");
    const container = $("#edit-existing-images");
    if (!itemId || !state.editorItemImages.length) {
      wrap.classList.add("hidden");
      container.innerHTML = "";
      return;
    }
    wrap.classList.remove("hidden");
    container.innerHTML = state.editorItemImages.map((img) => `
      <span class="preview-chip">
        <button class="preview-open-btn" type="button" data-lightbox-src="${esc(img.url)}" data-lightbox-caption="Item #${esc(itemId)} — Photo #${esc(img.image_id)}" data-lightbox-alt="Item photo ${esc(img.image_id)}" aria-label="Inspect full-resolution photo ${esc(img.image_id)}">
          <img src="${esc(img.url)}" alt="Item photo">
          <span>Photo #${esc(img.image_id)}</span>
        </button>
        <button class="preview-remove" type="button" data-delete-item-image="${esc(img.image_id)}" data-parent-item-id="${esc(itemId)}" aria-label="Delete photo ${esc(img.image_id)}">
          ${iconSvg("close", "icon-xs")}
        </button>
      </span>
    `).join("");
  }

  function openItemEditor(item = null) {
    const form = $("#item-editor-form");
    form.reset();
    state.newItemFiles = [];
    renderNewItemFilePreviews();
    setAlert($("#item-editor-alert"), "");
    const { date, time } = manilaNowParts();
    $("#item-date").max = date;

    if (item) {
      $("#edit-item-id").value = item.item_id;
      $("#item-editor-title").textContent = `Edit Found Item #${item.item_id}`;
      $("#item-editor-sub").textContent = "Update item details, custody status, or photos.";
      $("#item-editor-submit").textContent = "Save Changes";
      $("#item-status-field").classList.remove("hidden");

      $("#item-title").value = item.title || "";
      $("#item-category").value = String(item.category_id || "");
      $("#item-location").value = String(item.location_id || "");
      $("#item-date").value = item.date_found ? String(item.date_found).slice(0, 10) : "";
      $("#item-time").value = item.time_found ? String(item.time_found).slice(0, 5) : "";
      $("#item-submitted-by").value = item.submitted_by || "";
      $("#item-description").value = item.description || "";
      $("#item-status-select").value = item.status || "unclaimed";

      state.editorItemImages = Array.isArray(item.images) ? [...item.images] : [];
      renderExistingItemPhotos(item.item_id);
      $("#item-images-label").textContent = "Upload Additional Photos (up to 5 total)";
    } else {
      $("#edit-item-id").value = "";
      $("#item-editor-title").textContent = "Log New Found Item";
      $("#item-editor-sub").textContent = "Saving automatically checks active student lost reports for possible matches.";
      $("#item-editor-submit").textContent = "Save Found Item";
      $("#item-status-field").classList.add("hidden");
      $("#item-date").value = date;
      $("#item-time").value = time;
      state.editorItemImages = [];
      renderExistingItemPhotos(null);
      $("#item-images-label").textContent = "Photos (Optional · up to 5 images, max 5 MB each)";
    }

    clearFormErrors($("#item-editor-form"));
    state.itemEditorSnapshot = captureItemEditorValues();
    $("#item-editor-modal").showModal();
  }

  function captureItemEditorValues() {
    return JSON.stringify({
      title: $("#item-title")?.value || "",
      category: $("#item-category")?.value || "",
      location: $("#item-location")?.value || "",
      date: $("#item-date")?.value || "",
      time: $("#item-time")?.value || "",
      submittedBy: $("#item-submitted-by")?.value || "",
      description: $("#item-description")?.value || "",
      status: $("#item-status-select")?.value || "",
    });
  }

  function hasUnsavedItemEditor() {
    if (!$("#item-editor-modal")?.open) return false;
    if (state.newItemFiles.length > 0) return true;
    return state.itemEditorSnapshot !== null && captureItemEditorValues() !== state.itemEditorSnapshot;
  }

  async function enterStaffConsole(admin, requestedTab = "") {
    state.admin = admin;
    syncRoleNavigation();
    if (onAuthChangeCallback) onAuthChangeCallback();

    const role = admin.role || "admin";
    if (role !== "ac_reviewer") {
      try {
        await loadLookups();
      } catch (err) {
        showToast(err.message, { isError: true });
      }
    }
    const allowed = allowedTabsForRole(role);
    const startTab = requestedTab && allowed.includes(requestedTab) ? requestedTab : (allowed[0] || "users");
    switchTab(startTab, false);
  }

  async function checkAvailabilityAndSession() {
    try {
      const csrfRes = await fetch(`${window.location.origin}/api/admin/auth/csrf`, { credentials: "same-origin" });
      if (csrfRes.status === 404) {
        state.available = false;
        state.admin = null;
        return { available: false, admin: null };
      }
      state.available = true;
    } catch {
      state.available = false;
      return { available: false, admin: null };
    }

    try {
      const me = await adminFetch("/auth/me", {}, false);
      state.admin = me;
      syncRoleNavigation();
      return { available: true, admin: me };
    } catch {
      state.admin = null;
      return { available: true, admin: null };
    }
  }

  function bindEvents() {
    $("#staff-mobile-menu-btn").addEventListener("click", () => {
      const rail = $("#staff-rail");
      const open = rail.classList.toggle("open");
      $("#staff-backdrop").classList.toggle("open", open);
      $("#staff-mobile-menu-btn").setAttribute("aria-expanded", open ? "true" : "false");
    });

    $("#staff-backdrop").addEventListener("click", () => closeMobileDrawer(false));

    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && $("#staff-rail")?.classList.contains("open")) {
        e.preventDefault();
        closeMobileDrawer(true);
      }
    });

    window.addEventListener("resize", () => {
      if (window.innerWidth > 1024 && $("#staff-rail")?.classList.contains("open")) {
        closeMobileDrawer(false);
      }
    });

    $("#staff-login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      clearFormErrors(form);
      setAlert($("#staff-login-alert"), "");
      const name = $("#staff-name").value.trim();
      const password = $("#staff-password").value;
      let invalid = false;
      if (!name) { setFieldError("staff-name", "Enter your staff account name."); invalid = true; }
      if (!password) { setFieldError("staff-password", "Enter your password."); invalid = true; }
      if (invalid) return;

      const btn = e.submitter || $("button[type=submit]", form);
      setButtonLoading(btn, true, "Signing in…");
      try {
        const data = await adminFetch("/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, password }),
        }, false);
        await ensureCsrfToken("admin", true);
        resetAuthForm(form);
        await enterStaffConsole(data.admin);
        showToast(`Signed in as ${data.admin.name}.`);
      } catch (err) {
        setAlert($("#staff-login-alert"), err.message, "error");
      } finally {
        setButtonLoading(btn, false);
      }
    });

    $("#staff-logout-btn").addEventListener("click", async () => {
      try {
        await adminFetch("/auth/logout", { method: "POST" }, false);
      } finally {
        await ensureCsrfToken("admin", true).catch(() => clearCsrfToken("admin"));
        clearStaffClientState();
        closeMobileDrawer();
        if (window.location.hash !== "#staff") {
          history.replaceState(null, "", "#staff");
        }
        if (onAuthChangeCallback) onAuthChangeCallback();
        window.scrollTo({ top: 0, behavior: "instant" });
        showToast("Signed out of Staff Console.");
      }
    });

    $$("[data-staff-tab]").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.staffTab));
    });

    $("#open-add-item-btn").addEventListener("click", () => openItemEditor(null));
    $("#open-add-item-quick-btn").addEventListener("click", () => openItemEditor(null));
    $("#rail-add-item-btn").addEventListener("click", () => {
      closeMobileDrawer();
      openItemEditor(null);
    });

    function addStaffItemFiles(incomingFiles) {
      const alertEl = $("#item-editor-alert");
      const maxExtra = Math.max(0, MAX_FILES - state.editorItemImages.length);
      const errors = [];
      for (const file of incomingFiles) {
        if (!isAllowedImageFile(file)) {
          errors.push(`"${file.name}" is not a supported image (use JPEG, PNG, or WebP).`);
          continue;
        }
        if (file.size > MAX_BYTES) {
          errors.push(`"${file.name}" exceeds the 5 MB file size limit.`);
          continue;
        }
        if (state.newItemFiles.length >= maxExtra) {
          errors.push(`Maximum of ${MAX_FILES} photos per item.`);
          break;
        }
        state.newItemFiles.push(file);
      }
      if (errors.length) {
        setAlert(alertEl, errors.join(" "), "error");
        showToast(errors[0], { isError: true });
      } else {
        setAlert(alertEl, "");
      }
      renderNewItemFilePreviews();
    }

    $("#item-images").addEventListener("change", () => {
      const input = $("#item-images");
      addStaffItemFiles(Array.from(input.files || []));
      input.value = "";
    });
    bindDropzone($("#item-images"), addStaffItemFiles);

    $("#item-editor-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const alertEl = $("#item-editor-alert");
      clearFormErrors(form);
      setAlert(alertEl, "");

      const editId = $("#edit-item-id").value;
      const title = $("#item-title").value.trim();
      const categoryId = $("#item-category").value;
      const locationId = $("#item-location").value;
      const dateVal = $("#item-date").value;
      const timeVal = $("#item-time").value;
      const { date: today, time: nowTime } = manilaNowParts();
      let invalid = false;

      if (!title) { setFieldError("item-title", "Enter a title for the found item."); invalid = true; }
      if (!categoryId) { setFieldError("item-category", "Select a category."); invalid = true; }
      if (!locationId) { setFieldError("item-location", "Select where the item was found."); invalid = true; }
      if (dateVal && dateVal > today) { setFieldError("item-date", "Date found cannot be in the future."); invalid = true; }
      if (dateVal === today && timeVal && timeVal.slice(0, 5) > nowTime) {
        setFieldError("item-time", "Time found cannot be later than current Philippine time.");
        invalid = true;
      }
      if (invalid) {
        form.querySelector('[aria-invalid="true"]')?.focus();
        return;
      }

      const btn = $("#item-editor-submit");
      setButtonLoading(btn, true, "Saving…");

      try {
        if (editId) {
          const payload = {
            title,
            category_id: Number(categoryId),
            location_id: Number(locationId),
            date_found: dateVal || null,
            time_found: timeVal || null,
            submitted_by: $("#item-submitted-by").value.trim() || null,
            description: $("#item-description").value.trim() || null,
            status: $("#item-status-select").value,
          };
          const data = await adminFetch(`/items/update/${editId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          if (state.newItemFiles.length) {
            const imgFd = new FormData();
            for (const file of state.newItemFiles) imgFd.append("images[]", file);
            await adminFetch(`/items/${editId}/images`, { method: "POST", body: imgFd });
          }
          state.itemEditorSnapshot = null;
          state.newItemFiles = [];
          $("#item-editor-modal").close();
          showToast(data.message || `Item #${editId} updated.`);
        } else {
          const fd = new FormData();
          fd.append("title", title);
          fd.append("category_id", categoryId);
          fd.append("location_id", locationId);
          if (dateVal) fd.append("date_found", dateVal);
          if (timeVal) fd.append("time_found", timeVal);
          const sub = $("#item-submitted-by").value.trim();
          if (sub) fd.append("submitted_by", sub);
          const desc = $("#item-description").value.trim();
          if (desc) fd.append("description", desc);
          for (const file of state.newItemFiles) fd.append("images[]", file);

          const data = await adminFetch("/items/add", { method: "POST", body: fd });
          state.itemEditorSnapshot = null;
          state.newItemFiles = [];
          $("#item-editor-modal").close();
          showToast(data.message || "Found item logged.");
        }
        if (state.activeTab === "items") loadItems();
        if (state.activeTab === "dashboard") loadDashboard();
      } catch (err) {
        setAlert(alertEl, err.message, "error");
      } finally {
        setButtonLoading(btn, false);
      }
    });

    $("#admin-item-search").addEventListener("input", renderFilteredItems);
    $("#admin-item-filter-cat").addEventListener("change", renderFilteredItems);
    $("#admin-item-filter-status").addEventListener("change", renderFilteredItems);
    $("#admin-item-filter-reset").addEventListener("click", () => {
      $("#admin-item-search").value = "";
      $("#admin-item-filter-cat").value = "";
      $("#admin-item-filter-status").value = "";
      renderFilteredItems();
    });

    $("#admin-claim-search").addEventListener("input", renderFilteredClaims);
    $("#admin-claim-filter-status").addEventListener("change", renderFilteredClaims);
    $("#admin-claim-filter-reset").addEventListener("click", () => {
      $("#admin-claim-search").value = "";
      $("#admin-claim-filter-status").value = "";
      renderFilteredClaims();
    });

    $("#admin-report-search").addEventListener("input", renderFilteredReports);
    $("#admin-report-filter-status").addEventListener("change", renderFilteredReports);
    $("#admin-report-filter-reset").addEventListener("click", () => {
      $("#admin-report-search").value = "";
      $("#admin-report-filter-status").value = "";
      renderFilteredReports();
    });

    $("#add-admin-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const btn = e.submitter || $("button[type=submit]", form);
      const alertEl = $("#add-admin-alert");
      clearFormErrors(form);
      setAlert(alertEl, "");

      const name = $("#new-admin-name").value.trim();
      const role = $("#new-admin-role").value;
      const password = $("#new-admin-password").value;
      let invalid = false;

      if (!name) { setFieldError("new-admin-name", "Enter a staff account name."); invalid = true; }
      if (password.length < 8) { setFieldError("new-admin-password", "Password must be at least 8 characters."); invalid = true; }
      if (invalid) {
        form.querySelector('[aria-invalid="true"]')?.focus();
        return;
      }

      setButtonLoading(btn, true, "Creating…");
      try {
        const data = await adminFetch("/admins/add", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, role, password }),
        });
        setAlert(alertEl, data.message || "Staff account created.", "success");
        resetAuthForm(form);
        loadAdmins();
      } catch (err) {
        setAlert(alertEl, err.message, "error");
      } finally {
        setButtonLoading(btn, false);
      }
    });

    document.addEventListener("click", async (e) => {
      const kpiBtn = e.target.closest("[data-kpi-tab]");
      if (kpiBtn) {
        const tab = kpiBtn.dataset.kpiTab;
        const filter = kpiBtn.dataset.kpiFilter || "";
        if (tab === "claims") $("#admin-claim-filter-status").value = filter;
        if (tab === "items") $("#admin-item-filter-status").value = filter;
        if (tab === "reports") $("#admin-report-filter-status").value = filter;
        switchTab(tab);
        return;
      }

      const previewStaffBtn = e.target.closest("[data-preview-staff-file]");
      if (previewStaffBtn) {
        const idx = Number(previewStaffBtn.dataset.previewStaffFile || 0);
        if (state.newItemFiles.length) {
          const revokeUrls = [];
          const items = state.newItemFiles.map((file) => {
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

      const removeNewBtn = e.target.closest("[data-remove-new-item-file]");
      if (removeNewBtn) {
        state.newItemFiles.splice(Number(removeNewBtn.dataset.removeNewItemFile), 1);
        renderNewItemFilePreviews();
        return;
      }

      const deleteImgBtn = e.target.closest("[data-delete-item-image]");
      if (deleteImgBtn) {
        const itemId = deleteImgBtn.dataset.parentItemId;
        const imgId = deleteImgBtn.dataset.deleteItemImage;
        const ok = await confirmAction({
          title: "Delete Item Photo?",
          message: "This permanently removes the photo from this found item record.",
          confirmText: "Delete Photo",
        });
        if (!ok) return;
        try {
          await adminFetch(`/items/${itemId}/images/${imgId}`, { method: "DELETE" });
          state.editorItemImages = state.editorItemImages.filter((im) => String(im.image_id) !== String(imgId));
          renderExistingItemPhotos(itemId);
          showToast("Photo removed.");
          loadItems();
        } catch (err) {
          showToast(err.message, { isError: true });
        }
        return;
      }

      const editItemBtn = e.target.closest("[data-edit-item]");
      if (editItemBtn) {
        const item = state.allItems.find((i) => Number(i.item_id) === Number(editItemBtn.dataset.editItem));
        if (item) openItemEditor(item);
        return;
      }

      const itemStatusBtn = e.target.closest("[data-item-status]");
      if (itemStatusBtn) {
        const id = itemStatusBtn.dataset.itemId;
        const status = itemStatusBtn.dataset.itemStatus;
        const titleLabel = itemStatusBtn.dataset.itemTitle || `Item #${id}`;
        if (status === "archived") {
          const ok = await confirmAction({
            title: `Archive Found Item #${id}?`,
            message: `Archiving "${titleLabel}" removes it from public search and clears potential matches.`,
            confirmText: "Archive Item",
          });
          if (!ok) return;
        } else if (status === "claimed") {
          const ok = await confirmAction({
            title: `Mark Found Item #${id} as Claimed?`,
            message: `Marking "${titleLabel}" as claimed removes it from the public catalog and clears active potential matches.`,
            confirmText: "Mark Claimed",
            danger: false,
          });
          if (!ok) return;
        } else if (status === "unclaimed") {
          const ok = await confirmAction({
            title: `Return Item #${id} to Unclaimed?`,
            message: `Returning "${titleLabel}" to unclaimed makes it visible again in the student Found Items catalog and re-checks active lost reports.`,
            confirmText: "Mark Unclaimed",
            danger: false,
          });
          if (!ok) return;
        }
        setButtonLoading(itemStatusBtn, true, "Updating…");
        try {
          await adminFetch(`/items/update/${id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status }),
          });
          showToast(`Item #${id} marked ${status}.`);
          loadItems();
        } catch (err) {
          showToast(err.message, { isError: true });
          setButtonLoading(itemStatusBtn, false);
        }
        return;
      }

      const inspectClaimBtn = e.target.closest("[data-inspect-claim]");
      if (inspectClaimBtn) {
        inspectClaim(inspectClaimBtn.dataset.inspectClaim);
        return;
      }

      const claimDecisionBtn = e.target.closest("[data-claim-decision]");
      if (claimDecisionBtn) {
        const id = claimDecisionBtn.dataset.claimId;
        const status = claimDecisionBtn.dataset.claimDecision;
        const code = claimDecisionBtn.dataset.claimCode || `#${id}`;
        const payload = { status };

        if (status === "rejected") {
          const res = await confirmAction({
            title: `Reject Claim ${code}?`,
            message: "The student will be notified that their claim was not approved. Add a clear note below so they understand what was missing.",
            confirmText: "Reject Claim",
            promptLabel: "Rejection Reason for Student (Optional)",
            promptPlaceholder: "e.g. Color and serial number did not match the item held at the desk. Please visit OSS if you have additional proof.",
          });
          if (!res || !res.confirmed) return;
          if (res.value) payload.rejection_reason = res.value;
        } else if (status === "approved") {
          const ok = await confirmAction({
            title: `Approve Claim ${code}?`,
            message: "Approving this claim marks the item as claimed, clears other potential matches for it, and notifies the student for campus pickup.",
            confirmText: "Approve Claim",
            danger: false,
          });
          if (!ok) return;
        } else if (status === "pending") {
          const ok = await confirmAction({
            title: `Reset Claim ${code} to Pending?`,
            message: "This re-opens the claim for review and clears any previous rejection note.",
            confirmText: "Reset to Pending",
            danger: false,
          });
          if (!ok) return;
        }

        setButtonLoading(claimDecisionBtn, true, "Updating…");
        try {
          await adminFetch(`/claims/update/${id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          $("#admin-detail-modal").close();
          showToast(`Claim ${code} marked ${status}.`);
          if (state.activeTab === "claims") loadClaims();
          if (state.activeTab === "dashboard") loadDashboard();
        } catch (err) {
          showToast(err.message, { isError: true });
          setButtonLoading(claimDecisionBtn, false);
        }
        return;
      }

      const reportMatchesBtn = e.target.closest("[data-admin-matches]");
      if (reportMatchesBtn) {
        inspectReportMatches(reportMatchesBtn.dataset.adminMatches);
        return;
      }

      const reportStatusBtn = e.target.closest("[data-report-status]");
      if (reportStatusBtn) {
        const id = reportStatusBtn.dataset.reportId;
        const status = reportStatusBtn.dataset.reportStatus;
        const code = reportStatusBtn.dataset.reportCode || `#${id}`;
        if (status === "cancelled") {
          const ok = await confirmAction({
            title: `Cancel Lost Report ${code}?`,
            message: "This stops matching and alerts for this student lost report.",
            confirmText: "Cancel Report",
          });
          if (!ok) return;
        } else if (status === "resolved") {
          const ok = await confirmAction({
            title: `Mark Lost Report ${code} as Resolved?`,
            message: "Resolving this report marks the student's item as recovered and stops further automatic matching.",
            confirmText: "Mark Resolved",
            danger: false,
          });
          if (!ok) return;
        }
        setButtonLoading(reportStatusBtn, true, "Updating…");
        try {
          await adminFetch(`/lost-reports/update/${id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status }),
          });
          showToast(`Lost report ${code} marked ${status}.`);
          loadReports();
        } catch (err) {
          showToast(err.message, { isError: true });
          setButtonLoading(reportStatusBtn, false);
        }
        return;
      }

      const inspectUserBtn = e.target.closest("[data-inspect-user]");
      if (inspectUserBtn) {
        inspectStudentRegistration(inspectUserBtn.dataset.inspectUser);
        return;
      }

      const reviewUserBtn = e.target.closest("[data-review-user]");
      if (reviewUserBtn) {
        const action = reviewUserBtn.dataset.reviewUser;
        const userId = reviewUserBtn.dataset.userId;
        const userName = reviewUserBtn.dataset.userName || `User #${userId}`;
        if (action === "reject") {
          const ok = await confirmAction({
            title: `Reject Registration for ${userName}?`,
            message: "Their uploaded Student ID image will be purged and they will be notified to resubmit.",
            confirmText: "Reject Registration",
          });
          if (!ok) return;
        } else if (action === "approve") {
          const ok = await confirmAction({
            title: `Approve Registration for ${userName}?`,
            message: "Approving activates their student portal access and permanently purges their uploaded Student ID photo from storage.",
            confirmText: "Approve Student",
            danger: false,
          });
          if (!ok) return;
        }
        setButtonLoading(reviewUserBtn, true, action === "approve" ? "Approving…" : "Rejecting…");
        try {
          const res = await adminFetch(`/registration-requests/${action}/${userId}`, { method: "PATCH" });
          $("#admin-detail-modal").close();
          showToast(res.message || `Registration ${action}d.`);
          if (state.activeTab === "users") loadUsersAndRegistrations();
          if (state.activeTab === "dashboard") loadDashboard();
        } catch (err) {
          showToast(err.message, { isError: true });
          setButtonLoading(reviewUserBtn, false);
        }
      }
    });
  }

  BTA.staff = {
    getAdmin: () => state.admin,
    isAvailable: () => state.available,
    setOnAuthChange: (fn) => { onAuthChangeCallback = fn; },
    hasUnsavedItemEditor,
    checkAvailabilityAndSession,
    enterStaffConsole,
    switchTab,
    closeMobileDrawer,
    init: bindEvents,
  };
})();
