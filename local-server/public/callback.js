/**
 * Admin ↩ Call back window (order Details, delivery orders with a rider).
 *
 * openCallback({ order, api, onDone })
 *   order.deliveryCallback = { available, delivered, canUndoDelivered, blocker }
 */
function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function ensureDialog() {
  if (![...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => /paymentEdit\.css/.test(l.href))) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/paymentEdit.css?v=8";
    document.head.append(link);
  }
  let dlg = document.getElementById("callback-dialog");
  if (dlg) return dlg;
  dlg = el("dialog", "pe-dialog");
  dlg.id = "callback-dialog";
  dlg.setAttribute("aria-labelledby", "cb-title");
  document.body.append(dlg);
  return dlg;
}

const REASONS = ["Marked delivered by mistake", "Wrong rider", "Customer not reached", "Order to be changed"];

export function openCallback({ order, api, onDone }) {
  const dlg = ensureDialog();
  const opts = order.deliveryCallback || {};
  const delivered = Boolean(opts.delivered);
  let kind = delivered ? "UNDO_DELIVERED" : "RECALL";
  let busy = false;

  const panel = el("div", "pe-panel");
  dlg.replaceChildren(panel);
  const head = el("header", "pe-head");
  const hm = el("div", "");
  const t = el("h2", "pe-title", "↩ Call back");
  t.id = "cb-title";
  hm.append(
    t,
    el(
      "p",
      "pe-sub",
      [order.tokenNumber != null ? `#${String(order.tokenNumber).padStart(3, "0")}` : "", order.orderNumber, order.deliveryBoyName ? `Rider: ${order.deliveryBoyName}` : ""]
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

  if (opts.blocker) {
    panel.append(el("p", "pe-error", opts.blocker));
    const ok = el("button", "btn primary pe-full", "OK");
    ok.type = "button";
    ok.addEventListener("click", () => dlg.close());
    panel.append(ok);
    if (!dlg.open) dlg.showModal();
    return;
  }

  const choices = el("div", "cb-choices");
  const choice = (value, title, text, enabled) => {
    const lab = el("label", `cb-choice${enabled ? "" : " is-off"}`);
    const r = el("input", "");
    r.type = "radio";
    r.name = "cb-kind";
    r.value = value;
    r.disabled = !enabled;
    r.checked = kind === value;
    r.addEventListener("change", () => {
      if (r.checked) kind = value;
    });
    const body = el("span", "cb-choice-body");
    body.append(el("strong", "", title), el("span", "", text));
    lab.append(r, body);
    choices.append(lab);
  };
  choice(
    "UNDO_DELIVERED",
    "↩ Undo delivered",
    delivered ? `Back to Out for delivery with ${order.deliveryBoyName || "the same rider"}.` : "Only when the order is marked delivered.",
    delivered
  );
  choice(
    "RECALL",
    "↩ Call back from rider",
    `Remove ${order.deliveryBoyName || "the rider"}${delivered ? " and the Delivered mark" : ""}. The order goes back to Ready for delivery, to assign again.`,
    true
  );
  panel.append(choices);

  panel.append(el("p", "pe-label", "Reason (required)"));
  const chips = el("div", "pe-chips");
  const reason = el("input", "pe-reason-input");
  reason.placeholder = "Reason";
  reason.maxLength = 200;
  for (const r of REASONS) {
    const b = el("button", "pe-chip", r);
    b.type = "button";
    b.addEventListener("click", () => {
      reason.value = r;
      chips.querySelectorAll(".pe-chip").forEach((c) => c.classList.toggle("is-on", c === b));
      sync();
    });
    chips.append(b);
  }
  panel.append(chips, reason);
  panel.append(el("p", "pe-hint", "Orders, Rider cash, Reports and the rider's app all update."));

  const err = el("p", "pe-error");
  err.hidden = true;
  panel.append(err);
  const actions = el("div", "pe-actions");
  const cancel = el("button", "btn ghost", "Cancel");
  cancel.type = "button";
  cancel.addEventListener("click", () => {
    if (!busy) dlg.close();
  });
  const go = el("button", "btn primary", "Call back");
  go.type = "button";
  actions.append(cancel, go);
  panel.append(actions);

  function sync() {
    go.disabled = busy || reason.value.trim().length < 3;
  }
  reason.addEventListener("input", sync);
  go.addEventListener("click", async () => {
    busy = true;
    sync();
    err.hidden = true;
    const res = await api(`/v1/orders/${encodeURIComponent(order.orderId)}/delivery-callback`, "POST", { kind, reason: reason.value.trim() });
    busy = false;
    sync();
    if (!res.ok) {
      err.hidden = false;
      err.textContent =
        res.status === 404 && !res.json?.code
          ? "The POS server is running an older version. Restart the POS server, then try again."
          : res.json?.error || "Could not call back the order.";
      return;
    }
    dlg.close();
    if (onDone) await onDone(res.json);
  });
  sync();
  if (!dlg.open) dlg.showModal();
  setTimeout(() => reason.focus(), 30);
}
