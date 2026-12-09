/**
 * Find order (top bar 🔍 / F2): one search box for any order — token, invoice,
 * customer name, phone, C-no. or building. Picking a result opens the full order
 * Details (edit, assign rider, take/edit payment, reprint, collected, Pay + Collected)
 * without leaving the page.
 */

const CSS = ["/quickFind.css?v=2", "/monitor.css?v=cb1", "/paymentEdit.css?v=8", "/riderAssign.css?v=2"];
let session = null;
let dlg = null;
let input = null;
let allDays = null;
let list = null;
let results = [];
let timer = 0;
let seq = 0;

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function ensureCss() {
  for (const href of CSS) {
    const base = href.split("?")[0];
    if ([...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => (l.getAttribute("href") || "").split("?")[0] === base)) continue;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    document.head.append(link);
  }
}

async function api(path, method = "GET", body) {
  try {
    const res = await fetch(path, {
      method,
      credentials: "include",
      headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = { raw: text };
      }
    }
    return { ok: res.ok, status: res.status, json };
  } catch {
    return { ok: false, status: 0, json: { error: "Connection lost." } };
  }
}

function money(o, cents) {
  const label = String(o.currencyLabel || o.currencyCode || "BD").trim().replace(/:$/, "");
  const d = Number(o.currencyDecimals != null ? o.currencyDecimals : 3);
  return `${label} ${(Number(cents || 0) / 10 ** d).toFixed(d)}`;
}

function ensureDialog() {
  if (dlg) return dlg;
  dlg = el("dialog", "qf-dialog");
  dlg.id = "quick-find-dialog";
  dlg.setAttribute("aria-label", "Find order");
  const panel = el("div", "qf-panel");
  const head = el("div", "qf-head");
  const box = el("label", "qf-box");
  box.append(el("span", "qf-icon", "🔍"));
  input = el("input", "qf-input");
  input.type = "search";
  input.placeholder = "Token, invoice, customer, phone, C-no. or building";
  input.autocomplete = "off";
  input.enterKeyHint = "search";
  input.setAttribute("aria-label", "Find order");
  box.append(input);
  const close = el("button", "btn ghost qf-close", "✕");
  close.type = "button";
  close.setAttribute("aria-label", "Close");
  close.addEventListener("click", () => dlg.close());
  head.append(box, close);
  const opts = el("div", "qf-opts");
  const daysLabel = el("label", "qf-days");
  allDays = el("input", "");
  allDays.type = "checkbox";
  allDays.setAttribute("role", "switch");
  daysLabel.append(el("span", "", "All days"), allDays);
  opts.append(el("span", "qf-scope", "This shift"), daysLabel);
  list = el("div", "qf-list");
  list.setAttribute("role", "listbox");
  panel.append(head, opts, list);
  dlg.append(panel);
  document.body.append(dlg);

  input.addEventListener("input", () => schedule());
  allDays.addEventListener("change", () => {
    opts.querySelector(".qf-scope").textContent = allDays.checked ? "All days" : "This shift";
    schedule(0);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const first = list.querySelector(".qf-hit");
      if (first) first.click();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      list.querySelector(".qf-hit")?.focus();
    }
  });
  list.addEventListener("keydown", (e) => {
    const hits = [...list.querySelectorAll(".qf-hit")];
    const i = hits.indexOf(document.activeElement);
    if (e.key === "ArrowDown" && i < hits.length - 1) {
      e.preventDefault();
      hits[i + 1].focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (i > 0) hits[i - 1].focus();
      else input.focus();
    }
  });
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) dlg.close();
  });
  return dlg;
}

function schedule(ms = 220) {
  clearTimeout(timer);
  timer = setTimeout(() => void search(), ms);
}

async function search() {
  const q = input.value.trim();
  const my = ++seq;
  if (!q) {
    results = [];
    list.replaceChildren(el("p", "qf-empty", "Type a token number, invoice, customer name, phone or building."));
    return;
  }
  const period = allDays.checked ? "all" : "shift";
  const base = `page=1&pageSize=30&period=${period}`;
  const digits = /^#?\d{1,5}$/.test(q) ? q.replace(/^#/, "") : "";
  const calls = [];
  if (digits) calls.push(["token", api(`/v1/order-monitor?${base}&token=${encodeURIComponent(digits)}`)]);
  if (digits) calls.push(["building", api(`/v1/order-monitor?${base}&building=${encodeURIComponent(digits)}`)]);
  calls.push(["text", api(`/v1/order-monitor?${base}&q=${encodeURIComponent(q)}`)]);
  list.setAttribute("aria-busy", "true");
  const answers = await Promise.all(calls.map(([, p]) => p));
  if (my !== seq) return;
  list.removeAttribute("aria-busy");
  const failed = answers.find((r) => !r.ok);
  if (failed && answers.every((r) => !r.ok)) {
    list.replaceChildren(el("p", "qf-empty", failed.json?.error || "Could not search orders."));
    return;
  }
  const seen = new Set();
  results = [];
  answers.forEach((r, i) => {
    for (const o of r.ok ? r.json?.orders || [] : []) {
      if (seen.has(o.orderId)) continue;
      seen.add(o.orderId);
      results.push({ ...o, _why: calls[i][0] });
    }
  });
  paint();
}

const STATUS_WORD = (o) => {
  if (o.fulfillmentStatus === "VOID") return ["Void", "is-void"];
  const life = String(o.deliveryLifecycle?.status || "").toUpperCase();
  if (life === "DELIVERED") return ["Delivered", "is-done"];
  const handoff = ["TAKEAWAY", "COUNTER", "CAR_HOP"].includes(String(o.fulfillmentBehavior || "").toUpperCase());
  if (o.deliveryBoyName && !handoff) return [`Out · ${o.deliveryBoyName}`, "is-out"];
  if (o.dispatch?.ready) return handoff ? ["Collected", "is-done"] : ["Ready", "is-ready"];
  return ["Pending", "is-pending"];
};

function paint() {
  list.replaceChildren();
  if (!results.length) {
    list.append(
      el(
        "p",
        "qf-empty",
        allDays.checked ? "No order found." : "No order found in this shift. Turn on All days to search older orders."
      )
    );
    return;
  }
  for (const o of results.slice(0, 40)) {
    const hit = el("button", "qf-hit");
    hit.type = "button";
    hit.setAttribute("role", "option");
    const tok = o.tokenNumber != null ? String(o.tokenNumber).padStart(3, "0") : "—";
    const top = el("span", "qf-top");
    top.append(el("strong", "qf-token", tok), el("span", "qf-type", o.orderTypeName || o.fulfillmentBehavior || ""));
    const [word, cls] = STATUS_WORD(o);
    top.append(el("span", `qf-chip ${cls}`, word));
    const unpaid = o.fulfillmentStatus !== "VOID" && Number(o.unallocatedCents ?? 0) > 0;
    top.append(el("span", `qf-chip ${unpaid ? "is-unpaid" : "is-paid"}`, unpaid ? "Unpaid" : "Paid"));
    top.append(el("strong", "qf-total", money(o, o.totalCents)));
    const who = [o.customerCode, o.customerName, o.customerPhone].filter(Boolean).join(" · ");
    const place = [o.blockNumber && `Blk ${o.blockNumber}`, o.roadNumber && `Rd ${o.roadNumber}`, o.buildingNumber && `Bldg ${o.buildingNumber}`]
      .filter(Boolean)
      .join(" · ");
    const day = o.businessDate ? String(o.businessDate).slice(5, 10).replace("-", "/") : "";
    const sub = el("span", "qf-sub", [o.orderNumber, who || "Walk-in", place, allDays.checked ? day : ""].filter(Boolean).join(" · "));
    hit.append(top, sub);
    hit.addEventListener("click", () => void openDetails(o, hit));
    list.append(hit);
  }
}

async function openDetails(order, trigger) {
  const mod = await import("/orderBoard.js?v=pr1");
  // Picking a bill closes the search window; F2 / 🔍 Find opens it again (last search kept).
  if (dlg?.open) dlg.close();
  await mod.openOrderDetails(order, {
    api,
    session,
    boardOrders: results,
    onRefresh: async () => {
      await search();
    },
  }, trigger);
}

function scanToast(text, ok = false) {
  let t = document.getElementById("qf-scan-toast");
  if (!t) {
    t = el("div", "qf-scan-toast");
    t.id = "qf-scan-toast";
    t.setAttribute("role", "status");
    document.body.append(t);
  }
  t.textContent = text;
  t.classList.toggle("is-ok", ok);
  t.hidden = false;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => {
    t.hidden = true;
  }, 2600);
}

/** Barcode scanned (any page): open that bill's Details. */
export async function openBillByCode(code) {
  const clean = String(code || "").replace(/\D/g, "");
  if (!clean) return;
  ensureCss();
  if (!session) {
    const me = await api("/v1/session/me");
    if (!me.ok || !me.json?.authenticated) {
      scanToast("Sign in first to open scanned bills.");
      return;
    }
    session = { role: me.json.role, permissions: me.json.permissions || [], staff: Boolean(me.json.staff) };
  }
  ensureDialog();
  // The barcode holds the bill's running number (works with any prefix / suffix).
  const found = await api(`/v1/orders/by-bill-code/${encodeURIComponent(clean)}`);
  if (!found.ok) {
    scanToast(found.status === 404 && found.json?.code !== "BILL_NOT_FOUND" && !found.json?.error
      ? "Restart the POS server to use the scanner."
      : found.json?.error || `Bill ${clean} not found`);
    return;
  }
  const detail = await api(`/v1/order-monitor/${encodeURIComponent(found.json.orderId)}`);
  if (!detail.ok || !detail.json?.order) {
    scanToast(detail.json?.error || `Bill ${clean} could not be opened.`);
    return;
  }
  const order = detail.json.order;
  // Keep Find in step, so refreshes inside Details work and F2 shows this bill.
  input.value = order.orderNumber || clean;
  allDays.checked = true;
  results = [order];
  await openDetails(order, null);
}

/** Open one order's Details from anywhere (🔔 rider requests). */
export async function openOrderById(orderId) {
  ensureCss();
  if (!session) {
    const me = await api("/v1/session/me");
    if (!me.ok || !me.json?.authenticated) return;
    session = { role: me.json.role, permissions: me.json.permissions || [], staff: Boolean(me.json.staff) };
  }
  ensureDialog();
  const detail = await api(`/v1/order-monitor/${encodeURIComponent(orderId)}`);
  if (!detail.ok || !detail.json?.order) {
    scanToast(detail.json?.error || "This order could not be opened.");
    return;
  }
  results = [detail.json.order];
  await openDetails(detail.json.order, null);
}

export async function openQuickFind() {
  ensureCss();
  if (!session) {
    const me = await api("/v1/session/me");
    if (!me.ok || !me.json?.authenticated) {
      window.alert("Sign in first.");
      return;
    }
    session = { role: me.json.role, permissions: me.json.permissions || [], staff: Boolean(me.json.staff) };
  }
  ensureDialog();
  if (!dlg.open) dlg.showModal();
  input.focus();
  input.select();
  if (input.value.trim()) void search();
  else list.replaceChildren(el("p", "qf-empty", "Type a token number, invoice, customer name, phone or building."));
}
