/**
 * Touch-friendly calendar for every input[type=date].
 * Native browser pickers have no OK — this one commits only when OK is pressed.
 */
const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const STATE = {
  rooted: false,
  panel: null,
  target: null,
  viewYear: 0,
  viewMonth: 0, // 0-11
  selected: "", // YYYY-MM-DD
  titleEl: null,
  gridEl: null,
};

function pad2(n) {
  return String(n).padStart(2, "0");
}

function toIso(y, m, d) {
  return `${y}-${pad2(m + 1)}-${pad2(d)}`;
}

function parseIso(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || "").trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo || dt.getUTCDate() !== d) return null;
  return { y, m: mo, d };
}

function todayIso() {
  const now = new Date();
  return toIso(now.getFullYear(), now.getMonth(), now.getDate());
}

function isDateInput(el) {
  if (!el || el.disabled) return false;
  if (el.getAttribute?.("hidden") != null || el.hidden) return false;
  if (el.closest?.("[data-date-picker='off']")) return false;
  return String(el.tagName || "").toLowerCase() === "input" && String(el.type || "").toLowerCase() === "date";
}

function ensureCss() {
  if (document.querySelector('link[href*="date-picker.css"]')) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "/date-picker.css?v=ok-date-1";
  document.head.appendChild(link);
}

function ensureDom() {
  if (STATE.panel) return;
  ensureCss();
  const panel = document.createElement("div");
  panel.id = "gtct-date-picker";
  panel.className = "gtct-date-picker";
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-label", "Choose date");
  panel.innerHTML = `
    <div class="gtct-dp-head">
      <button type="button" class="gtct-dp-nav" data-dp-act="prev" aria-label="Previous month">‹</button>
      <strong class="gtct-dp-title" data-dp-title>Month</strong>
      <button type="button" class="gtct-dp-nav" data-dp-act="next" aria-label="Next month">›</button>
    </div>
    <div class="gtct-dp-weekdays" aria-hidden="true">${WEEKDAYS.map((d) => `<span>${d}</span>`).join("")}</div>
    <div class="gtct-dp-grid" data-dp-grid></div>
    <div class="gtct-dp-actions">
      <button type="button" class="gtct-dp-btn ghost" data-dp-act="today">Today</button>
      <button type="button" class="gtct-dp-btn ghost" data-dp-act="cancel">Cancel</button>
      <button type="button" class="gtct-dp-btn primary" data-dp-act="ok">OK</button>
    </div>
  `;
  if (typeof panel.showPopover === "function") panel.popover = "manual";
  document.body.appendChild(panel);
  STATE.panel = panel;
  STATE.titleEl = panel.querySelector("[data-dp-title]");
  STATE.gridEl = panel.querySelector("[data-dp-grid]");

  panel.addEventListener("pointerdown", (event) => {
    // Keep the opener from blurring / reopening while tapping inside.
    if (event.target.closest("button")) event.preventDefault();
  });
  panel.addEventListener("click", (event) => {
    const actBtn = event.target.closest("[data-dp-act]");
    if (actBtn) {
      event.preventDefault();
      const act = actBtn.getAttribute("data-dp-act");
      if (act === "prev") {
        shiftMonth(-1);
        return;
      }
      if (act === "next") {
        shiftMonth(1);
        return;
      }
      if (act === "today") {
        STATE.selected = todayIso();
        const parsed = parseIso(STATE.selected);
        if (parsed) {
          STATE.viewYear = parsed.y;
          STATE.viewMonth = parsed.m;
        }
        renderGrid();
        return;
      }
      if (act === "cancel") {
        closePicker();
        return;
      }
      if (act === "ok") {
        commitOk();
        return;
      }
    }
    const dayBtn = event.target.closest("button[data-dp-day]");
    if (dayBtn) {
      event.preventDefault();
      STATE.selected = dayBtn.getAttribute("data-dp-day") || "";
      renderGrid();
    }
  });
}

function shiftMonth(delta) {
  let m = STATE.viewMonth + delta;
  let y = STATE.viewYear;
  while (m < 0) {
    m += 12;
    y -= 1;
  }
  while (m > 11) {
    m -= 12;
    y += 1;
  }
  STATE.viewMonth = m;
  STATE.viewYear = y;
  renderGrid();
}

function renderGrid() {
  if (!STATE.gridEl || !STATE.titleEl) return;
  STATE.titleEl.textContent = `${MONTHS[STATE.viewMonth]} ${STATE.viewYear}`;
  const firstDow = new Date(STATE.viewYear, STATE.viewMonth, 1).getDay();
  const daysInMonth = new Date(STATE.viewYear, STATE.viewMonth + 1, 0).getDate();
  const today = todayIso();
  const parts = [];
  for (let i = 0; i < firstDow; i += 1) {
    parts.push('<span class="gtct-dp-empty"></span>');
  }
  for (let d = 1; d <= daysInMonth; d += 1) {
    const iso = toIso(STATE.viewYear, STATE.viewMonth, d);
    const classes = ["gtct-dp-day"];
    if (iso === STATE.selected) classes.push("is-selected");
    if (iso === today) classes.push("is-today");
    parts.push(
      `<button type="button" class="${classes.join(" ")}" data-dp-day="${iso}" aria-label="${iso}"${
        iso === STATE.selected ? ' aria-pressed="true"' : ""
      }>${d}</button>`
    );
  }
  STATE.gridEl.innerHTML = parts.join("");
  const okBtn = STATE.panel?.querySelector('[data-dp-act="ok"]');
  if (okBtn) okBtn.disabled = !STATE.selected;
}

/**
 * A date field inside an open modal <dialog> (Open / Change shift, reports…):
 * put the calendar inside that dialog. Outside it the calendar sits under the
 * dialog's top layer and the page behind a modal dialog ignores taps, so no date
 * could be chosen. Elsewhere the calendar lives on <body> (as a popover when supported).
 */
function placePanelFor(anchor) {
  const panel = STATE.panel;
  if (!panel) return;
  const host = anchor?.closest?.("dialog[open]") || document.body;
  if (panel.parentElement === host) return;
  if (panel.matches?.(":popover-open") && typeof panel.hidePopover === "function") {
    try {
      panel.hidePopover();
    } catch {
      /* not open */
    }
  }
  host.appendChild(panel);
}

function usePopover(panel) {
  return panel.parentElement === document.body && panel.popover === "manual" && typeof panel.showPopover === "function";
}

function positionPanel(anchor) {
  const panel = STATE.panel;
  if (!panel || !anchor) return;
  placePanelFor(anchor);
  panel.style.position = "fixed";
  panel.style.left = "0";
  panel.style.top = "0";
  panel.style.visibility = "hidden";
  panel.hidden = false;
  if (usePopover(panel) && !panel.matches(":popover-open")) {
    try {
      panel.showPopover();
    } catch {
      /* already open */
    }
  }
  let rect = anchor.getBoundingClientRect();
  // Inside a dialog, "fixed" may be measured from the dialog box: correct for it.
  const host = panel.parentElement;
  let offX = 0;
  let offY = 0;
  if (host && host !== document.body) {
    panel.style.left = "0px";
    panel.style.top = "0px";
    const zero = panel.getBoundingClientRect();
    offX = zero.left;
    offY = zero.top;
  }
  const pad = 8;
  const pw = panel.offsetWidth || 300;
  const ph = panel.offsetHeight || 340;
  let left = rect.left;
  let top = rect.bottom + 6;
  if (left + pw > window.innerWidth - pad) left = Math.max(pad, window.innerWidth - pw - pad);
  if (left < pad) left = pad;
  if (top + ph > window.innerHeight - pad) {
    top = Math.max(pad, rect.top - ph - 6);
  }
  panel.style.left = `${Math.round(left - offX)}px`;
  panel.style.top = `${Math.round(top - offY)}px`;
  panel.style.visibility = "";
}

function openPicker(input) {
  if (!isDateInput(input)) return;
  ensureDom();
  STATE.target = input;
  const parsed = parseIso(input.value) || parseIso(todayIso());
  STATE.selected = input.value && parseIso(input.value) ? input.value : "";
  STATE.viewYear = parsed.y;
  STATE.viewMonth = parsed.m;
  renderGrid();
  positionPanel(input);
  document.documentElement.classList.add("gtct-date-picker-open");
}

function closePicker() {
  const panel = STATE.panel;
  if (panel) {
    if (panel.popover === "manual" && typeof panel.hidePopover === "function" && panel.matches(":popover-open")) {
      try {
        panel.hidePopover();
      } catch {
        /* ignore */
      }
    }
    panel.hidden = true;
  }
  STATE.target = null;
  document.documentElement.classList.remove("gtct-date-picker-open");
}

function commitOk() {
  const input = STATE.target;
  const value = STATE.selected;
  if (!input || !value) return;
  const prev = input.value;
  input.value = value;
  if (prev !== value) {
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }
  closePicker();
}

function blockNativeDateUi(event) {
  const input = event.target?.closest?.("input[type='date']");
  if (!input || !isDateInput(input)) return false;
  event.preventDefault();
  event.stopPropagation();
  return input;
}

function onDocPointerDown(event) {
  const input = blockNativeDateUi(event);
  if (input) {
    if (STATE.target === input && STATE.panel && !STATE.panel.hidden) return;
    openPicker(input);
    return;
  }
  if (STATE.panel && !STATE.panel.hidden && !event.target.closest?.("#gtct-date-picker")) {
    closePicker();
  }
}

function onDocClick(event) {
  // Some engines still try to open the native picker on click after pointerdown.
  blockNativeDateUi(event);
}

function onKeyDown(event) {
  if (event.key === "Escape" && STATE.panel && !STATE.panel.hidden) {
    event.preventDefault();
    closePicker();
    return;
  }
  const input = event.target;
  if (!isDateInput(input)) return;
  if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
    event.preventDefault();
    openPicker(input);
  }
}

function onFocusIn(event) {
  const input = event.target;
  if (!isDateInput(input)) return;
  // Keyboard / accessibility focus should also get the custom picker.
  window.setTimeout(() => {
    if (document.activeElement === input) openPicker(input);
  }, 0);
}

function onResize() {
  if (STATE.target && STATE.panel && !STATE.panel.hidden) positionPanel(STATE.target);
}

export function initDatePicker() {
  if (STATE.rooted) return { open: openPicker, close: closePicker };
  STATE.rooted = true;
  ensureCss();
  document.addEventListener("pointerdown", onDocPointerDown, true);
  document.addEventListener("click", onDocClick, true);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("focusin", onFocusIn, true);
  window.addEventListener("resize", onResize);
  window.addEventListener("orientationchange", onResize);
  return { open: openPicker, close: closePicker };
}

export default { initDatePicker };
