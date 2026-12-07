(() => {
  const CAMPUS_OFFICE = {
    institution: "Black Thorne Academy",
    city: "Biringan City",
    desk: "Office of Student Services — Lost & Found Desk",
    building: "Black Thorne Academy, Biringan City",
    hours: "Mon–Fri, 8:00 AM – 5:00 PM",
    pickupRule: "Bring your physical Black Thorne Academy Student ID and Claim Code when collecting an approved item.",
  };

  const ROLE_LABELS = {
    super_admin: "Super Admin",
    admin: "Administrator",
    ac_reviewer: "Account Reviewer",
  };

  const MAX_FILES = 5;
  const MAX_BYTES = 5 * 1024 * 1024;
  const ALLOWED_MIMES = new Set(["image/jpeg", "image/jpg", "image/pjpeg", "image/png", "image/webp"]);
  const ALLOWED_EXT_RE = /\.(jpe?g|jfif|png|webp)$/i;
  const PH_PHONE_RE = /^(09|\+639)\d{9}$/;

  function isAllowedImageFile(file) {
    if (!file) return false;
    const type = String(file.type || "").toLowerCase();
    if (ALLOWED_MIMES.has(type)) return true;
    return (!type || type === "application/octet-stream") && ALLOWED_EXT_RE.test(String(file.name || ""));
  }

  function bindDropzone(input, onFiles) {
    if (!input || typeof onFiles !== "function") return;
    const zone = input.closest(".dropzone");
    if (!zone) return;

    zone.addEventListener("dragover", (e) => {
      e.preventDefault();
      zone.classList.add("drag-over");
    });

    zone.addEventListener("dragleave", (e) => {
      if (!zone.contains(e.relatedTarget)) {
        zone.classList.remove("drag-over");
      }
    });

    zone.addEventListener("drop", (e) => {
      e.preventDefault();
      zone.classList.remove("drag-over");
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length) onFiles(files);
    });
  }

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const csrfTokens = {
    public: null,
    admin: null,
  };

  let confirmResolver = null;
  let toastTimer = null;
  const lightboxState = {
    items: [],
    index: 0,
    actualSize: false,
    revokeUrls: [],
  };

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[ch]);
  }

  function iconSvg(name, sizeClass = "icon-sm") {
    return `<svg class="icon ${sizeClass}" aria-hidden="true"><use href="#icon-${esc(name)}"/></svg>`;
  }

  function statusIconName(status) {
    const s = String(status || "").toLowerCase();
    if (["approved", "resolved", "unclaimed", "configured", "read"].includes(s)) return "check";
    if (["pending", "active", "unread"].includes(s)) return "clock";
    if (["rejected", "cancelled"].includes(s)) return "x-circle";
    if (["archived"].includes(s)) return "archive";
    return "tag";
  }

  function statusBadgeHtml(status, labelOverride = "") {
    const raw = String(status || "unknown").toLowerCase();
    const text = labelOverride || raw;
    return `<span class="status-pill status-${esc(raw)}">${iconSvg(statusIconName(raw), "icon-xs")}<span>${esc(text)}</span></span>`;
  }

  function formatRole(role) {
    return ROLE_LABELS[role] || role || "Staff";
  }

  function manilaNowParts() {
    const now = new Date();
    const dateFmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Manila",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    const timeFmt = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Manila",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    return {
      date: dateFmt.format(now),
      time: timeFmt.format(now),
    };
  }

  function formatHumanDate(dateStr, timeStr) {
    if (!dateStr && !timeStr) return "Date not specified";
    let formattedDate = "";
    if (dateStr) {
      const parsed = new Date(`${String(dateStr).slice(0, 10)}T00:00:00`);
      formattedDate = Number.isNaN(parsed.getTime())
        ? String(dateStr)
        : parsed.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    }
    let formattedTime = "";
    if (timeStr) {
      const m = String(timeStr).match(/^(\d{1,2}):(\d{2})/);
      if (m) {
        let hour = Number(m[1]);
        const min = m[2];
        const ampm = hour >= 12 ? "PM" : "AM";
        hour = hour % 12 || 12;
        formattedTime = `${hour}:${min} ${ampm}`;
      }
    }
    return [formattedDate, formattedTime].filter(Boolean).join(" · ");
  }

  function formatHumanTimestamp(tsStr) {
    if (!tsStr) return "—";
    const iso = String(tsStr).trim().replace(" ", "T");
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(tsStr).slice(0, 16);
    return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} · ${d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
  }

  function formatRelativeTime(tsStr) {
    if (!tsStr) return "";
    const d = new Date(String(tsStr).trim().replace(" ", "T"));
    if (Number.isNaN(d.getTime())) return "";
    const diffSec = Math.round((Date.now() - d.getTime()) / 1000);
    if (diffSec < 60) return "Just now";
    const diffMin = Math.round(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.round(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    const diffDays = Math.round(diffHr / 24);
    if (diffDays < 7) return `${diffDays}d ago`;
    return formatHumanTimestamp(tsStr);
  }

  function classifyLocationZone(name) {
    const n = String(name || "").toLowerCase();
    if (n.includes("washroom")) return "Washrooms";
    if (n.includes("library") || n.includes("laboratory") || n.includes("lab")) return "Library & Labs";
    if (n.includes("avr")) return "AVR Rooms";
    if (n.includes("room ")) return "Classrooms";
    if (n.includes("lounge") || n.includes("canteen")) return "Lounges & Canteen";
    if (n.includes("gate") || n.includes("court") || n.includes("eco-park")) return "Gates, Court & Eco-Park";
    return "Other Campus Areas";
  }

  function groupLocationsHtml(locations, placeholder = "") {
    const zoneOrder = [
      "Library & Labs",
      "Lounges & Canteen",
      "Gates, Court & Eco-Park",
      "Classrooms",
      "AVR Rooms",
      "Washrooms",
      "Other Campus Areas",
    ];
    const buckets = new Map(zoneOrder.map((z) => [z, []]));
    for (const loc of locations) {
      buckets.get(classifyLocationZone(loc.name)).push(loc);
    }
    let html = placeholder ? `<option value="">${esc(placeholder)}</option>` : "";
    for (const zone of zoneOrder) {
      const rows = buckets.get(zone);
      if (!rows.length) continue;
      html += `<optgroup label="${esc(zone)}">`;
      html += rows.map((l) => `<option value="${esc(l.location_id)}">${esc(l.name)}</option>`).join("");
      html += "</optgroup>";
    }
    return html;
  }

  function formatConfidence(score) {
    const num = Math.round(Number(score || 0));
    if (num >= 85) return { label: `Strong Match · ${num}%`, cls: "status-approved", icon: "check" };
    if (num >= 70) return { label: `Likely Match · ${num}%`, cls: "status-gold", icon: "sparkles" };
    return { label: `Possible Match · ${num}%`, cls: "status-pending", icon: "clock" };
  }

  function hideToast() {
    const toast = $("#toast");
    const undoBtn = $("#toast-undo-btn");
    if (!toast) return;
    toast.classList.remove("show");
    if (undoBtn) undoBtn.classList.add("hidden");
    try {
      if (typeof toast.hidePopover === "function" && toast.matches(":popover-open")) {
        toast.hidePopover();
      }
    } catch {}
  }

  function showToast(msg, { isError = false, undoLabel = "", onUndo = null, duration = 3600 } = {}) {
    const toast = $("#toast");
    const msgEl = $("#toast-message");
    const undoBtn = $("#toast-undo-btn");
    if (!toast || !msgEl) return;

    msgEl.textContent = msg;
    toast.classList.toggle("error", Boolean(isError));

    if (undoLabel && typeof onUndo === "function") {
      undoBtn.textContent = undoLabel;
      undoBtn.classList.remove("hidden");
      undoBtn.onclick = () => {
        clearTimeout(toastTimer);
        hideToast();
        onUndo();
      };
    } else {
      undoBtn.classList.add("hidden");
      undoBtn.onclick = null;
    }

    try {
      if (typeof toast.showPopover === "function") {
        if (toast.matches(":popover-open")) toast.hidePopover();
        toast.showPopover();
      }
    } catch {}
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      hideToast();
    }, duration);
  }

  function setAlert(el, text, type = "info") {
    if (!el) return;
    if (!text) {
      el.className = "alert hidden";
      el.textContent = "";
      return;
    }
    el.className = `alert alert-${type}`;
    el.textContent = text;
    if (type === "error" && el.closest("dialog[open]")) {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  function setFieldError(inputId, message) {
    const input = document.getElementById(inputId);
    const errEl = document.getElementById(`err-${inputId}`);
    if (input) {
      if (message) {
        input.setAttribute("aria-invalid", "true");
        if (errEl) input.setAttribute("aria-describedby", errEl.id);
      } else {
        input.removeAttribute("aria-invalid");
        input.removeAttribute("aria-describedby");
      }
    }
    if (errEl) {
      errEl.textContent = message || "";
      errEl.classList.toggle("hidden", !message);
    }
  }

  function clearFormErrors(form) {
    if (!form) return;
    $$("[aria-invalid]", form).forEach((el) => {
      el.removeAttribute("aria-invalid");
      el.removeAttribute("aria-describedby");
    });
    $$(".field-error", form).forEach((el) => {
      el.textContent = "";
      el.classList.add("hidden");
    });
  }

  function resetAuthForm(formOrId) {
    const form = typeof formOrId === "string" ? document.getElementById(formOrId) : formOrId;
    if (!form) return;
    if (typeof form.reset === "function") form.reset();
    $$("input", form).forEach((input) => {
      const t = String(input.type || "").toLowerCase();
      if (t !== "hidden" && t !== "checkbox" && t !== "radio" && t !== "submit" && t !== "button") {
        input.value = "";
      }
    });
    $$("[data-toggle-pass]", form).forEach((btn) => {
      const target = document.getElementById(btn.dataset.togglePass);
      if (target) target.type = "password";
      btn.setAttribute("aria-label", "Show password");
      btn.setAttribute("aria-pressed", "false");
      btn.innerHTML = iconSvg("eye", "icon-sm");
    });
    clearFormErrors(form);
    $$(".alert", form).forEach((el) => setAlert(el, ""));
  }

  function setButtonLoading(btn, loading, busyText) {
    if (!btn) return;
    if (loading) {
      btn.dataset.origHtml = btn.innerHTML;
      if (busyText) btn.textContent = busyText;
      btn.disabled = true;
    } else {
      if (btn.dataset.origHtml) btn.innerHTML = btn.dataset.origHtml;
      btn.disabled = false;
    }
  }

  let confirmPromptMode = false;

  function confirmAction({
    title,
    message,
    confirmText = "Confirm",
    cancelText = "Cancel",
    danger = true,
    promptLabel = "",
    promptPlaceholder = "",
    promptMaxLength = 500,
  }) {
    return new Promise((resolve) => {
      confirmResolver = resolve;
      confirmPromptMode = Boolean(promptLabel);
      $("#confirm-modal-title").textContent = title;
      $("#confirm-modal-message").textContent = message;
      const promptWrap = $("#confirm-prompt-wrap");
      const promptLabelEl = $("#confirm-prompt-label");
      const promptInput = $("#confirm-prompt-input");
      if (promptWrap && promptLabelEl && promptInput) {
        promptWrap.classList.toggle("hidden", !confirmPromptMode);
        promptLabelEl.textContent = promptLabel || "Note";
        promptInput.value = "";
        promptInput.placeholder = promptPlaceholder || "";
        promptInput.maxLength = promptMaxLength;
      }
      const okBtn = $("#confirm-ok-btn");
      const cancelBtn = $("#confirm-cancel-btn");
      okBtn.textContent = confirmText;
      cancelBtn.textContent = cancelText;
      okBtn.className = danger ? "btn btn-danger" : "btn btn-primary";
      $("#confirm-modal").showModal();
      if (confirmPromptMode && promptInput) {
        promptInput.focus();
      }
    });
  }

  function wireConfirmModal() {
    $("#confirm-ok-btn").addEventListener("click", () => {
      const value = $("#confirm-prompt-input")?.value?.trim() || "";
      const isPrompt = confirmPromptMode;
      confirmPromptMode = false;
      $("#confirm-modal").close();
      if (confirmResolver) {
        const resolve = confirmResolver;
        confirmResolver = null;
        resolve(isPrompt ? { confirmed: true, value } : true);
      }
    });

    $("#confirm-modal").addEventListener("close", () => {
      const isPrompt = confirmPromptMode;
      confirmPromptMode = false;
      if (confirmResolver) {
        const resolve = confirmResolver;
        confirmResolver = null;
        resolve(isPrompt ? { confirmed: false, value: "" } : false);
      }
    });
  }

  async function ensureCsrfToken(scope, forceRefresh = false) {
    if (csrfTokens[scope] && !forceRefresh) return csrfTokens[scope];
    const base = scope === "admin" ? "/api/admin" : "/api/public";
    const res = await fetch(`${window.location.origin}${base}/auth/csrf`, { credentials: "same-origin" });
    if (!res.ok) {
      csrfTokens[scope] = "";
      return "";
    }
    const data = await res.json().catch(() => ({}));
    csrfTokens[scope] = data.csrf_token || "";
    return csrfTokens[scope];
  }

  function clearCsrfToken(scope) {
    csrfTokens[scope] = null;
  }

  async function apiFetch(scope, path, options = {}, { onSessionExpired = null, retriedCsrf = false } = {}) {
    const base = scope === "admin" ? "/api/admin" : "/api/public";
    const method = String(options.method || "GET").toUpperCase();
    const headers = new Headers(options.headers || {});
    headers.set("X-Requested-With", "fetch");

    if (["POST", "PATCH", "PUT", "DELETE"].includes(method)) {
      const token = await ensureCsrfToken(scope, false);
      if (token) headers.set("X-CSRF-Token", token);
    }

    const res = await fetch(`${window.location.origin}${base}${path}`, {
      credentials: "same-origin",
      ...options,
      method,
      headers,
    });
    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      if (res.status === 403 && data.csrf_invalid && !retriedCsrf) {
        await ensureCsrfToken(scope, true);
        return apiFetch(scope, path, options, { onSessionExpired, retriedCsrf: true });
      }
      if (typeof onSessionExpired === "function" && (res.status === 401 || (scope === "public" && res.status === 403))) {
        onSessionExpired(data.message || "Your session expired. Please sign in again.");
      }
      const message = res.status >= 500
        ? "Something went wrong on the server. Please try again shortly."
        : (data.message || data.error || `Request failed (${res.status})`);
      const err = new Error(message);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function openHelpModal() {
    $("#help-modal-body").innerHTML = `
      <ol class="help-steps-list">
        <li>
          <span class="help-step-num" aria-hidden="true">01</span>
          <span><strong>Check Found Items or File a Loss Report:</strong> Filter turned-in items across Black Thorne Academy campus zones, or submit a Lost Report for automatic match alerts.</span>
        </li>
        <li>
          <span class="help-step-num" aria-hidden="true">02</span>
          <span><strong>Verify Ownership Privately:</strong> Answer structured ownership questions or attach receipts and older photos so Office of Student Services staff can confirm your claim.</span>
        </li>
        <li>
          <span class="help-step-num" aria-hidden="true">03</span>
          <span><strong>Collect on Campus:</strong> Once approved, visit ${esc(CAMPUS_OFFICE.desk)} (${esc(CAMPUS_OFFICE.building)}, ${esc(CAMPUS_OFFICE.hours)}). ${esc(CAMPUS_OFFICE.pickupRule)}</span>
        </li>
      </ol>
      <div class="privacy-note help-finder-note">
        ${iconSvg("pin", "icon-sm")}
        <span><strong>Found someone else&rsquo;s item?</strong> Bring found belongings directly to ${esc(CAMPUS_OFFICE.desk)} (${esc(CAMPUS_OFFICE.hours)}) so staff can log them and contact the owner.</span>
      </div>
      <div class="privacy-note">
        ${iconSvg("shield", "icon-sm")}
        <span>Student ID photos uploaded during registration are permanently purged from storage after account verification or claim handling concludes.</span>
      </div>
    `;
    $("#help-modal").showModal();
  }

  function renderGalleryHtml(images, { captionPrefix = "Evidence photo", altFallback = "Evidence photo", imgClass = "", showHint = false } = {}) {
    if (!Array.isArray(images) || !images.length) return "";
    const total = images.length;
    const thumbs = images.map((img, idx) => {
      const url = typeof img === "string" ? img : img?.url;
      if (!url) return "";
      const caption = total > 1 ? `${captionPrefix} (${idx + 1} of ${total})` : captionPrefix;
      const alt = (typeof img === "object" && img?.alt) ? img.alt : `${altFallback}${total > 1 ? ` ${idx + 1}` : ""}`;
      const clsAttr = imgClass ? ` class="${esc(imgClass)}"` : "";
      const thumbUrl = url.startsWith("/api/") ? `${url}${url.includes("?") ? "&" : "?"}thumb=1` : url;
      return `
        <button class="gallery-thumb" type="button" data-lightbox-src="${esc(url)}" data-lightbox-caption="${esc(caption)}" data-lightbox-alt="${esc(alt)}" aria-label="View full-resolution ${esc(caption)}">
          <img${clsAttr} src="${esc(thumbUrl)}" alt="${esc(alt)}" loading="lazy" decoding="async">
          <span class="gallery-zoom-badge" aria-hidden="true">${iconSvg("zoom-in", "icon-xs")}<span>Full size</span></span>
        </button>`;
    }).join("");
    if (!thumbs) return "";
    const hint = showHint ? `<p class="gallery-hint">Click any photo to inspect full-resolution original evidence (1:1 pixels).</p>` : "";
    return `<div class="gallery">${thumbs}</div>${hint}`;
  }

  function updateLightboxZoomUi() {
    const canvas = $("#lightbox-canvas");
    const zoomBtn = $("#lightbox-zoom-btn");
    if (!canvas || !zoomBtn) return;
    canvas.classList.toggle("is-actual-size", lightboxState.actualSize);
    zoomBtn.setAttribute("aria-pressed", lightboxState.actualSize ? "true" : "false");
    zoomBtn.innerHTML = lightboxState.actualSize
      ? `${iconSvg("zoom-out", "icon-xs")}<span>Fit to Screen</span>`
      : `${iconSvg("zoom-in", "icon-xs")}<span>Actual Size (1:1)</span>`;
    if (lightboxState.actualSize) {
      canvas.scrollTop = 0;
      canvas.scrollLeft = 0;
    }
  }

  function getOrCreateLightboxImg() {
    const canvas = $("#lightbox-canvas");
    if (!canvas) return null;
    let img = $("#lightbox-img");
    if (!img) {
      img = document.createElement("img");
      img.id = "lightbox-img";
      img.className = "lightbox-img";
      img.decoding = "sync";

      img.addEventListener("load", () => {
        const total = lightboxState.items.length;
        const countSuffix = total > 1 ? ` · Photo ${lightboxState.index + 1} of ${total}` : "";
        if (img.naturalWidth > 0) {
          $("#lightbox-meta").textContent = `${img.naturalWidth} × ${img.naturalHeight} px · Original full resolution${countSuffix}`;
        }
      });

      img.addEventListener("error", () => {
        $("#lightbox-meta").textContent = "Unable to load full-resolution image.";
      });

      img.addEventListener("click", () => {
        lightboxState.actualSize = !lightboxState.actualSize;
        updateLightboxZoomUi();
      });

      canvas.appendChild(img);
    }
    return img;
  }

  function renderLightboxSlide() {
    const item = lightboxState.items[lightboxState.index];
    if (!item) return;

    const img = getOrCreateLightboxImg();
    if (!img) return;
    const titleEl = $("#lightbox-title");
    const metaEl = $("#lightbox-meta");
    const captionEl = $("#lightbox-caption");
    const rawLink = $("#lightbox-open-raw");
    const prevBtn = $("#lightbox-prev-btn");
    const nextBtn = $("#lightbox-next-btn");

    const total = lightboxState.items.length;
    const countSuffix = total > 1 ? ` · Photo ${lightboxState.index + 1} of ${total}` : "";

    lightboxState.actualSize = false;
    updateLightboxZoomUi();

    titleEl.textContent = item.title || item.caption || "Evidence Photo";
    captionEl.textContent = item.caption || item.alt || "Original uploaded evidence";
    metaEl.textContent = `Loading full-resolution image…${countSuffix}`;
    rawLink.href = item.src;

    prevBtn.classList.toggle("hidden", total <= 1);
    nextBtn.classList.toggle("hidden", total <= 1);

    img.alt = item.alt || item.caption || "Full-resolution evidence photo";
    img.src = item.src;

    if (img.complete && img.naturalWidth > 0) {
      metaEl.textContent = `${img.naturalWidth} × ${img.naturalHeight} px · Original full resolution${countSuffix}`;
    }
  }

  function openImageLightbox(items, startIndex = 0, { revokeUrls = [] } = {}) {
    const dialog = $("#image-lightbox");
    if (!dialog || !Array.isArray(items) || !items.length) return;

    lightboxState.revokeUrls.forEach((u) => {
      try { URL.revokeObjectURL(u); } catch {}
    });
    lightboxState.items = items;
    lightboxState.index = Math.max(0, Math.min(startIndex, items.length - 1));
    lightboxState.actualSize = false;
    lightboxState.revokeUrls = Array.isArray(revokeUrls) ? [...revokeUrls] : [];

    renderLightboxSlide();
    if (!dialog.open) {
      dialog.showModal();
    }
  }

  function stepLightbox(delta) {
    if (lightboxState.items.length <= 1) return;
    const total = lightboxState.items.length;
    lightboxState.index = (lightboxState.index + delta + total) % total;
    renderLightboxSlide();
  }

  function wireLightbox() {
    const dialog = $("#image-lightbox");
    const zoomBtn = $("#lightbox-zoom-btn");
    const prevBtn = $("#lightbox-prev-btn");
    const nextBtn = $("#lightbox-next-btn");
    if (!dialog) return;

    zoomBtn?.addEventListener("click", () => {
      lightboxState.actualSize = !lightboxState.actualSize;
      updateLightboxZoomUi();
    });

    prevBtn?.addEventListener("click", () => stepLightbox(-1));
    nextBtn?.addEventListener("click", () => stepLightbox(1));

    dialog.addEventListener("close", () => {
      lightboxState.actualSize = false;
      updateLightboxZoomUi();
      $("#lightbox-img")?.remove();
      lightboxState.revokeUrls.forEach((u) => {
        try { URL.revokeObjectURL(u); } catch {}
      });
      lightboxState.revokeUrls = [];
    });

    document.addEventListener("click", (e) => {
      const trigger = e.target.closest("[data-lightbox-src]");
      if (!trigger) return;
      e.preventDefault();

      const gallery = trigger.closest(".gallery");
      const triggers = gallery ? $$("[data-lightbox-src]", gallery) : [trigger];
      const items = triggers.map((el) => ({
        src: el.dataset.lightboxSrc,
        caption: el.dataset.lightboxCaption || el.dataset.lightboxAlt || "Evidence photo",
        alt: el.dataset.lightboxAlt || el.dataset.lightboxCaption || "Evidence photo",
      })).filter((it) => it.src);

      const startIndex = Math.max(0, triggers.indexOf(trigger));
      openImageLightbox(items, startIndex);
    });

    window.addEventListener("keydown", (e) => {
      if (!dialog.open) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepLightbox(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        stepLightbox(1);
      } else if (e.key === "z" || e.key === "Z") {
        e.preventDefault();
        lightboxState.actualSize = !lightboxState.actualSize;
        updateLightboxZoomUi();
      }
    });
  }

  wireConfirmModal();
  wireLightbox();

  window.BTASpot = {
    CAMPUS_OFFICE,
    ROLE_LABELS,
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
    formatRole,
    manilaNowParts,
    formatHumanDate,
    formatHumanTimestamp,
    formatRelativeTime,
    classifyLocationZone,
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
    openHelpModal,
    renderGalleryHtml,
    openImageLightbox,
  };
})();
