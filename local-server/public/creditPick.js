/**
 * Credit customer picker for a bill with no customer (Pay + Collected, Edit payment).
 * Search by phone / C-number / name, or add a new customer; shows the choice with "Change".
 */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export const customerText = (c) => (c ? [c.customerCode, c.name, c.phone].filter(Boolean).join(" · ") : "");

/**
 * @param {{ api: Function, initial?: object|null, onChange?: Function }} opts
 *   api(path, method, body) => { ok, status, json }
 * @returns {{ node: HTMLElement, customer: () => object|null, setDisabled: (b: boolean) => void }}
 */
export function createCreditPicker({ api, initial = null, onChange = () => {} }) {
  let current = initial && initial.customerId ? { ...initial } : null;
  const pick = el("div", "pc-credit-pick");
  const selected = el("div", "pc-credit-selected");
  const name = el("span", "", "");
  const change = el("button", "btn ghost", "Change");
  change.type = "button";
  selected.append(name, change);
  const search = el("input", "pe-amount");
  search.type = "search";
  search.autocomplete = "off";
  search.placeholder = "Credit customer: phone, C-no or name";
  const results = el("div", "pc-credit-results");
  const newToggle = el("button", "btn ghost", "+ New customer");
  newToggle.type = "button";
  const newBox = el("div", "pc-credit-new");
  const newName = el("input", "pe-amount");
  newName.placeholder = "Customer name";
  newName.maxLength = 120;
  const newPhone = el("input", "pe-amount");
  newPhone.type = "tel";
  newPhone.placeholder = "Phone number";
  newPhone.maxLength = 30;
  const newSave = el("button", "btn ghost", "Save customer");
  newSave.type = "button";
  newBox.append(newName, newPhone, newSave);
  newBox.hidden = true;
  const error = el("p", "pe-error", "");
  error.hidden = true;
  pick.append(selected, search, results, newToggle, newBox, error);

  function render() {
    selected.hidden = !current;
    name.textContent = customerText(current);
    for (const n of [search, results, newToggle]) n.hidden = Boolean(current);
    if (current) newBox.hidden = true;
  }
  function choose(c) {
    current = { customerId: c.customerId, name: c.name || "", phone: c.phone || "", customerCode: c.customerCode || "" };
    search.value = "";
    results.replaceChildren();
    error.hidden = true;
    render();
    onChange(current);
  }
  let seq = 0;
  let timer = null;
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = search.value.trim();
      const mine = ++seq;
      if (!q) {
        results.replaceChildren();
        return;
      }
      const by = /^[cC]?-?\d/.test(q) || /^\+?\d/.test(q) ? "phone" : "name";
      const res = await api(`/v1/customers?q=${encodeURIComponent(q)}&by=${by}`, "GET");
      if (mine !== seq) return;
      const list = res.ok ? res.json?.customers || [] : [];
      results.replaceChildren();
      if (!list.length) results.append(el("p", "pe-hint", "No customer found. Use + New customer."));
      for (const c of list.slice(0, 8)) {
        const b = el("button", "btn ghost pc-credit-hit", customerText(c));
        b.type = "button";
        b.addEventListener("click", () => choose(c));
        results.append(b);
      }
    }, 250);
  });
  change.addEventListener("click", () => {
    current = null;
    render();
    onChange(null);
    search.focus();
  });
  newToggle.addEventListener("click", () => {
    newBox.hidden = !newBox.hidden;
    if (!newBox.hidden) newName.focus();
  });
  newSave.addEventListener("click", async () => {
    const n = newName.value.trim();
    const p = newPhone.value.trim();
    error.hidden = true;
    if (!n || !p) {
      error.hidden = false;
      error.textContent = "Enter customer name and phone.";
      return;
    }
    newSave.disabled = true;
    const res = await api("/v1/customers", "POST", { name: n, phone: p });
    newSave.disabled = false;
    if (res.json?.customer && (res.ok || res.status === 409)) choose(res.json.customer);
    else {
      error.hidden = false;
      error.textContent = res.json?.error || "Could not save the customer.";
    }
  });
  render();
  return {
    node: pick,
    customer: () => current,
    setDisabled(off) {
      for (const n of pick.querySelectorAll("input, button")) n.disabled = Boolean(off);
    },
  };
}
