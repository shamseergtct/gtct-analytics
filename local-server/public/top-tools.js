/*
 * Same top bar on every staff page as on Sales: Shift, Caller, Unpaid, Print jobs
 * (+ UP/DOWN from scroll-nav.js, Sales/Orders/Prep, Menu, name from the page).
 * One line only: on narrower screens Shift / Caller / Unpaid move into Menu,
 * while Print, UP/DOWN and Menu stay on screen.
 * Shift / Unpaid / Print open Sales with that panel already open.
 */
(() => {
  "use strict";
  const SKIP = ["/setup.html", "/recovery.html", "/monitor.html", "/pair.html", "/delivery-pool.html"];
  if (SKIP.includes(location.pathname)) return;
  // Sales already has its own Shift / Caller / Unpaid / Print: only same sizes + fit there.
  const IS_SALES = location.pathname === "/" || location.pathname === "/index.html";

  const PRINTER_SVG =
    '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M6 9V3h12v6h2a2 2 0 0 1 2 2v6h-4v4H6v-4H2v-6a2 2 0 0 1 2-2h2zm2-4v4h8V5H8zm8 14v-4H8v4h8zM6 13h2v2H6v-2z"/></svg>';
  let me = null;
  let tools = null;
  let quick = null;

  async function getJson(path) {
    try {
      const res = await fetch(path, { credentials: "include", headers: { Accept: "application/json" } });
      if (!res.ok) return { ok: false, status: res.status, json: null };
      return { ok: true, status: res.status, json: await res.json() };
    } catch {
      return { ok: false, status: 0, json: null };
    }
  }

  const has = (perm) => Boolean(me?.staff && (me.permissions || []).includes(perm));
  const isAdmin = () => me?.role === "admin";

  function el(tag, cls, html) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }

  const SEARCH_SVG =
    '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M10 2a8 8 0 0 1 6.32 12.9l5.39 5.4-1.42 1.4-5.39-5.38A8 8 0 1 1 10 2zm0 2a6 6 0 1 0 0 12 6 6 0 0 0 0-12z"/></svg>';

  /** Find order: one search for any order (token / invoice / customer / building). F2 opens it. */
  function openFind() {
    import("/quickFind.js?v=sb4")
      .then((m) => m.openQuickFind())
      .catch(() => window.alert("Find order could not load. Refresh the page."));
  }
  function findButton() {
    const b = el("button", "caller-id-btn tt-find", `${SEARCH_SVG}<span class="tt-find-label">Find</span>`);
    b.type = "button";
    b.title = "Find order (F2)";
    b.setAttribute("aria-label", "Find order");
    b.addEventListener("click", openFind);
    return b;
  }
  let findKeyBound = false;
  function bindFindKey() {
    if (findKeyBound) return;
    findKeyBound = true;
    document.addEventListener("keydown", (e) => {
      if (e.key === "F2") {
        e.preventDefault();
        openFind();
      }
    });
    bindBarcodeScanner();
  }

  /**
   * Barcode scanner (keyboard mode): digits arrive a few ms apart and end with
   * Enter. A person typing is much slower, so only a fast burst counts. The
   * scanned digits are taken back out of whatever box had the cursor.
   */
  function bindBarcodeScanner() {
    const GAP_MS = 45; // scanners type ~5–20 ms per key; people 100 ms+
    let buf = "";
    let lastAt = 0;
    let target = null;
    let before = null;
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const now = performance.now();
        const gap = now - lastAt;
        lastAt = now;
        if (e.key === "Enter") {
          const code = buf;
          buf = "";
          if (/^\d{4,12}$/.test(code) && gap < GAP_MS * 3) {
            e.preventDefault();
            e.stopPropagation();
            // Take the scanned digits back out of the box that had the cursor.
            if (target && before != null && "value" in target && String(target.value).endsWith(code)) {
              target.value = before;
              target.dispatchEvent(new Event("input", { bubbles: true }));
            }
            import("/quickFind.js?v=sb4")
              .then((m) => m.openBillByCode(code))
              .catch(() => {});
          }
          return;
        }
        if (!/^\d$/.test(e.key)) {
          buf = "";
          return;
        }
        if (!buf || gap > GAP_MS) {
          // First digit of a possible scan: remember the box and its text before it.
          buf = "";
          target = document.activeElement;
          before = target && "value" in target ? String(target.value) : null;
        }
        buf += e.key;
      },
      true
    );
  }

  function buildTools() {
    tools = el("div", "tt-tools");
    tools.setAttribute("role", "group");
    tools.setAttribute("aria-label", "Shop tools");
    const canSales = isAdmin() || has("sales.orders.view") || has("sales.order.create");
    if (isAdmin() || has("sales.orders.view")) {
      tools.appendChild(findButton());
      bindFindKey();
    }
    if (canSales) {
      const shift = el("a", "shift-chip tt-shift tt-collapsible", '<span class="tt-shift-label">Shift</span>');
      shift.dataset.ttKey = "shift";
      shift.href = "/?shift=1";
      shift.title = "Business shift: open, change or close on Sales";
      tools.appendChild(shift);
      const caller = el("button", "caller-id-btn tt-caller tt-collapsible", "Caller");
      caller.dataset.ttKey = "caller";
      caller.type = "button";
      caller.title = "Look up a caller by number";
      caller.addEventListener("click", () => {
        if (window.GTCTCallerBar?.openManual) window.GTCTCallerBar.openManual();
        else location.href = "/";
      });
      tools.appendChild(caller);
    }
    if (isAdmin() || has("sales.payment.receive")) {
      const unpaid = el("a", "pending-payments-btn tt-unpaid tt-collapsible", 'Unpaid <span class="unpaid-count-badge tt-unpaid-count" hidden>0</span>');
      unpaid.dataset.ttKey = "unpaid";
      unpaid.href = "/?unpaid=1";
      unpaid.title = "Unpaid orders (opens on Sales)";
      tools.appendChild(unpaid);
    }
    const print = el("a", "print-jobs-btn tt-print", `${PRINTER_SVG}<span class="print-jobs-count tt-print-count" hidden>0</span>`);
    print.href = "/?printJobs=1";
    print.setAttribute("aria-label", "Print jobs");
    print.title = "Print jobs (opens on Sales)";
    tools.appendChild(print);
    return tools;
  }

  /**
   * Menu dropdown: the same full list as Sales on every page, by the login's role (not by the page).
   * The page's own short list is kept (hidden) so its scripts can still find their links.
   */
  function ensureMenu(appNav) {
    let menu = appNav.querySelector("#settings-menu");
    if (!menu) {
      menu = el("details", "nav-pop tt-menu");
      menu.id = "settings-menu";
      menu.innerHTML = `<summary class="nav-menu-label-btn" aria-label="Menu" title="Menu">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M4 7h16v2H4V7zm0 4h16v2H4v-2zm0 4h16v2H4v-2z"/></svg>
          <span>Menu</span></summary>
        <div class="nav-dropdown" role="menu"></div>`;
      const account = appNav.querySelector("#account-menu");
      if (account) appNav.insertBefore(menu, account);
      else appNav.appendChild(menu);
    }
    const dropdown = menu.querySelector(".nav-dropdown");
    if (dropdown && !dropdown.querySelector(".tt-full-menu")) {
      const old = el("div", "tt-page-menu");
      old.hidden = true;
      while (dropdown.firstChild) old.appendChild(dropdown.firstChild);
      const full = el("div", "tt-full-menu");
      const staffRole = Boolean(me?.staff && ["admin", "cashier"].includes(me?.role));
      const canCash = staffRole && has("sales.payment.receive");
      const canCommission = isAdmin() && has("staff.manage");
      const links = [
        ["Setup", null, true],
        ["Menu Setup", "/menu.html", isAdmin()],
        ["Shop Settings", "/shop-settings.html", isAdmin()],
        ["Printer Settings", "/settings.html", isAdmin()],
        ["Reports", "/reports.html", isAdmin() || has("sales.orders.view") || has("sales.payment.receive")],
        ["Customers", "/customers.html", isAdmin() || has("customers.manage")],
        ["Receipts", "/receipts.html", canCash],
        ["User Management", "/users.html", has("staff.manage")],
        ["Terminals", "/terminals.html", has("staff.manage")],
        ["Delivery", null, canCash || canCommission],
        ["Rider Cash", "/delivery-cash.html", canCash],
        ["Commission Setup", "/delivery-commission.html", canCommission],
        ["Commission Reports · soon", "", canCash || canCommission],
        ["Office", null, staffRole],
        ["📄 Send document", "/?sendDocument=1", staffRole],
        ["💵 Transactions", "/?money=1", staffRole && isAdmin()],
      ];
      for (const [label, href, show] of links) {
        if (!show) continue;
        if (href === null) full.appendChild(el("p", "nav-dropdown-heading", label));
        else if (href === "") {
          const soon = el("span", "nav-dropdown-muted", label);
          soon.setAttribute("aria-disabled", "true");
          full.appendChild(soon);
        } else {
          const a = el("a", "nav-dropdown-link", label);
          a.href = href;
          if (location.pathname === href) a.setAttribute("aria-current", "page");
          full.appendChild(a);
        }
      }
      // Drop a heading with nothing under it.
      for (const h of [...full.querySelectorAll(".nav-dropdown-heading")]) {
        const next = h.nextElementSibling;
        if (!next || next.classList.contains("nav-dropdown-heading")) h.remove();
      }
      dropdown.appendChild(full);
      dropdown.appendChild(old);
      menu.hidden = !full.querySelector("a");
    }
    if (dropdown && tools && !menu.hidden) addQuickLinks(dropdown);
  }

  /** Shift / Caller / Unpaid inside Menu: shown only when the bar is too narrow for them. */
  function addQuickLinks(dropdown) {
    quick = el("div", "tt-quick");
    quick.appendChild(el("p", "nav-dropdown-heading", "Shop"));
    for (const chip of tools.querySelectorAll(".tt-collapsible")) {
      const item = el(chip.tagName === "A" ? "a" : "button", "nav-dropdown-link tt-quick-link");
      if (chip.tagName === "A") item.href = chip.getAttribute("href");
      else {
        item.type = "button";
        item.addEventListener("click", (event) => {
          event.preventDefault();
          dropdown.closest("details")?.removeAttribute("open");
          if (chip.tagName === "DETAILS") {
            // Sales shift menu: show it for this use even while the bar is compact.
            chip.classList.add("tt-force-show");
            chip.open = true;
            chip.addEventListener("toggle", function off() {
              if (!chip.open) {
                chip.classList.remove("tt-force-show");
                chip.removeEventListener("toggle", off);
              }
            });
          } else chip.click();
        });
      }
      item.dataset.mirror = chip.dataset.ttKey || "";
      quick.appendChild(item);
    }
    syncQuick();
    if (quick.querySelectorAll(".tt-quick-link").length) dropdown.prepend(quick);
  }

  /** Sales / Orders / Prep on every page (only the ones this user may open). */
  function ensureFloorLinks(appNav) {
    const primary = appNav.querySelector(".nav-primary");
    if (!primary) return;
    const want = [
      ["Sales", "/", true],
      ["Orders", "/orders.html", isAdmin() || has("sales.orders.view")],
      ["Prep", "/prep.html", isAdmin() || has("prep.station.work")],
    ];
    const hrefOf = (a) => new URL(a.getAttribute("href") || "", location.origin).pathname;
    const existing = [...primary.querySelectorAll("a.nav-link")];
    want.forEach(([label, href, allowed], index) => {
      let link = existing.find((a) => hrefOf(a) === href || (href === "/" && hrefOf(a) === "/index.html"));
      if (!link && allowed) {
        link = el("a", "nav-link", label);
        link.href = href;
        const next = primary.children[index] || null;
        primary.insertBefore(link, next);
      }
      if (link && allowed) link.hidden = false;
      if (link && location.pathname === href) link.setAttribute("aria-current", "page");
    });
  }

  /* ---------- Open in new window (PC only) ----------
   * A row at the top of Menu: Sales / Orders / Reports / Prep each open in their own window
   * (right half of the screen), so a report can stay open while selling or checking orders.
   * Clicking again brings the same window to the front instead of opening another one.
   */
  const SINGLE_SCREEN = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  const WINDOW_PAGES = [
    ["Sales", "/", "sales"],
    ["Orders", "/orders.html", "orders"],
    ["Reports", "/reports.html", "reports"],
    ["Prep", "/prep.html", "prep"],
  ];

  function pageAllowed(key) {
    if (me) {
      if (key === "sales") return true;
      if (key === "orders") return isAdmin() || has("sales.orders.view");
      if (key === "reports") return isAdmin() || has("sales.orders.view") || has("sales.payment.receive");
      if (key === "prep") return isAdmin() || has("prep.station.work");
      return false;
    }
    // Sales page: the page shows the links this login may open.
    const ids = { sales: null, orders: "orders-link", reports: "reports-link", prep: "prep-link" };
    if (!ids[key]) return true;
    const link = document.getElementById(ids[key]);
    return Boolean(link && !link.hidden);
  }

  function openPageWindow(href, key) {
    const w = Math.max(900, Math.round((screen.availWidth || 1600) / 2));
    const h = screen.availHeight || 900;
    const left = Math.max(0, (screen.availWidth || w * 2) - w) + (screen.availLeft || 0);
    const top = screen.availTop || 0;
    const win = window.open(href, `gtct-${key}`, `popup=yes,width=${w},height=${h},left=${left},top=${top}`);
    if (win) {
      try { win.focus(); } catch { /* ignore */ }
    } else {
      window.open(href, "_blank"); // pop-ups blocked: a new tab instead
    }
  }

  function addWindowLinks(dropdown) {
    if (SINGLE_SCREEN || !dropdown || dropdown.querySelector(".tt-windows")) return;
    const box = el("div", "tt-windows");
    box.appendChild(el("p", "nav-dropdown-heading", "Open in new window"));
    const row = el("div", "tt-window-row");
    box.appendChild(row);
    const paint = () => {
      row.replaceChildren();
      for (const [label, href, key] of WINDOW_PAGES) {
        if (!pageAllowed(key)) continue;
        const b = el("button", "tt-window-btn", `<span aria-hidden="true">⧉</span> ${label}`);
        b.type = "button";
        b.title = `Open ${label} in a new window`;
        b.addEventListener("click", (event) => {
          event.preventDefault();
          dropdown.closest("details")?.removeAttribute("open");
          openPageWindow(href, key);
        });
        row.appendChild(b);
      }
      box.hidden = !row.children.length;
    };
    paint();
    dropdown.prepend(box);
    // Links for this login appear after the page signs in: check again whenever Menu opens.
    dropdown.closest("details")?.addEventListener("toggle", (e) => {
      if (e.target.open) paint();
    });
  }

  function syncQuick() {
    if (!quick) return;
    for (const item of quick.querySelectorAll(".tt-quick-link")) {
      const chip = tools.querySelector(`[data-tt-key="${item.dataset.mirror}"]`);
      if (!chip) continue;
      const label = chip.tagName === "DETAILS" ? chip.querySelector("summary") : chip;
      // Only write when changed: Sales watches its header for changes.
      const text = (label?.textContent || "").replace(/\s+/g, " ").trim();
      if (item.textContent !== text) item.textContent = text;
      if (item.hidden !== chip.hidden) item.hidden = chip.hidden;
    }
  }

  async function refreshShift() {
    const chip = tools?.querySelector(".tt-shift");
    if (!chip) return;
    const res = await getJson("/v1/business-shift");
    const label = chip.querySelector(".tt-shift-label");
    const active = res.json?.active || null;
    chip.classList.remove("is-stale");
    if (!res.ok) label.textContent = "Shift · —";
    else if (!active) label.textContent = "No shift";
    else {
      const start = new Date(`${active.businessDate}T00:00:00`);
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const days = Number.isFinite(start.getTime()) ? Math.round((today - start) / 86400000) : 0;
      label.textContent = days >= 1
        ? `Shift · ${active.businessDate} · open ${days} day${days === 1 ? "" : "s"}`
        : `Shift · ${active.businessDate}`;
      if (days >= 1) chip.classList.add("is-stale");
    }
  }

  async function refreshCounts() {
    const unpaidBadge = tools?.querySelector(".tt-unpaid-count");
    if (unpaidBadge) {
      const res = await getJson("/v1/pending-payments");
      const list = res.json?.orders || res.json?.pending || res.json?.payments || [];
      const n = Array.isArray(list) ? list.length : Number(res.json?.count || 0);
      unpaidBadge.hidden = !n;
      unpaidBadge.textContent = String(n);
    }
    const printBadge = tools?.querySelector(".tt-print-count");
    if (printBadge) {
      const res = await getJson("/v1/print-jobs/alerts");
      const n = (res.json?.attention || []).length;
      printBadge.hidden = !n;
      printBadge.textContent = n > 9 ? "9+" : String(n);
      tools.querySelector(".tt-print")?.setAttribute("aria-label", n ? `Print jobs, ${n} need attention` : "Print jobs");
    }
    syncQuick();
  }

  function ensureScript(src, globalName) {
    if (window[globalName] || document.querySelector(`script[src^="${src.split("?")[0]}"]`)) return;
    const s = document.createElement("script");
    s.src = src;
    s.defer = true;
    document.head.appendChild(s);
  }

  /* ---------- One line: drop extras step by step until the bar fits ---------- */
  const FIT_LEVELS = ["tt-fit-1", "tt-fit-2", "tt-fit-3", "tt-fit-4", "tt-fit-5"];
  let header = null;
  let fitting = false;
  function barFits() {
    const actions = header.querySelector(".topbar-actions");
    if (!actions) return true;
    const a = actions.getBoundingClientRect();
    const lead = header.firstElementChild?.getBoundingClientRect();
    const edge = Math.min(window.innerWidth, document.documentElement.clientWidth) + 1;
    const roomRight = a.right <= edge && [...actions.children].every((child) => child.getBoundingClientRect().right <= edge);
    const noOverlap = !lead || lead === a || lead.right <= a.left + 1;
    // The title block must not be squeezed (its text running under the buttons).
    const leadEl = header.firstElementChild;
    const squeezed = [leadEl, ...(leadEl ? leadEl.querySelectorAll("h1, .page-nav, .topbar-brand, .brand-inline") : [])]
      .some((node) => node && node.scrollWidth > node.clientWidth + 1);
    // Every button must sit inside the bar, after the title.
    const leadRight = lead ? lead.right : 0;
    const crowded = [...actions.children].some((child) => {
      const r = child.getBoundingClientRect();
      return r.width > 0 && r.left < leadRight - 1;
    });
    return roomRight && noOverlap && !squeezed && !crowded && header.scrollWidth <= header.clientWidth + 1;
  }
  function fitBar() {
    if (!header || fitting) return;
    fitting = true;
    const root = document.documentElement;
    for (const c of FIT_LEVELS) root.classList.remove(c);
    for (const c of FIT_LEVELS) {
      if (barFits()) break;
      root.classList.add(c);
    }
    fitting = false;
  }
  let fitTimer = 0;
  function scheduleFit() {
    clearTimeout(fitTimer);
    fitTimer = setTimeout(fitBar, 60);
  }

  function addStyles() {
    document.documentElement.classList.add("has-top-tools");
    if (document.querySelector('link[href^="/top-tools.css"]')) return;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/top-tools.css?v=8";
    link.addEventListener("load", scheduleFit);
    document.head.appendChild(link);
  }

  /** Sales: same sizes, same one-line fit, Shift / Caller / Unpaid into Menu when narrow. */
  function startSales() {
    header = document.querySelector("#main-view header.topbar");
    if (!header) return;
    addStyles();
    // 🔔 Rider requests bell (Sales too).
    ensureScript("/rider-alert.js?v=12", "GTCTRiderAlert");
    ensureScript("/ledger-alert.js?v=1", "GTCTLedgerAlert");
    tools = header.querySelector(".topbar-actions");
    const marks = [["#shift-menu", "shift"], ["#caller-id-btn", "caller"], ["#pending-payments-btn", "unpaid"]];
    for (const [sel, key] of marks) {
      const node = header.querySelector(sel);
      if (!node) continue;
      node.classList.add("tt-collapsible");
      node.dataset.ttKey = key;
    }
    if (tools && !tools.querySelector(".tt-find")) {
      const first = tools.querySelector("#shift-menu, #caller-id-btn, #pending-payments-btn") || tools.firstElementChild;
      tools.insertBefore(findButton(), first);
      bindFindKey();
    }
    const dropdown = header.querySelector("#settings-menu .nav-dropdown");
    if (dropdown) addQuickLinks(dropdown);
    if (dropdown) addWindowLinks(dropdown);
    // Labels change (shift date, unpaid count): re-check the fit. Ignore our own Menu copies.
    new MutationObserver((records) => {
      if (records.every((r) => quick && quick.contains(r.target))) return;
      syncQuick();
      scheduleFit();
    }).observe(header, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
    window.addEventListener("resize", scheduleFit);
    scheduleFit();
  }

  async function start() {
    if (IS_SALES) {
      startSales();
      return;
    }
    const res = await getJson("/v1/session/me");
    if (!res.ok || !res.json?.authenticated) {
      setTimeout(start, 5000); // page sign-in screen: try again after login
      return;
    }
    me = res.json;
    const actions = document.querySelector("header.topbar .topbar-actions");
    const appNav = actions?.querySelector("#app-nav, .app-nav");
    if (!actions || !appNav || actions.querySelector(".tt-tools")) return;
    header = actions.closest("header.topbar");
    addStyles();
    buildTools();
    const anchor = actions.querySelector("#scroll-nav") || actions.querySelector("#nav-menu-btn") || appNav;
    actions.insertBefore(tools, anchor);
    ensureMenu(appNav);
    ensureFloorLinks(appNav);
    addWindowLinks(appNav.querySelector("#settings-menu .nav-dropdown"));
    window.addEventListener("resize", scheduleFit);
    new MutationObserver((records) => {
      if (records.every((r) => quick && quick.contains(r.target))) return;
      scheduleFit();
    }).observe(header, { subtree: true, childList: true, characterData: true });
    scheduleFit();
    // Caller lookup and the print failure alert on every page.
    ensureScript("/caller-bar.js?v=4", "GTCTCallerBar");
    ensureScript("/print-alert.js?v=1", "GTCTPrintAlert");
    ensureScript("/rider-alert.js?v=12", "GTCTRiderAlert");
    ensureScript("/ledger-alert.js?v=1", "GTCTLedgerAlert");
    await refreshShift();
    await refreshCounts();
    setInterval(() => { if (!document.hidden) void refreshCounts(); }, 20000);
    setInterval(() => { if (!document.hidden) void refreshShift(); }, 60000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        void refreshShift();
        void refreshCounts();
      }
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => void start());
  else void start();
})();
