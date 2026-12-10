import { askPrint } from "./printAsk.js?v=2";
/**
 * "＋ Add item" in order Details: search the menu, tap to add, save.
 * No customize window, no kitchen notes. Sizes show as buttons.
 */

let menuCache = null;
let menuLoadedAt = 0;

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function newSubmissionId() {
  if (globalThis.crypto?.randomUUID) return `qa_${crypto.randomUUID()}`;
  return `qa_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

function norm(s) {
  return String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
}

async function loadMenu(api) {
  if (menuCache && Date.now() - menuLoadedAt < 60000) return menuCache;
  const res = await api("/v1/menu-items?includeInactive=0", "GET");
  if (!res.ok) throw new Error(res.json?.error || "Could not load the menu.");
  menuCache = (res.json?.menuItems || []).filter((i) => i.is_active && !i.is_sold_out);
  menuLoadedAt = Date.now();
  return menuCache;
}

function sellableVariants(item) {
  return (item.variants || []).filter((v) => v.isActive !== false && !v.isSoldOut);
}

function ensureDialog() {
  let dlg = document.getElementById("quick-add-dialog");
  if (dlg) return dlg;
  dlg = el("dialog", "pe-dialog qa-dialog");
  dlg.id = "quick-add-dialog";
  dlg.setAttribute("aria-labelledby", "qa-title");
  document.body.append(dlg);
  return dlg;
}

/**
 * @param {object} opts
 * @param {object} opts.order  (orderId, orderNumber, tokenNumber, currency fields)
 * @param {Function} opts.api  (path, method, body) => {ok, status, json}
 * @param {Function} [opts.onDone] after a successful save
 */
export async function openQuickAdd(opts) {
  const { order, api } = opts;
  const dlg = ensureDialog();
  const panel = el("div", "pe-panel");
  dlg.replaceChildren(panel);
  if (!dlg.open) dlg.showModal();

  const decimals = Number(order.currencyDecimals ?? 3);
  const factor = 10 ** decimals;
  const label = String(order.currencyLabel || order.currencyCode || "BD").replace(/:$/, "");
  const fmt = (c) => `${label} ${(Number(c || 0) / factor).toFixed(decimals)}`;

  const head = el("header", "pe-head");
  const hm = el("div", "");
  const title = el("h2", "pe-title", "Add items");
  title.id = "qa-title";
  const tok = order.tokenNumber != null ? `Token ${String(order.tokenNumber).padStart(3, "0")} · ` : "";
  hm.append(title, el("p", "pe-sub", `${tok}${order.orderNumber || ""}`));
  const x = el("button", "btn ghost pe-x", "✕");
  x.type = "button";
  x.setAttribute("aria-label", "Close");
  x.addEventListener("click", () => {
    if (!busy) dlg.close();
  });
  head.append(hm, x);

  const search = el("input", "qa-search");
  search.type = "search";
  search.placeholder = "🔍 Search item or code (water, pepsi…)";
  search.autocomplete = "off";
  search.enterKeyHint = "search";
  search.setAttribute("aria-label", "Search menu");
  const results = el("div", "qa-results");
  const pickedTitle = el("p", "pe-label", "Adding");
  const picked = el("div", "qa-picked");
  const error = el("p", "pe-error", "");
  error.hidden = true;
  error.setAttribute("role", "alert");
  const actions = el("div", "pe-actions");
  const cancel = el("button", "btn ghost", "Cancel");
  cancel.type = "button";
  cancel.addEventListener("click", () => {
    if (!busy) dlg.close();
  });
  const go = el("button", "btn primary", "Add items");
  go.type = "button";
  actions.append(cancel, go);
  panel.append(head, search, results, pickedTitle, picked, error, actions);

  /** key -> { item, variant, quantity, priceCents, name } */
  const cart = new Map();
  let busy = false;
  let menu = [];
  try {
    results.append(el("p", "pe-loading", "Loading menu…"));
    menu = await loadMenu(api);
  } catch (e) {
    results.replaceChildren(el("p", "pe-error", e.message));
  }

  function addPick(item, variant) {
    const key = `${item.item_id}::${variant?.variantId || ""}`;
    const cur = cart.get(key);
    if (cur) cur.quantity += 1;
    else
      cart.set(key, {
        item,
        variant,
        quantity: 1,
        priceCents: variant ? Number(variant.priceCents || 0) : Number(item.price_cents || 0),
        name: variant ? `${item.name} · ${variant.name}` : item.name,
      });
    paintPicked();
  }

  function paintResults() {
    const q = norm(search.value);
    results.replaceChildren();
    if (!q) {
      results.append(el("p", "qa-hint", "Type to search the menu."));
      return;
    }
    const words = q.split(" ");
    const hits = [];
    menu.forEach((item, order) => {
      const name = norm(item.name);
      const hay = norm([item.name, item.code, item.sku, item.category, item.subcategory].join(" "));
      if (!words.every((w) => hay.includes(w))) return;
      const score = name.startsWith(q) ? 0 : name.includes(q) ? 1 : 2;
      hits.push({ item, score, order });
    });
    hits.sort((a, b) => a.score - b.score || a.order - b.order);
    if (!hits.length) {
      results.append(el("p", "qa-hint", "No item found."));
      return;
    }
    for (const { item } of hits.slice(0, 10)) {
      const row = el("div", "qa-hit");
      const variants = item.has_variants || item.hasVariants ? sellableVariants(item) : [];
      if (variants.length) {
        row.append(el("span", "qa-hit-name", item.name));
        const sizes = el("span", "qa-sizes");
        for (const v of variants) {
          const b = el("button", "qa-size", `${v.name} · ${fmt(v.priceCents)}`);
          b.type = "button";
          b.addEventListener("click", () => addPick(item, v));
          sizes.append(b);
        }
        row.append(sizes);
      } else {
        const b = el("button", "qa-hit-btn");
        b.type = "button";
        b.append(el("span", "qa-hit-name", item.name), el("span", "qa-hit-price", fmt(item.price_cents)), el("span", "qa-plus", "＋"));
        b.addEventListener("click", () => addPick(item, null));
        row.append(b);
      }
      results.append(row);
    }
  }

  function paintPicked() {
    picked.replaceChildren();
    const lines = [...cart.entries()];
    pickedTitle.hidden = !lines.length;
    for (const [key, line] of lines) {
      const row = el("div", "qa-line");
      row.append(el("span", "qa-line-name", line.name));
      const minus = el("button", "qa-step", "−");
      minus.type = "button";
      minus.setAttribute("aria-label", `One less ${line.name}`);
      minus.addEventListener("click", () => {
        line.quantity -= 1;
        if (line.quantity <= 0) cart.delete(key);
        paintPicked();
      });
      const qty = el("strong", "qa-qty", String(line.quantity));
      const plus = el("button", "qa-step", "+");
      plus.type = "button";
      plus.setAttribute("aria-label", `One more ${line.name}`);
      plus.addEventListener("click", () => {
        line.quantity = Math.min(50, line.quantity + 1);
        paintPicked();
      });
      row.append(minus, qty, plus, el("span", "qa-line-price", fmt(line.priceCents * line.quantity)));
      picked.append(row);
    }
    const count = lines.reduce((n, [, l]) => n + l.quantity, 0);
    const sum = lines.reduce((n, [, l]) => n + l.priceCents * l.quantity, 0);
    go.disabled = busy || !count;
    go.textContent = count ? `Add ${count} item${count === 1 ? "" : "s"} · ${fmt(sum)}` : "Add items";
  }

  search.addEventListener("input", paintResults);
  search.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      results.querySelector(".qa-hit-btn, .qa-size")?.click();
    }
  });
  paintResults();
  paintPicked();
  setTimeout(() => search.focus(), 50);

  go.addEventListener("click", async () => {
    if (busy || !cart.size) return;
    busy = true;
    error.hidden = true;
    go.disabled = true;
    go.textContent = "Saving…";
    const res = await api(`/v1/orders/${encodeURIComponent(order.orderId)}/quick-add`, "POST", {
      submissionId: newSubmissionId(),
      deferPrint: true, // saved first, "Print now?" asked after
      items: [...cart.values()].map((l) => ({
        itemId: l.item.item_id,
        ...(l.variant?.variantId ? { variantId: l.variant.variantId } : {}),
        quantity: l.quantity,
      })),
    });
    busy = false;
    if (!res.ok) {
      error.hidden = false;
      error.textContent =
        res.status === 404 && !res.json?.code
          ? "The POS server is running an older version. Restart the POS server, then try again."
          : res.json?.error || "Items were not added.";
      paintPicked();
      return;
    }
    const r = res.json || {};
    const balance = Number(r.unallocatedCents || 0);
    const partly = r.paymentStatus === "PARTIAL" || r.paymentStatus === "CREDIT";
    panel.replaceChildren(
      el("h2", "pe-title", "Items added"),
      el("p", "pe-done", `✓ ${r.addedCount} item${r.addedCount === 1 ? "" : "s"} added · new total ${fmt(r.totalCents)}`)
    );
    if (partly && balance > 0) {
      panel.append(el("p", "qa-balance", `Balance to pay: ${fmt(balance)}`));
      const pay = el("a", "btn primary pe-full", `Take payment ${fmt(balance)}`);
      pay.href = `/?payOrder=${encodeURIComponent(order.orderId)}`;
      pay.addEventListener("click", (e) => {
        if (typeof window.gtctOpenTakePayment !== "function") return;
        e.preventDefault();
        dlg.close();
        void window.gtctOpenTakePayment(order.orderId);
      });
      panel.append(pay);
    }
    const ok = el("button", `btn ${partly && balance > 0 ? "ghost" : "primary"} pe-full`, "Done");
    ok.type = "button";
    ok.addEventListener("click", () => dlg.close());
    panel.append(ok);
    const answer = await askPrint({ title: "Items added", sub: `New total ${fmt(r.totalCents)}`, question: "Print now?",
      choices: [{ key: "kitchen", label: "Kitchen (new items)" }, { key: "bill", label: "Bill" }] });
    if (answer) {
      const pr = await api(`/v1/orders/${encodeURIComponent(order.orderId)}/print-now`, "POST", { kitchen: answer.kitchen, bill: answer.bill });
      if (!pr.ok) panel.insertBefore(el("p", "pe-error", `Not printed: ${pr.json?.error || "printer problem"}`), ok);
    }
    if (typeof opts.onDone === "function") await opts.onDone();
    // Nothing to pay: go straight back to the (refreshed) order Details.
    if (!(partly && balance > 0)) dlg.close();
  });
}
