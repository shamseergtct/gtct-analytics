/**
 * Assign rider window (Orders board): the shop gives one or more ready delivery
 * orders to a rider, or changes the rider. The order then shows in that rider's
 * app ("Given by shop") once the POS reaches the cloud.
 */
const PRINT_KEY = "gtct.riderAssign.printSlip";

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = String(text);
  return n;
}

function tokenText(order) {
  const t = order.tokenNumber;
  return t == null || t === "" ? order.orderNumber || "Order" : `Token ${String(t).padStart(3, "0")}`;
}

function blockOf(order) {
  return String(order.blockNumber || "").trim();
}

function loadPrintPref() {
  try {
    return window.localStorage.getItem(PRINT_KEY) !== "0";
  } catch {
    return true;
  }
}

function savePrintPref(on) {
  try {
    window.localStorage.setItem(PRINT_KEY, on ? "1" : "0");
  } catch {
    /* private mode */
  }
}

/** Ready, unassigned, open delivery orders on the board (for "also give"). */
export function assignableOrders(orders) {
  return (orders || []).filter(
    (o) =>
      String(o.fulfillmentBehavior || o.orderType || "").toUpperCase() === "DELIVERY" &&
      o.fulfillmentStatus !== "VOID" &&
      o.dispatch?.ready &&
      !o.deliveryBoyName &&
      !["DELIVERED", "CANCELLED", "CANCEL_REQUESTED"].includes(o.deliveryLifecycle?.status || "")
  );
}

function ensureDialog() {
  let dlg = document.getElementById("rider-assign-dialog");
  if (dlg) return dlg;
  dlg = el("dialog", "ra-dialog");
  dlg.id = "rider-assign-dialog";
  dlg.setAttribute("aria-modal", "true");
  dlg.setAttribute("aria-labelledby", "ra-title");
  document.body.append(dlg);
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) dlg.close();
  });
  return dlg;
}

/**
 * @param {object} opts
 * @param {object} opts.order        order the button was pressed on
 * @param {object[]} [opts.boardOrders] orders on the board (for "also give")
 * @param {Function} opts.api        (path, method, body) => {ok, json}
 * @param {Function} opts.onRefresh
 * @param {Function} [opts.formatMoney] (order, cents) => text
 * @param {Function} [opts.onRelease] change mode: put the order back in the rider pool
 */
export async function openRiderAssign(opts) {
  const { order, api, onRefresh } = opts;
  const changing = Boolean(order.deliveryBoyName);
  const dlg = ensureDialog();
  const returnFocus = document.activeElement;
  const selected = new Set([order.orderId]);
  // Bulk mode (Unpaid orders list): exactly these orders, all pre-selected, any day.
  const fixed = Array.isArray(opts.onlyOrders) ? assignableOrders(opts.onlyOrders) : null;
  // Other ready orders of the same business day: same block first, then oldest token.
  const day = String(order.businessDate || "").slice(0, 10);
  const extras = changing
    ? []
    : fixed
    ? fixed.filter((o) => o.orderId !== order.orderId)
    : assignableOrders(opts.boardOrders).filter(
        (o) => o.orderId !== order.orderId && (!day || String(o.businessDate || "").slice(0, 10) === day)
      );
  const block = blockOf(order);
  extras.sort((a, b) => {
    const sa = block && blockOf(a) === block ? 0 : 1;
    const sb = block && blockOf(b) === block ? 0 : 1;
    if (sa !== sb) return sa - sb;
    return Number(a.tokenNumber || 0) - Number(b.tokenNumber || 0);
  });
  const FIRST_SHOWN = 8;
  let showAll = Boolean(fixed);
  if (fixed) for (const o of extras) selected.add(o.orderId);
  const allOrders = [order, ...extras];
  let riders = [];
  let chosen = null;
  let printSlip = loadPrintPref();
  let busy = false;

  const panel = el("div", "ra-panel");
  const head = el("header", "ra-head");
  const headMain = el("div", "ra-headmain");
  const title = el("h2", "ra-title", changing ? "Change rider" : "Assign rider");
  title.id = "ra-title";
  const sub = el("p", "ra-sub", "");
  headMain.append(title, sub);
  const close = el("button", "btn ghost ra-close", "✕");
  close.type = "button";
  close.setAttribute("aria-label", "Close");
  close.addEventListener("click", () => dlg.close());
  head.append(headMain, close);

  const body = el("div", "ra-body");
  const ordersBox = el("div", "ra-orders");
  const findWrap = el("div", "ra-find");
  const find = el("input", "ra-find-input");
  find.type = "search";
  find.placeholder = "Find rider";
  find.setAttribute("aria-label", "Find rider");
  findWrap.append(find);
  const grid = el("div", "ra-riders");
  grid.setAttribute("role", "radiogroup");
  grid.setAttribute("aria-label", "Riders");
  grid.append(el("p", "ra-empty", "Loading riders…"));
  const error = el("p", "ra-error", "");
  error.setAttribute("role", "alert");
  error.hidden = true;
  body.append(ordersBox, findWrap, grid, error);

  const foot = el("footer", "ra-foot");
  const printRow = el("label", "ra-print");
  const printLabel = el("span", "", "Print rider copy");
  printRow.append(printLabel);
  const printSw = el("input", "");
  printSw.type = "checkbox";
  printSw.setAttribute("role", "switch");
  printSw.checked = printSlip;
  printSw.addEventListener("change", () => {
    printSlip = printSw.checked;
    savePrintPref(printSlip);
  });
  printRow.append(printSw);
  const actions = el("div", "ra-actions");
  const go = el("button", "btn primary ra-go", "Choose a rider");
  go.type = "button";
  if (changing && typeof opts.onRelease === "function") {
    const release = el("button", "btn ghost ra-release", "Back to rider app pool");
    release.type = "button";
    release.title = "Remove the rider — any rider can take it in the app";
    release.addEventListener("click", async () => {
      dlg.close();
      await opts.onRelease();
    });
    actions.append(release);
  }
  // Shown once a rider is picked: clears the choice (tapping the tile again does the same).
  const changeRider = el("button", "btn ghost ra-unselect", "Unselect rider");
  changeRider.type = "button";
  changeRider.hidden = true;
  changeRider.addEventListener("click", () => {
    chosen = null;
    paintRiders();
    paintSummary();
  });
  actions.append(changeRider, go);
  foot.append(printRow, actions);
  panel.append(head, body, foot);
  dlg.replaceChildren(panel);

  function money(o, cents) {
    return typeof opts.formatMoney === "function" ? opts.formatMoney(o, cents) : String(cents);
  }

  function selectedOrders() {
    return allOrders.filter((o) => selected.has(o.orderId));
  }

  function paintSummary() {
    const list = selectedOrders();
    // Rider copy only for a single order: off and locked when more are selected.
    const many = list.length > 1;
    printSw.disabled = many;
    printSw.checked = many ? false : printSlip;
    printRow.classList.toggle("is-off", many);
    printLabel.textContent = many ? "Print rider copy (1 order only)" : "Print rider copy";
    const total = list.reduce((n, o) => n + Number(o.totalCents || 0), 0);
    const tokens = list.map((o) => tokenText(o).replace(/^Token /, "")).join(", ");
    const firstName = list.length === 1 ? String(list[0].customerName || "").trim() : "";
    sub.textContent = `${list.length === 1 ? tokenText(list[0]) : `Tokens ${tokens}`}${firstName ? ` · ${firstName}` : ""} · ${list.length} order${list.length === 1 ? "" : "s"} · ${money(order, total)}`;
    if (changing) sub.textContent += ` · now with ${order.deliveryBoyName}`;
    if (!list.length) sub.textContent = "No order selected · tap an order below";
    go.textContent = !list.length
      ? "Select an order"
      : chosen
      ? `Give ${list.length} order${list.length === 1 ? "" : "s"} to ${chosen.name}`
      : "Choose a rider";
    changeRider.hidden = !chosen;
    go.classList.toggle("is-waiting", !chosen || !list.length);
  }

  function paintOrders() {
    ordersBox.replaceChildren();
    if (changing) return;
    // One list: the order you pressed (ticked) + other ready orders without a rider.
    const labelRow = el("div", "ra-label-row");
    labelRow.append(el("p", "ra-label", "Orders (ready, no rider)"));
    const picked = allOrders.filter((o) => selected.has(o.orderId)).length;
    if (picked) {
      const clear = el("button", "ra-clear", `Unselect all (${picked})`);
      clear.type = "button";
      clear.addEventListener("click", () => {
        for (const o of allOrders) selected.delete(o.orderId);
        paintOrders();
        paintSummary();
      });
      labelRow.append(clear);
    }
    ordersBox.append(labelRow);
    const chips = el("div", "ra-order-chips");
    const shown = showAll ? allOrders : allOrders.filter((o, i) => i < FIRST_SHOWN + 1 || selected.has(o.orderId));
    for (const o of shown) {
      const chip = el("button", "ra-order-chip");
      chip.type = "button";
      const on = selected.has(o.orderId);
      chip.classList.toggle("is-on", on);
      chip.setAttribute("aria-pressed", on ? "true" : "false");
      chip.append(el("b", "", tokenText(o).replace(/^Token /, "#")));
      const name = String(o.customerName || "").trim();
      if (name) {
        const nm = el("span", "ra-chip-name", name);
        nm.title = name;
        chip.append(nm);
      }
      if (blockOf(o)) chip.append(el("span", "ra-chip-block", `Blk ${blockOf(o)}`));
      if (o !== order && block && blockOf(o) === block) chip.classList.add("is-near");
      chip.addEventListener("click", () => {
        if (selected.has(o.orderId)) selected.delete(o.orderId);
        else selected.add(o.orderId);
        paintOrders();
        paintSummary();
      });
      chips.append(chip);
    }
    if (shown.length < allOrders.length) {
      const more = el("button", "ra-more", `+${allOrders.length - shown.length} more`);
      more.type = "button";
      more.addEventListener("click", () => {
        showAll = true;
        paintOrders();
      });
      chips.append(more);
    }
    ordersBox.append(chips);
  }

  function paintRiders() {
    const q = find.value.trim().toLowerCase();
    const list = riders.filter((r) => !q || r.name.toLowerCase().includes(q));
    grid.replaceChildren();
    if (!riders.length) {
      grid.append(el("p", "ra-empty", "No active riders. Add a Delivery Boy in Staff, or let riders take one order in the rider app first."));
      return;
    }
    if (!list.length) {
      grid.append(el("p", "ra-empty", "No rider with that name."));
      return;
    }
    for (const r of list) {
      const tile = el("button", "ra-rider");
      tile.type = "button";
      tile.setAttribute("role", "radio");
      const isCurrent = changing && r.name === order.deliveryBoyName;
      const on = chosen?.userId === r.userId;
      tile.classList.toggle("is-on", on);
      tile.setAttribute("aria-checked", on ? "true" : "false");
      if (isCurrent) tile.classList.add("is-current");
      tile.append(el("span", "ra-rider-name", r.name));
      const meta = isCurrent
        ? "Has it now"
        : r.onRoad > 0
          ? `${r.onRoad} on the road`
          : "Free";
      tile.append(el("span", `ra-rider-meta${r.onRoad > 0 ? "" : " is-free"}`, meta));
      if (!r.inRiderApp) tile.append(el("span", "ra-rider-tag", "POS only"));
      if (on) tile.title = "Tap again to unselect";
      tile.addEventListener("click", () => {
        if (isCurrent) return;
        // Tap the chosen rider again to unselect.
        chosen = chosen?.userId === r.userId ? null : r;
        error.hidden = true;
        paintRiders();
        paintSummary();
      });
      grid.append(tile);
    }
  }

  find.addEventListener("input", paintRiders);

  go.addEventListener("click", async () => {
    if (busy) return;
    if (!chosen) {
      error.textContent = "Choose a rider first.";
      error.hidden = false;
      return;
    }
    const list = selectedOrders();
    if (!list.length) {
      error.textContent = "Select at least one order.";
      error.hidden = false;
      return;
    }
    busy = true;
    go.disabled = true;
    go.textContent = "Giving…";
    const res = await api("/v1/delivery-assign", "POST", {
      riderUserId: chosen.userId,
      orderIds: list.map((o) => o.orderId),
      printSlip: printSlip && selectedOrders().length === 1,
    });
    busy = false;
    go.disabled = false;
    if (!res.ok) {
      error.textContent = res.json?.error || "Could not assign. Refresh and try again.";
      error.hidden = false;
      paintSummary();
      return;
    }
    const failed = (res.json?.slips || []).filter((s) => !s.printed);
    dlg.close();
    if (failed.length) window.alert(`Assigned. Rider copy not printed: ${failed[0].error || "printer problem"}`);
    await onRefresh();
  });

  paintOrders();
  paintSummary();
  dlg.addEventListener(
    "close",
    () => {
      if (returnFocus && typeof returnFocus.focus === "function") returnFocus.focus();
    },
    { once: true }
  );
  dlg.showModal();
  const res = await api("/v1/delivery-riders", "GET");
  if (!res.ok) {
    grid.replaceChildren(
      el(
        "p",
        "ra-error",
        res.status === 404
          ? "Rider list is not available. The POS server is still on the old version: restart it."
          : res.json?.error || "Could not load riders. Check the connection and try again."
      )
    );
    return;
  }
  riders = res.json?.riders || [];
  paintRiders();
}
