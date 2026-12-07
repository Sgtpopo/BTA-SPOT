(() => {
  const BTA = window.BTASpot;
  const { $, $$, iconSvg, openHelpModal } = BTA;

  let portalMode = "student"; // "student" | "staff"
  let staffAvailable = true;
  let staffModulePromise = null;
  let staffInitialized = false;

  async function ensureStaffModule() {
    if (BTA.staff && staffInitialized) return BTA.staff;
    if (!staffModulePromise) {
      staffModulePromise = new Promise((resolve, reject) => {
        if (BTA.staff) {
          resolve(BTA.staff);
          return;
        }
        const script = document.createElement("script");
        script.src = "/js/bta-staff.js";
        script.onload = () => resolve(BTA.staff);
        script.onerror = () => {
          staffModulePromise = null;
          reject(new Error("Unable to load Staff Console module."));
        };
        document.head.appendChild(script);
      });
    }
    const mod = await staffModulePromise;
    if (mod && !staffInitialized) {
      mod.setOnAuthChange(renderShell);
      mod.init();
      staffInitialized = true;
    }
    return mod;
  }

  async function probeStaffAvailabilityAndSession() {
    try {
      const csrfRes = await fetch(`${window.location.origin}/api/admin/auth/csrf`, { credentials: "same-origin" });
      if (csrfRes.status === 404) {
        staffAvailable = false;
        return { available: false, admin: null };
      }
      staffAvailable = true;
    } catch {
      staffAvailable = false;
      return { available: false, admin: null };
    }

    try {
      const meRes = await fetch(`${window.location.origin}/api/admin/auth/me`, { credentials: "same-origin" });
      if (!meRes.ok) {
        return { available: true, admin: null };
      }
      const me = await meRes.json().catch(() => null);
      return { available: true, admin: me && me.admin_id ? me : null };
    } catch {
      return { available: true, admin: null };
    }
  }

  function updateAuthEditorialCopy(mode) {
    const heading = $("#auth-stage-heading");
    const lede = $("#auth-stage-lede");
    const list = $("#auth-assurance-list");

    if (mode === "staff") {
      heading.innerHTML = "Academy Property<br><em>Desk Operations.</em>";
      lede.textContent = "Log surrendered campus belongings, review and decide student ownership claims side by side, and verify Student ID registrations for Black Thorne Academy.";
      list.innerHTML = `
        <li>
          <span class="assurance-icon" aria-hidden="true">${iconSvg("users", "icon-sm")}</span>
          <span><strong>Account Reviewers</strong> — inspect uploaded Student ID photos and approve or reject pending registrations.</span>
        </li>
        <li>
          <span class="assurance-icon" aria-hidden="true">${iconSvg("clipboard", "icon-sm")}</span>
          <span><strong>Administrators</strong> — manage found-item inventory, review ownership evidence side by side, and resolve lost reports.</span>
        </li>
        <li>
          <span class="assurance-icon" aria-hidden="true">${iconSvg("shield", "icon-sm")}</span>
          <span><strong>Super Admins</strong> — provision staff accounts and monitor notification gateway readiness.</span>
        </li>
      `;
    } else {
      heading.innerHTML = "Lost something on campus?<br>Let's bring it <em>home.</em>";
      lede.textContent = "Sign in with your verified Black Thorne Academy account to search turned-in property around Biringan City, receive automatic match alerts, and verify ownership safely.";
      list.innerHTML = `
        <li>
          <span class="assurance-icon" aria-hidden="true">${iconSvg("search", "icon-sm")}</span>
          <span><strong>Private campus inventory</strong> — browse unclaimed belongings logged at the Office of Student Services without spoiling identifying proof.</span>
        </li>
        <li>
          <span class="assurance-icon" aria-hidden="true">${iconSvg("sparkles", "icon-sm")}</span>
          <span><strong>Instant match checking</strong> — every lost report automatically checks current and incoming turn-ins and notifies you via Email or SMS.</span>
        </li>
        <li>
          <span class="assurance-icon" aria-hidden="true">${iconSvg("shield", "icon-sm")}</span>
          <span><strong>Automatic ID photo purge</strong> — Student ID photos uploaded for registration are permanently deleted from storage once review finishes.</span>
        </li>
      `;
    }
  }

  function renderShell() {
    const isStaffAllowed = BTA.staff ? BTA.staff.isAvailable() : staffAvailable;
    if (!isStaffAllowed && portalMode === "staff") {
      portalMode = "student";
    }

    const studentLoggedIn = Boolean(BTA.student.getUser());
    const staffLoggedIn = Boolean(BTA.staff?.getAdmin());

    $("#student-to-staff-row").classList.toggle("hidden", !isStaffAllowed);
    $("#footer-staff-link").classList.toggle("hidden", !isStaffAllowed);

    const showStudentApp = portalMode === "student" && studentLoggedIn;
    const showStaffApp = portalMode === "staff" && staffLoggedIn;
    const showAuthStage = !showStudentApp && !showStaffApp;

    document.body.classList.toggle("is-authenticated", showStudentApp || showStaffApp);

    $("#auth-stage").classList.toggle("hidden", !showAuthStage);
    $("#student-auth-panel").classList.toggle("hidden", portalMode !== "student");
    $("#staff-auth-panel").classList.toggle("hidden", portalMode !== "staff");

    $("#student-workspace").classList.toggle("hidden", !showStudentApp);
    $("#student-nav").classList.toggle("hidden", !showStudentApp);
    $("#student-user-bar").classList.toggle("hidden", !showStudentApp);

    $("#staff-workspace").classList.toggle("hidden", !showStaffApp);
    $("#staff-user-bar").classList.toggle("hidden", !showStaffApp);
    $("#staff-mobile-menu-btn").classList.toggle("hidden", !showStaffApp);

    if (showAuthStage) {
      updateAuthEditorialCopy(portalMode);
    }

    document.title = portalMode === "staff"
      ? "BTA-SPOT · Staff Operations Console · Black Thorne Academy"
      : "BTA-SPOT · Black Thorne Academy Lost & Found";
  }

  async function setPortalMode(nextMode, targetSubTab = "", historyMode = "push") {
    if (nextMode === "staff" && !staffAvailable) return;
    portalMode = nextMode === "staff" ? "staff" : "student";
    if (portalMode === "staff") {
      try {
        await ensureStaffModule();
      } catch (err) {
        BTA.showToast(err.message, { isError: true });
        portalMode = "student";
        renderShell();
        return;
      }
    }
    BTA.staff?.closeMobileDrawer();
    if (portalMode === "student" && !BTA.student.getUser()) {
      BTA.student.resetAuthView?.();
    }
    renderShell();

    if (portalMode === "student" && BTA.student.getUser()) {
      BTA.student.switchTab(targetSubTab || BTA.student.getActiveTab() || "catalog", historyMode);
    } else if (portalMode === "staff" && BTA.staff?.getAdmin()) {
      BTA.staff.switchTab(targetSubTab || "dashboard", historyMode);
    } else {
      const hash = portalMode === "staff" ? "#staff" : "";
      const nextUrl = hash || (window.location.pathname + window.location.search);
      if (window.location.hash !== hash) {
        if (historyMode === "replace") {
          history.replaceState({ portalMode, tab: "" }, "", nextUrl);
        } else if (historyMode !== "none") {
          history.pushState({ portalMode, tab: "" }, "", nextUrl);
        }
      }
    }
  }

  function parseRouteFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const hash = window.location.hash.replace(/^#/, "");
    if (params.get("mode") === "staff" || hash === "staff" || hash.startsWith("staff-")) {
      return {
        mode: "staff",
        tab: hash.startsWith("staff-") ? hash.slice(6) : "",
      };
    }
    return {
      mode: "student",
      tab: hash || "",
    };
  }

  function wireGlobalInteractions() {
    $("#open-help-btn").addEventListener("click", openHelpModal);
    $("#footer-help-btn").addEventListener("click", openHelpModal);

    $("#brand-home-btn").addEventListener("click", () => {
      if (portalMode === "staff" && BTA.staff?.getAdmin()) {
        BTA.staff.switchTab("dashboard");
      } else if (portalMode === "student" && BTA.student.getUser()) {
        BTA.student.switchTab("catalog");
      } else {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    });

    async function syncRouteFromLocation() {
      const route = parseRouteFromUrl();
      if (route.mode === "staff" && staffAvailable) {
        portalMode = "staff";
        try {
          await ensureStaffModule();
        } catch {
          portalMode = "student";
          renderShell();
          return;
        }
        renderShell();
        if (BTA.staff?.getAdmin()) {
          BTA.staff.switchTab(route.tab || "dashboard", "none");
        }
      } else {
        portalMode = "student";
        if (!BTA.student.getUser()) {
          BTA.student.resetAuthView?.();
        }
        renderShell();
        if (BTA.student.getUser()) {
          BTA.student.switchTab(route.tab || "catalog", "none");
        }
      }
    }

    window.addEventListener("hashchange", syncRouteFromLocation);
    window.addEventListener("popstate", syncRouteFromLocation);

    window.addEventListener("keydown", (e) => {
      if (
        e.key === "/"
        && portalMode === "student"
        && BTA.student.getUser()
        && BTA.student.getActiveTab() === "catalog"
        && !e.ctrlKey
        && !e.metaKey
        && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)
      ) {
        e.preventDefault();
        $("#filter-title")?.focus();
      }
    });

    async function requestDialogClose(dialog) {
      if (!dialog || !dialog.open) return;
      const isDirty =
        (dialog.id === "claim-modal" && Boolean(BTA.student.hasUnsavedClaim?.()))
        || (dialog.id === "item-editor-modal" && Boolean(BTA.staff?.hasUnsavedItemEditor?.()));

      if (isDirty) {
        const ok = await BTA.confirmAction({
          title: "Discard unsaved changes?",
          message: "You have entered details that have not been submitted yet. Closing now will discard your work.",
          confirmText: "Discard Changes",
          cancelText: "Keep Editing",
          danger: true,
        });
        if (!ok) return;
      }
      dialog.close();
    }

    ["claim-modal", "item-editor-modal"].forEach((id) => {
      const dlg = document.getElementById(id);
      if (!dlg) return;
      dlg.addEventListener("cancel", (e) => {
        const isDirty =
          (id === "claim-modal" && Boolean(BTA.student.hasUnsavedClaim?.()))
          || (id === "item-editor-modal" && Boolean(BTA.staff?.hasUnsavedItemEditor?.()));
        if (isDirty) {
          e.preventDefault();
          requestDialogClose(dlg);
        }
      });
    });

    document.addEventListener("click", (e) => {
      if (e.target.tagName === "DIALOG" && e.target.open) {
        requestDialogClose(e.target);
        return;
      }

      const closeBtn = e.target.closest("[data-close-modal]");
      if (closeBtn) {
        const dlg = closeBtn.closest("dialog");
        if (dlg) requestDialogClose(dlg);
        return;
      }

      const modeBtn = e.target.closest("[data-portal-mode]");
      if (modeBtn) {
        setPortalMode(modeBtn.dataset.portalMode);
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }

      const togglePassBtn = e.target.closest("[data-toggle-pass]");
      if (togglePassBtn) {
        const target = document.getElementById(togglePassBtn.dataset.togglePass);
        if (target) {
          const show = target.type === "password";
          target.type = show ? "text" : "password";
          togglePassBtn.setAttribute("aria-label", show ? "Hide password" : "Show password");
          togglePassBtn.setAttribute("aria-pressed", show ? "true" : "false");
          togglePassBtn.innerHTML = iconSvg(show ? "eye-off" : "eye", "icon-sm");
        }
      }
    });
  }

  async function bootstrap() {
    BTA.student.setOnAuthChange(renderShell);
    BTA.student.init();
    wireGlobalInteractions();

    const route = parseRouteFromUrl();
    portalMode = route.mode;

    const [studentUser, staffCheck] = await Promise.all([
      BTA.student.checkSession(),
      probeStaffAvailabilityAndSession(),
    ]);

    if (route.mode === "student" && !studentUser && staffCheck.admin && !route.tab) {
      portalMode = "staff";
    }
    if (!staffCheck.available) {
      portalMode = "student";
    }

    if (portalMode === "staff" || staffCheck.admin) {
      await ensureStaffModule();
    }

    renderShell();

    if (studentUser) {
      await BTA.student.enterStudentPortal(studentUser, route.mode === "student" ? route.tab : "catalog");
    }
    if (staffCheck.admin && BTA.staff) {
      await BTA.staff.enterStaffConsole(staffCheck.admin, route.mode === "staff" ? route.tab : "");
    }
    renderShell();
  }

  bootstrap();
})();
