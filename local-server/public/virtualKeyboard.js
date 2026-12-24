/**
 * On-screen QWERTY + numeric pad for POS touch entry.
 * Attaches to search/text/tel/decimal fields; keeps physical typing working.
 */
const LETTER_ROWS = [
  ["q", "w", "e", "r", "t", "y", "u", "i", "o", "p"],
  ["a", "s", "d", "f", "g", "h", "j", "k", "l"],
  ["z", "x", "c", "v", "b", "n", "m"],
];

/** Symbol keys beside the classic 3×3 number pad (ABC → 123). */
const SYMBOL_SIDE_ROWS = [
  ["+", "-", "#", "*"],
  ["/", "=", "%", "@"],
  ["&", "_", "(", ")"],
  ["!", "?", ",", "'"],
];

const STATE = {
  enabled: true,
  target: null,
  mode: "text",
  shift: false,
  caps: false,
  root: null,
  panel: null,
  keysHost: null,
  titleEl: null,
  savedInputMode: null,
  suppressFocusUntil: 0,
  // The keyboard opens only when staff tap a field, never when the app moves
  // focus by itself (e.g. after closing a dialog).
  lastTap: { el: null, at: 0 },
  // Value of the field when it was last "committed" (opened, or a change event sent).
  // Keys only send "input"; "change" goes once when staff leave the field or press Done,
  // like a real keyboard. A change on every key made screens re-draw and close the keyboard.
  commitValue: null,
};

function wasTapped(el) {
  return Boolean(el) && STATE.lastTap.el === el && Date.now() - STATE.lastTap.at < 1000;
}

function onPointerDown(event) {
  const el = event.target?.closest?.("input, textarea");
  if (!el || el.closest?.("#vk-panel")) return;
  STATE.lastTap = { el, at: Date.now() };
  // Tapping a field that already has focus does not fire focusin.
  if (STATE.enabled && document.activeElement === el && isEditableInput(el)) {
    window.setTimeout(() => showKeyboard(el), 0);
  }
}

function isEditableInput(el) {
  if (!el || el.disabled || el.readOnly) return false;
  if (el.closest?.("[data-vk='off']")) return false;
  const tag = String(el.tagName || "").toLowerCase();
  if (tag === "textarea") return true;
  if (tag !== "input") return false;
  const type = String(el.type || "text").toLowerCase();
  if (
    [
      "button",
      "submit",
      "reset",
      "checkbox",
      "radio",
      "file",
      "hidden",
      "image",
      "range",
      "color",
      "date",
      "time",
      "datetime-local",
      "month",
      "week",
    ].includes(type)
  ) {
    return false;
  }
  return true;
}

function detectMode(el) {
  const forced = String(el.getAttribute("data-vk") || "")
    .trim()
    .toLowerCase();
  if (forced === "text" || forced === "search" || forced === "password") return "text";
  if (forced === "number" || forced === "numeric") return "number";
  if (forced === "decimal") return "decimal";
  if (forced === "tel" || forced === "phone") return "tel";

  const type = String(el.type || "text").toLowerCase();
  const mode = String(el.getAttribute("inputmode") || "").toLowerCase();
  if (type === "tel" || mode === "tel") return "tel";
  if (mode === "decimal" || mode === "numeric" || type === "number") {
    return mode === "numeric" || type === "number" ? "number" : "decimal";
  }
  if (type === "password") return "text";
  if (type === "search" || mode === "search") return "text";
  return "text";
}

function modeTitle(mode) {
  if (mode === "tel") return "Phone pad";
  if (mode === "decimal") return "Number pad";
  if (mode === "number") return "Number pad";
  if (mode === "symbols") return "Symbols";
  return "Keyboard";
}

function dispatchInput(el) {
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Send one "change" when the value differs from the last committed value (like a real keyboard on leave). */
function commitChange(el) {
  if (!el || STATE.commitValue === null) return;
  const value = String(el.value ?? "");
  if (value === STATE.commitValue) return;
  STATE.commitValue = value;
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function onNativeChange(event) {
  // A real keyboard on the same PC already sent "change": do not send a second one.
  if (event.isTrusted && event.target === STATE.target) STATE.commitValue = String(event.target.value ?? "");
}

function insertText(el, text) {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? el.value.length;
  const value = String(el.value || "");
  const next = value.slice(0, start) + text + value.slice(end);
  const max = el.maxLength > 0 ? el.maxLength : null;
  if (max != null && next.length > max) return;
  el.value = next;
  const caret = start + text.length;
  try {
    el.setSelectionRange(caret, caret);
  } catch {
    /* some input types ignore selection */
  }
  dispatchInput(el);
}

function deleteBackward(el) {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? el.value.length;
  const value = String(el.value || "");
  if (start !== end) {
    el.value = value.slice(0, start) + value.slice(end);
    try {
      el.setSelectionRange(start, start);
    } catch {
      /* ignore */
    }
  } else if (start > 0) {
    el.value = value.slice(0, start - 1) + value.slice(start);
    try {
      el.setSelectionRange(start - 1, start - 1);
    } catch {
      /* ignore */
    }
  } else {
    return;
  }
  dispatchInput(el);
}

function clearValue(el) {
  el.value = "";
  try {
    el.setSelectionRange(0, 0);
  } catch {
    /* ignore */
  }
  dispatchInput(el);
}

function ensureDom() {
  if (STATE.panel) return;
  const panel = document.createElement("div");
  panel.id = "vk-panel";
  panel.className = "vk-panel";
  panel.hidden = true;
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", "On-screen keyboard");
  panel.innerHTML = `
    <strong class="vk-title" hidden>Keyboard</strong>
    <div class="vk-keys" data-vk-keys></div>
  `;
  if (typeof panel.showPopover === "function") panel.popover = "manual";
  document.body.appendChild(panel);
  STATE.panel = panel;
  STATE.keysHost = panel.querySelector("[data-vk-keys]");
  STATE.titleEl = panel.querySelector(".vk-title");

  panel.addEventListener("pointerdown", (event) => {
    // Keep focus on the input while tapping keys.
    if (event.target.closest("button")) event.preventDefault();
  });
  panel.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-vk-key], button[data-vk-act]");
    if (!btn) return;
    event.preventDefault();
    const act = btn.getAttribute("data-vk-act");
    if (act === "done" || btn.getAttribute("data-vk-key") === "done") {
      hideKeyboard({ blur: true });
      return;
    }
    if (act === "clear") {
      if (STATE.target) clearValue(STATE.target);
      return;
    }
    const key = btn.getAttribute("data-vk-key");
    if (!key || !STATE.target) return;
    handleKey(key);
  });
}

function escapeAttr(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeHtmlLabel(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function keyButton(label, key, extraClass = "") {
  const cls = extraClass ? `vk-key ${extraClass}` : "vk-key";
  return `<button type="button" class="${cls}" data-vk-key="${escapeAttr(key)}" aria-label="${escapeAttr(label)}">${escapeHtmlLabel(label)}</button>`;
}

function syncModeClass() {
  const panel = STATE.panel;
  if (!panel) return;
  panel.classList.remove(
    "vk-mode-text",
    "vk-mode-number",
    "vk-mode-decimal",
    "vk-mode-tel",
    "vk-mode-symbols"
  );
  // Symbols use the same full-width tray as the letter keyboard.
  const mode =
    STATE.mode === "symbols" || STATE.mode === "text" ? STATE.mode : STATE.mode;
  panel.classList.add(`vk-mode-${mode === "symbols" ? "symbols" : mode}`);
}

function renderKeys() {
  ensureDom();
  const host = STATE.keysHost;
  const mode = STATE.mode;
  STATE.titleEl.textContent = modeTitle(mode);
  syncModeClass();

  if (mode === "tel" || mode === "number" || mode === "decimal") {
    const showDot = mode === "decimal";
    const extra = mode === "tel" ? "+" : showDot ? "." : "";
    const extraKey = mode === "tel" ? "+" : ".";
    host.innerHTML = `
      <div class="vk-numpad">
        ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => keyButton(String(n), String(n))).join("")}
        ${
          extra
            ? keyButton(extra, extraKey, "vk-key-muted")
            : keyButton("ABC", "mode-text", "vk-key-action")
        }
        ${keyButton("0", "0")}
        ${keyButton("⌫", "backspace", "vk-key-action")}
      </div>
      <div class="vk-row vk-row-bottom">
        ${keyButton("ABC", "mode-text", "vk-key-action")}
        ${keyButton("Clear", "clear", "vk-key-action")}
        ${keyButton("Done", "done", "vk-key-done vk-key-wide")}
      </div>
    `;
    return;
  }

  if (mode === "symbols") {
    const symbolRows = SYMBOL_SIDE_ROWS.map(
      (row) =>
        `<div class="vk-symbol-side-row">${row
          .map((ch) => keyButton(ch, ch, "vk-key-muted"))
          .join("")}</div>`
    ).join("");
    host.innerHTML = `
      <div class="vk-split-pad" aria-label="Number pad and symbols">
        <div class="vk-numpad vk-numpad-main">
          ${[1, 2, 3, 4, 5, 6, 7, 8, 9]
            .map((n) => keyButton(String(n), String(n)))
            .join("")}
          ${keyButton(".", ".", "vk-key-muted")}
          ${keyButton("0", "0")}
          ${keyButton("⌫", "backspace", "vk-key-action")}
        </div>
        <div class="vk-symbol-side" aria-label="Symbols">
          ${symbolRows}
        </div>
      </div>
      <div class="vk-row vk-row-bottom">
        ${keyButton("ABC", "mode-text", "vk-key-action vk-key-wide")}
        ${keyButton("space", "space", "vk-key-space")}
        ${keyButton("Clear", "clear", "vk-key-action")}
        ${keyButton("Done", "done", "vk-key-done vk-key-wide")}
      </div>
    `;
    return;
  }

  const upper = STATE.shift || STATE.caps;
  const rows = LETTER_ROWS.map((row, index) => {
    const keys = row
      .map((ch) => {
        const label = upper ? ch.toUpperCase() : ch;
        return keyButton(label, ch);
      })
      .join("");
    if (index === 2) {
      return `<div class="vk-row vk-row-letters">${keyButton(
        STATE.caps ? "CAPS" : "⇧",
        "shift",
        `vk-key-action vk-key-shift${STATE.shift || STATE.caps ? " is-on" : ""}`
      )}${keys}${keyButton("⌫", "backspace", "vk-key-action")}</div>`;
    }
    return `<div class="vk-row vk-row-letters">${keys}</div>`;
  }).join("");

  const digits = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"]
    .map((d) => keyButton(d, d, "vk-key-digit"))
    .join("");
  host.innerHTML = `
    <div class="vk-row vk-row-digits">${digits}</div>
    ${rows}
    <div class="vk-row vk-row-bottom">
      ${keyButton("123", "mode-symbols", "vk-key-action vk-key-wide")}
      ${keyButton("@", "@", "vk-key-muted")}
      ${keyButton("space", "space", "vk-key-space")}
      ${keyButton(".", ".", "vk-key-muted")}
      ${keyButton("Clear", "clear", "vk-key-action")}
      ${keyButton("Done", "done", "vk-key-done vk-key-wide")}
    </div>
  `;
}

function handleKey(key) {
  const el = STATE.target;
  if (!el) return;
  if (key === "clear") {
    clearValue(el);
    return;
  }
  if (key === "backspace") {
    deleteBackward(el);
    return;
  }
  if (key === "space") {
    insertText(el, " ");
    return;
  }
  if (key === "shift") {
    if (STATE.shift) {
      STATE.caps = !STATE.caps;
      STATE.shift = false;
    } else {
      STATE.shift = true;
    }
    renderKeys();
    return;
  }
  if (key === "mode-num") {
    STATE.mode = "decimal";
    renderKeys();
    placePanel(el);
    window.setTimeout(() => scrollTargetIntoView(el), 40);
    return;
  }
  if (key === "mode-symbols") {
    STATE.mode = "symbols";
    renderKeys();
    placePanel(el);
    window.setTimeout(() => scrollTargetIntoView(el), 40);
    return;
  }
  if (key === "mode-text") {
    STATE.mode = "text";
    renderKeys();
    placePanel(el);
    window.setTimeout(() => scrollTargetIntoView(el), 40);
    return;
  }
  let text = key;
  if (STATE.mode === "text" && /^[a-z]$/i.test(key)) {
    text = STATE.shift || STATE.caps ? key.toUpperCase() : key.toLowerCase();
    if (STATE.shift && !STATE.caps) {
      STATE.shift = false;
      renderKeys();
    }
  }
  if ((STATE.mode === "decimal" || STATE.mode === "number") && key === ".") {
    if (String(el.value || "").includes(".")) return;
  }
  insertText(el, text);
}

/**
 * On the Sales screen the keyboard sits under the menu area only, so the cart
 * stays fully visible. Elsewhere it is a centred tray.
 */
function placePanel(el) {
  const panel = STATE.panel;
  if (!panel) return;
  const pane = el?.closest?.("#menu-pane");
  const dock = Boolean(pane) && window.innerWidth >= 900;
  panel.classList.toggle("vk-docked", dock);
  document.body.classList.toggle("vk-dock-menu", dock);
  if (dock) {
    const r = pane.getBoundingClientRect();
    panel.style.left = `${Math.max(0, Math.round(r.left))}px`;
    panel.style.width = `${Math.round(r.width)}px`;
  } else {
    panel.style.left = "";
    panel.style.width = "";
  }
}

function setDialogHost(dialog) {
  document.querySelectorAll("dialog.vk-host").forEach((d) => {
    if (d !== dialog) d.classList.remove("vk-host");
  });
  if (dialog) dialog.classList.add("vk-host");
}

/**
 * An open modal dialog covers the page and blocks taps outside it. So while a
 * dialog field is being typed in, the keyboard lives inside that dialog, and is
 * shown in the browser's top layer (popover) so it is drawn above it and
 * positioned against the screen, not the dialog.
 */
function bringPanelToFront(el) {
  const panel = STATE.panel;
  const dialog = el?.closest?.("dialog[open]") || null;
  setDialogHost(dialog);
  const host = dialog || document.body;
  if (panel.parentElement !== host) {
    try {
      if (panel.matches(":popover-open")) panel.hidePopover();
    } catch {
      /* ignore */
    }
    host.appendChild(panel);
  }
  if (typeof panel.showPopover === "function") {
    try {
      if (panel.matches(":popover-open")) panel.hidePopover();
      panel.showPopover();
    } catch {
      /* the panel is still fixed at the bottom of the screen */
    }
  }
}

function keyboardHeight() {
  return STATE.panel && !STATE.panel.hidden ? STATE.panel.getBoundingClientRect().height : 0;
}

/** Publish the keyboard height so lists can leave room for it (CSS var --vk-h). */
function syncKeyboardSpace() {
  const h = Math.round(keyboardHeight());
  document.documentElement.style.setProperty("--vk-h", `${h}px`);
}

function scrollableParent(el) {
  let node = el?.parentElement;
  while (node && node !== document.body) {
    const style = getComputedStyle(node);
    if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight) return node;
    node = node.parentElement;
  }
  return document.scrollingElement || document.documentElement;
}

/**
 * Keep the focused field fully above the keyboard — never covered.
 * Search boxes go near the top so results under them stay in view.
 */
function scrollTargetIntoView(el) {
  if (!el) return;
  syncKeyboardSpace();
  el.classList.add("vk-field-active");
  const kb = keyboardHeight();
  const margin = 16;
  const visibleBottom = window.innerHeight - kb - margin;
  const visibleTop = 8;
  const isSearch =
    String(el.type || "").toLowerCase() === "search" ||
    String(el.getAttribute("data-vk") || "").toLowerCase() === "search";

  const nudge = () => {
    const scroller = scrollableParent(el);
    const rect = el.getBoundingClientRect();
    let delta = 0;
    if (isSearch && rect.top > 96) delta = rect.top - 96;
    else if (rect.bottom > visibleBottom) delta = rect.bottom - visibleBottom;
    else if (rect.top < visibleTop) delta = rect.top - visibleTop;
    if (delta) scroller.scrollBy({ top: delta, behavior: "auto" });

    // Prefer keeping the field in view inside nested dialog scrollers first.
    try {
      el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "auto" });
    } catch {
      /* ignore */
    }

    // Always re-check against the keyboard top — never leave the field covered.
    const r2 = el.getBoundingClientRect();
    const s2 = scrollableParent(el);
    if (r2.bottom > visibleBottom) {
      s2.scrollBy({ top: r2.bottom - visibleBottom + 8, behavior: "auto" });
    }
    const r3 = el.getBoundingClientRect();
    if (r3.top < visibleTop) {
      s2.scrollBy({ top: r3.top - visibleTop - 8, behavior: "auto" });
    }
    return true;
  };

  nudge();
  window.requestAnimationFrame(() => {
    syncKeyboardSpace();
    nudge();
  });
  window.setTimeout(() => {
    syncKeyboardSpace();
    nudge();
  }, 80);
  window.setTimeout(() => {
    syncKeyboardSpace();
    nudge();
  }, 200);
}

/** Price / qty / phone values select on open so typing replaces; tap again to place caret. */
function shouldSelectAllOnOpen(el, mode) {
  if (el?.getAttribute?.("data-vk-select") === "off") return false;
  if (el?.getAttribute?.("data-vk-select") === "on") return true;
  if (mode === "decimal" || mode === "number" || mode === "tel") return true;
  const id = String(el?.id || "").toLowerCase();
  const cls = String(el?.className || "").toLowerCase();
  if (/price|qty|quantity|amount|cash|bank|credit|charge|rate|phone|tel/.test(id)) {
    return true;
  }
  if (/price|qty|amount|cash|bank|credit/.test(cls)) return true;
  return false;
}

function selectValueForReplace(el) {
  if (!el || !String(el.value || "")) return;
  try {
    el.select();
  } catch {
    try {
      el.setSelectionRange(0, String(el.value).length);
    } catch {
      /* some input types ignore selection */
    }
  }
}

function restoreInputMode(el, saved) {
  if (!el) return;
  if (saved == null || saved === "") el.removeAttribute("inputmode");
  else el.setAttribute("inputmode", saved);
}

function showKeyboard(el) {
  if (!STATE.enabled || !isEditableInput(el)) return;
  ensureDom();
  const sameField = STATE.target === el && STATE.panel && !STATE.panel.hidden;
  if (STATE.target && STATE.target !== el) {
    commitChange(STATE.target);
    STATE.target.classList?.remove?.("vk-field-active");
    restoreInputMode(STATE.target, STATE.savedInputMode);
    STATE.savedInputMode = null;
  }
  STATE.target = el;
  if (!sameField) {
    STATE.commitValue = String(el.value ?? "");
    STATE.mode = detectMode(el);
    STATE.shift = false;
    STATE.caps = false;
    STATE.savedInputMode = el.getAttribute("inputmode");
    // Reduce OS soft-keyboard overlap on tablets while VK is open.
    el.setAttribute("inputmode", "none");
  }
  renderKeys();
  STATE.panel.hidden = false;
  bringPanelToFront(el);
  placePanel(el);
  document.body.classList.add("vk-open");
  // First open of this field: select current value so new digits replace it.
  // A second tap on the same open field keeps the caret (allows deselect/edit).
  if (!sameField && shouldSelectAllOnOpen(el, STATE.mode)) {
    window.setTimeout(() => {
      if (STATE.target === el) selectValueForReplace(el);
    }, 0);
  }
  window.setTimeout(() => scrollTargetIntoView(el), 40);
}

function hideKeyboard({ blur = false } = {}) {
  // Dialogs check this so the same Esc / tap that closes the keyboard does not close them too.
  if (STATE.panel && !STATE.panel.hidden) window.__gtctVkClosedAt = Date.now();
  STATE.lastTap = { el: null, at: 0 }; // a closed keyboard needs a new tap to open
  const target = STATE.target;
  commitChange(target);
  STATE.commitValue = null;
  const saved = STATE.savedInputMode;
  STATE.target = null;
  STATE.savedInputMode = null;
  target?.classList?.remove?.("vk-field-active");
  restoreInputMode(target, saved);
  if (STATE.panel) {
    STATE.panel.hidden = true;
    try {
      if (STATE.panel.matches(":popover-open")) STATE.panel.hidePopover();
    } catch {
      /* ignore */
    }
  }
  setDialogHost(null);
  if (STATE.panel && STATE.panel.parentElement !== document.body) {
    document.body.appendChild(STATE.panel);
  }
  document.body.classList.remove("vk-open", "vk-dock-menu");
  document.documentElement.style.setProperty("--vk-h", "0px");
  if (blur && target) {
    STATE.suppressFocusUntil = Date.now() + 250;
    target.blur();
  }
}

function onFocusIn(event) {
  if (!STATE.enabled) return;
  if (Date.now() < STATE.suppressFocusUntil) return;
  const el = event.target;
  if (!isEditableInput(el)) return;
  if (el.closest?.("#vk-panel")) return;
  if (!wasTapped(el)) return;
  showKeyboard(el);
}

function onFocusOut(event) {
  const next = event.relatedTarget;
  // Leaving the field (to a button, another field, anywhere): commit now, before that tap runs.
  if (event.target === STATE.target && !(next && STATE.panel?.contains(next))) commitChange(event.target);
  if (next && (STATE.panel?.contains(next) || isEditableInput(next))) return;
  // Delay hide so key taps that briefly blur can reclaim focus.
  window.setTimeout(() => {
    const active = document.activeElement;
    if (active && isEditableInput(active)) {
      if (active !== STATE.target) {
        if (wasTapped(active)) showKeyboard(active);
        else hideKeyboard();
      }
      return;
    }
    if (STATE.panel && !STATE.panel.hidden && document.activeElement === STATE.target) {
      return;
    }
    if (!STATE.target) return;
    if (document.activeElement === STATE.target) return;
    hideKeyboard();
  }, 120);
}

function onKeyDown(event) {
  if (event.key === "Escape" && STATE.panel && !STATE.panel.hidden) {
    hideKeyboard({ blur: true });
  }
}

let vkApi = null;

/**
 * @param {{ root?: ParentNode, enabled?: boolean }} [options]
 */
export function initVirtualKeyboard(options = {}) {
  STATE.enabled = options.enabled !== false;
  STATE.root = options.root || document;
  ensureDom();
  renderKeys();
  document.body.classList.toggle("vk-enabled", STATE.enabled);
  // Idempotent: staff pages may boot the keyboard more than once.
  if (vkApi) {
    vkApi.setEnabled(STATE.enabled);
    return vkApi;
  }
  STATE.root.addEventListener("pointerdown", onPointerDown, true);
  STATE.root.addEventListener("focusin", onFocusIn, true);
  STATE.root.addEventListener("focusout", onFocusOut, true);
  document.addEventListener("change", onNativeChange, true);
  document.addEventListener("keydown", onKeyDown);
  window.addEventListener("resize", () => {
    if (STATE.target && STATE.panel && !STATE.panel.hidden) {
      placePanel(STATE.target);
      syncKeyboardSpace();
    }
  });
  vkApi = {
    show: showKeyboard,
    hide: hideKeyboard,
    setEnabled(on) {
      STATE.enabled = Boolean(on);
      if (!STATE.enabled) hideKeyboard({ blur: true });
      document.body.classList.toggle("vk-enabled", STATE.enabled);
    },
    isOpen() {
      return Boolean(STATE.panel && !STATE.panel.hidden);
    },
  };
  return vkApi;
}

export function refreshVirtualKeyboard() {
  if (STATE.target && document.activeElement === STATE.target) {
    showKeyboard(STATE.target);
  }
}
