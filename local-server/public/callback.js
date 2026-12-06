/**
 * ↩ Call back window (order Details, delivery orders with a rider). Admin or cashier.
 *
 *   Change rider · Edit order · Change payment · Undo delivered
 *
 * openCallback({ order, api, onDone })
 *   order.deliveryCallback = { available, delivered, riders, riderReported, blocker, paymentBlocker }
 */
import { openDeliveredPayment } from "./deliveredPay.js?v=2";

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function ensureDialog() {
  for (const href of ["/paymentEdit.css?v=8", "/callback.css?v=1"]) {
    const base = href.split("?")[0];
    if ([...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => (l.getAttribute("href") || "").split("?")[0] === base)) continue;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    document.head.append(link);
  }
  let dlg = document.getElementById("callback-dialog");
  if (dlg) return dlg;
  dlg = el("dialog", "pe-dialog cb-dialog");
  dlg.id = "callback-dialog";
  dlg.setAttribute("aria-labelledby", "cb-title");
  document.body.append(dlg);
  return dlg;
}

const REASONS = {
  CHANGE_RIDER: ["Wrong rider", "Rider busy", "Rider not answering", "Customer asked"],
  EDIT_ORDER: ["Customer changed the order", "Wrong item", "Add or remove items", "Address changed"],
  CHANGE_PAYMENT: ["Paid by bank", "Paid at shop", "Put on credit", "Wrong payment marked"],
  UNDO_DELIVERED: ["Marked delivered by mistake", "Customer not reached", "Rider still on the way"],
};

const REPORTED = {
  CASH_WITH_BOY: "cash with rider",
  SHOP_PAID_REPORTED: "paid at shop",
  CREDIT_REPORTED: "credit",
  PARTIAL_SHOP: "multiple payment",
};

export function openCallback({ order, api, onDone }) {
  const dlg = ensureDialog();
  const opts = order.deliveryCallback || {};
  const delivered = Boolean(opts.delivered);
  const riderName = order.deliveryBoyName || "the rider";
  const riders = Array.isArray(opts.riders) ? opts.riders : [];
  let kind = riders.length ? "CHANGE_RIDER" : "EDIT_ORDER";
  let newRider = "";
  let busy = false;

  const panel = el("div", "pe-panel");
  dlg.replaceChildren(panel);
  const head = el("header", "pe-head");
  const hm = el("div", "");
  const t = el("h2", "pe-title", "↩ Call back · what do you need to change?");
  t.id = "cb-title";
  hm.append(
    t,
    el(
      "p",
      "pe-sub",
      [
        order.tokenNumber != null ? `#${String(order.tokenNumber).padStart(3, "0")}` : "",
        order.orderNumber,
        order.deliveryBoyName ? `Rider ${order.deliveryBoyName}` : "",
        delivered ? "Delivered" : "Out for delivery",
        opts.riderReported ? `Reported: ${REPORTED[opts.riderReported] || opts.riderReported}` : "",
      ]
        .filter(Boolean)
        .join(" · ")
    )
  );
  const x = el("button", "btn ghost pe-x", "✕");
  x.type = "button";
  x.setAttribute("aria-label", "Close");
  x.addEventListener("click", () => {
    if (!busy) dlg.close();
  });
  head.append(hm, x);
  panel.append(head);

  // Money already moved: say exactly what to undo, with a way there.
  if (opts.blocker) {
    panel.append(el("p", "pe-blocked", opts.blocker));
    const actions = el("div", "pe-actions");
    const ok = el("button", "btn ghost", "Close");
    ok.type = "button";
    ok.addEventListener("click", () => dlg.close());
    const open = el("a", "btn primary", "Open Rider cash");
    open.href = "/delivery-cash.html";
    actions.append(ok, open);
    panel.append(actions);
    if (!dlg.open) dlg.showModal();
    return;
  }

  // ---- what to change
  const grid = el("div", "cb-grid");
  grid.setAttribute("role", "radiogroup");
  grid.setAttribute("aria-label", "What do you need to change");
  const choices = [
    ["CHANGE_RIDER", "🛵 Change rider", riders.length ? "Give it to another rider" : "No other active rider", riders.length > 0],
    ["EDIT_ORDER", "✎ Edit order", "Back to Pending, then edit", true],
    ["CHANGE_PAYMENT", "💵 Change payment", opts.paymentBlocker || "Rider cash, shop, bank, credit", !opts.paymentBlocker],
    ["UNDO_DELIVERED", "↩ Undo delivered", delivered ? `Out for delivery again with ${riderName}` : "Only when delivered", delivered],
  ];
  for (const [value, title, text, enabled] of choices) {
    const lab = el("label", `cb-opt${enabled ? "" : " is-off"}`);
    const r = el("input", "");
    r.type = "radio";
    r.name = "cb-kind";
    r.value = value;
    r.disabled = !enabled;
    r.checked = value === kind;
    r.addEventListener("change", () => {
      if (!r.checked) return;
      kind = value;
      reasonInput.value = "";
      paint();
    });
    const body = el("span", "cb-opt-body");
    body.append(el("strong", "", title), el("span", "", text));
    lab.append(r, body);
    grid.append(lab);
  }
  panel.append(grid);

  // ---- change rider: pick the new rider
  const riderBox = el("div", "cb-section");
  riderBox.append(el("p", "pe-label", "New rider"));
  const riderChips = el("div", "pe-chips");
  for (const rd of riders) {
    const b = el("button", "pe-chip", `${rd.name} · ${rd.onRoad || 0} out`);
    b.type = "button";
    b.addEventListener("click", () => {
      newRider = rd.userId;
      riderChips.querySelectorAll(".pe-chip").forEach((c) => c.classList.toggle("is-on", c === b));
      paint();
    });
    riderChips.append(b);
  }
  riderBox.append(riderChips);
  panel.append(riderBox);

  // ---- reason
  panel.append(el("p", "pe-label", "Reason (required)"));
  const reasonChips = el("div", "pe-chips");
  const reasonInput = el("input", "pe-reason-input");
  reasonInput.placeholder = "Reason";
  reasonInput.maxLength = 200;
  panel.append(reasonChips, reasonInput);

  const hint = el("p", "pe-hint cb-hint", "");
  const err = el("p", "pe-error");
  err.hidden = true;
  panel.append(hint, err);
  const actions = el("div", "pe-actions");
  const cancel = el("button", "btn ghost", "Cancel");
  cancel.type = "button";
  cancel.addEventListener("click", () => {
    if (!busy) dlg.close();
  });
  const go = el("button", "btn primary", "");
  go.type = "button";
  actions.append(cancel, go);
  panel.append(actions);

  function paintReasons() {
    reasonChips.replaceChildren();
    for (const r of REASONS[kind] || []) {
      const b = el("button", "pe-chip", r);
      b.type = "button";
      b.classList.toggle("is-on", reasonInput.value === r);
      b.addEventListener("click", () => {
        reasonInput.value = r;
        paint();
      });
      reasonChips.append(b);
    }
  }

  function paint() {
    riderBox.hidden = kind !== "CHANGE_RIDER";
    paintReasons();
    const picked = riders.find((r) => r.userId === newRider);
    const reported = opts.riderReported ? ` ${riderName}'s payment report is cleared.` : "";
    hint.textContent =
      kind === "CHANGE_RIDER"
        ? picked
          ? `${picked.name} gets the order as "Assigned by shop" and it leaves ${riderName}'s app.${reported}`
          : "Choose the new rider."
        : kind === "EDIT_ORDER"
          ? `Takes it from ${riderName}. The order goes back to Pending and the edit screen opens. Assign a rider again after saving.${reported}`
          : kind === "CHANGE_PAYMENT"
            ? `Next you choose how it was paid. It replaces what was recorded before. ${riderName} keeps the order.`
            : `Back to Out for delivery with ${riderName}.`;
    const reasonOk = reasonInput.value.trim().length >= 3;
    go.disabled = busy || !reasonOk || (kind === "CHANGE_RIDER" && !picked);
    go.textContent = busy
      ? "Saving…"
      : kind === "CHANGE_RIDER"
        ? picked ? `Give to ${picked.name}` : "Change rider"
        : kind === "EDIT_ORDER"
          ? "Take back & edit"
          : kind === "CHANGE_PAYMENT"
            ? "Next: payment"
            : "Undo delivered";
  }
  reasonInput.addEventListener("input", paint);

  const post = (body) => api(`/v1/orders/${encodeURIComponent(order.orderId)}/delivery-callback`, "POST", body);
  const failText = (res) =>
    res.status === 404 && !res.json?.code
      ? "The POS server is running an older version. Restart the POS server, then try again."
      : res.json?.error || "Could not save. Refresh and try again.";

  go.addEventListener("click", async () => {
    if (busy) return;
    const reason = reasonInput.value.trim();
    err.hidden = true;
    if (kind === "CHANGE_PAYMENT") {
      // Second step: the same payment window as Mark delivered.
      dlg.close();
      await openDeliveredPayment({
        orders: [{ orderId: order.orderId }],
        mode: "change",
        api,
        submit: (payment) => post({ kind, reason, payment }),
        onDone: async () => {
          if (onDone) await onDone({ kind });
        },
      });
      return;
    }
    busy = true;
    paint();
    const res = await post({ kind, reason, ...(kind === "CHANGE_RIDER" ? { riderUserId: newRider } : {}) });
    busy = false;
    paint();
    if (!res.ok) {
      err.hidden = false;
      err.textContent = failText(res);
      return;
    }
    dlg.close();
    if (kind === "EDIT_ORDER") {
      window.location.href = `/?editOrder=${encodeURIComponent(order.orderId)}`;
      return;
    }
    if (onDone) await onDone(res.json);
  });

  paint();
  if (!dlg.open) dlg.showModal();
}
