(() => {
  if (window.__gtctScrollNav) return;
  window.__gtctScrollNav = true;

  function isScrollable(el) {
    if (!el || el === document.body || el === document.documentElement) return false;
    const style = window.getComputedStyle(el);
    const oy = style.overflowY;
    if (oy !== "auto" && oy !== "scroll" && oy !== "overlay") return false;
    return el.scrollHeight > el.clientHeight + 8;
  }

  function preferredTargets() {
    return [
      document.querySelector(".menu-grid"),
      document.querySelector(".prep-board"),
      document.querySelector(".prep-column-new"),
      document.querySelector(".prep-column-preparing"),
      document.querySelector(".prep-lanes"),
      document.querySelector(".prep-columns"),
      document.querySelector(".orders-board"),
      document.querySelector(".cart-lines"),
      document.querySelector("main"),
      document.querySelector("#main-view"),
      document.scrollingElement,
    ].filter(Boolean);
  }

  function deepestScrollable(root) {
    let best = null;
    let bestArea = 0;
    const walk = (node) => {
      if (!(node instanceof Element)) return;
      if (isScrollable(node)) {
        const area = node.clientWidth * node.clientHeight;
        if (area > bestArea) {
          best = node;
          bestArea = area;
        }
      }
      for (const child of node.children) walk(child);
    };
    walk(root);
    return best;
  }

  function scrollTarget() {
    for (const el of preferredTargets()) {
      if (el === document.scrollingElement) continue;
      if (isScrollable(el)) return el;
      const nested = deepestScrollable(el);
      if (nested) return nested;
    }
    const page = document.scrollingElement || document.documentElement;
    if (page.scrollHeight > page.clientHeight + 8) return page;
    return deepestScrollable(document.body) || page;
  }

  function step() {
    return Math.max(180, Math.floor(window.innerHeight * 0.75));
  }

  /** Visible band of the scroll area (below a sticky page header for the whole page). */
  function viewBand(target) {
    const isPage = target === document.scrollingElement || target === document.documentElement || target === document.body;
    if (!isPage) {
      const r = target.getBoundingClientRect();
      const top = r.top + target.clientTop;
      return { top, bottom: top + target.clientHeight, left: r.left + target.clientLeft, right: r.left + target.clientLeft + target.clientWidth };
    }
    let top = 0;
    for (const el of document.querySelectorAll("header.topbar, .test-mode-banner")) {
      const st = getComputedStyle(el);
      if (st.position === "sticky" || st.position === "fixed") top = Math.max(top, el.getBoundingClientRect().bottom);
    }
    return { top, bottom: window.innerHeight, left: 0, right: document.documentElement.clientWidth };
  }

  /** The card / row under a point: the largest block inside the scroll area that is still shorter than the view. */
  function itemAt(target, x, y, band) {
    const maxH = (band.bottom - band.top) * 0.85;
    for (const hit of document.elementsFromPoint(x, y)) {
      if (!target.contains(hit) || hit === target) continue;
      let item = null;
      for (let node = hit; node && node !== target; node = node.parentElement) {
        const h = node.getBoundingClientRect().height;
        if (h > maxH) break;
        if (h >= 24) item = node;
      }
      if (item) return item.getBoundingClientRect();
    }
    return null;
  }

  /**
   * Page by whole rows: Down puts the row that was cut at the bottom at the top;
   * Up puts the row that was cut at the top at the bottom. Nothing is skipped.
   */
  function rowDelta(target, dir) {
    const band = viewBand(target);
    const height = band.bottom - band.top;
    if (height < 80) return null;
    const xs = [0.12, 0.3, 0.5, 0.7, 0.88].map((f) => band.left + (band.right - band.left) * f);
    const pad = 6;
    let best = null;
    // Probe a little inside the edge too, in case the edge falls in the gap between rows.
    const probe = (x, ys) => {
      for (const y of ys) {
        const r = itemAt(target, x, y, band);
        if (r) return r;
      }
      return null;
    };
    for (const x of xs) {
      if (dir === "down") {
        const r = probe(x, [band.bottom - 3, band.bottom - 14, band.bottom - 28]);
        if (!r) continue;
        // Cut row → bring its top to the top. Fully shown row ending at the edge → start after it.
        const d = r.top < band.bottom - 3 && r.bottom > band.bottom - 1 ? r.top - band.top - pad : r.bottom - band.top;
        if (d > 40 && (best == null || d < best)) best = d;
      } else {
        const r = probe(x, [band.top + 3, band.top + 14, band.top + 28]);
        if (!r) continue;
        const d = r.top < band.top + 1 && r.bottom > band.top + 3 ? r.bottom - band.bottom + pad : r.top - band.bottom;
        if (d < -40 && (best == null || d > best)) best = d;
      }
    }
    if (best == null) return null;
    // Never jump more than one screen.
    return Math.max(-height, Math.min(height, best));
  }

  function go(dir) {
    const target = scrollTarget();
    const fallback = (() => {
      const band = viewBand(target);
      return Math.max(120, Math.floor((band.bottom - band.top) * 0.85));
    })();
    const delta = rowDelta(target, dir) ?? fallback * (dir === "up" ? -1 : 1);
    if (typeof target.scrollBy === "function") {
      target.scrollBy({ top: delta, behavior: "smooth" });
    } else {
      target.scrollTop += delta;
    }
  }

  function chevron(dir) {
    return dir === "up"
      ? '<svg class="scroll-nav-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M6.7 14.7a1 1 0 0 1 0-1.4l4.6-4.6a1 1 0 0 1 1.4 0l4.6 4.6a1 1 0 1 1-1.4 1.4L12 11.4l-3.9 3.3a1 1 0 0 1-1.4 0z"/></svg>'
      : '<svg class="scroll-nav-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M6.7 9.3a1 1 0 0 1 1.4 0L12 12.6l3.9-3.3a1 1 0 1 1 1.4 1.4l-4.6 4.6a1 1 0 0 1-1.4 0l-4.6-4.6a1 1 0 0 1 0-1.4z"/></svg>';
  }

  function mount() {
    if (document.getElementById("scroll-nav")) return;
    const nav = document.createElement("div");
    nav.id = "scroll-nav";
    nav.className = "scroll-nav";
    nav.setAttribute("role", "group");
    nav.setAttribute("aria-label", "Page scroll");
    nav.innerHTML = `
      <button type="button" class="scroll-nav-btn" data-scroll-dir="up" aria-label="Go up" title="Go up">
        ${chevron("up")}
        <span class="scroll-nav-label">Up</span>
      </button>
      <button type="button" class="scroll-nav-btn" data-scroll-dir="down" aria-label="Go down" title="Go down">
        ${chevron("down")}
        <span class="scroll-nav-label">Down</span>
      </button>
    `;
    nav.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-scroll-dir]");
      if (!btn) return;
      go(btn.getAttribute("data-scroll-dir"));
    });

    const actions = document.querySelector(".topbar-actions");
    if (actions) {
      nav.classList.add("scroll-nav--topbar");
      const before =
        actions.querySelector("#nav-menu-btn") ||
        actions.querySelector("#app-nav") ||
        actions.querySelector(".app-nav");
      if (before) actions.insertBefore(nav, before);
      else actions.appendChild(nav);
      return;
    }
    document.body.appendChild(nav);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount);
  } else {
    mount();
  }
})();
