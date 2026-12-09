/**
 * Asked AFTER something is saved: "Print?". Nothing is pre-selected - the
 * cashier must tap Yes or No (Enter / Esc do nothing).
 *
 * askPrint({ title, sub, question, choices: [{ key, label }] })
 *   -> Promise<null | { [key]: true|false }>   (null = No)
 * Choices are switches that start ON; Yes prints the ones left on.
 */
function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

const CSS = `
.gp-ask{border:0;border-radius:16px;padding:0;max-width:420px;width:calc(100vw - 32px);box-shadow:0 18px 50px rgba(0,0,0,.25);font:inherit}
.gp-ask::backdrop{background:rgba(15,23,42,.45)}
.gp-ask .gp-body{padding:1.2rem 1.25rem 1rem}
.gp-ask .gp-title{margin:0;font-size:1.15rem;font-weight:800;color:#27500a}
.gp-ask .gp-sub{margin:.2rem 0 .6rem;color:#475569;font-size:.95rem}
.gp-ask .gp-q{margin:.4rem 0 .7rem;font-size:1.15rem;font-weight:750;color:#0f172a}
.gp-ask .gp-sw{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:.65rem .1rem;border-top:1px solid #e2e8f0;font-weight:650;cursor:pointer}
.gp-ask .gp-sw input{appearance:none;-webkit-appearance:none;width:44px;height:26px;border-radius:99px;background:#cfd8e3;position:relative;margin:0;cursor:pointer;flex:0 0 auto}
.gp-ask .gp-sw input::after{content:"";position:absolute;top:3px;left:3px;width:20px;height:20px;border-radius:50%;background:#fff;transition:left .15s;box-shadow:0 1px 2px rgba(0,0,0,.2)}
.gp-ask .gp-sw input:checked{background:#378add}
.gp-ask .gp-sw input:checked::after{left:21px}
.gp-ask .gp-actions{display:grid;grid-template-columns:1fr 1fr;gap:.6rem;margin-top:.9rem}
.gp-ask .gp-actions button{min-height:52px;border-radius:12px;font:inherit;font-weight:750;font-size:1.05rem;cursor:pointer;border:1px solid #cbd5e1;background:#fff;color:#0f172a}
.gp-ask .gp-actions button:focus{outline:none}
.gp-ask .gp-actions button:focus-visible{outline:3px solid #85b7eb}
.gp-ask .gp-actions button[disabled]{opacity:.5;cursor:default}`;

export function askPrint({ title = "Saved", sub = "", question = "Print now?", choices = [] } = {}) {
  if (!document.getElementById("gp-ask-css")) {
    const s = document.createElement("style");
    s.id = "gp-ask-css";
    s.textContent = CSS;
    document.head.append(s);
  }
  let dlg = document.getElementById("gp-ask");
  if (!dlg) {
    dlg = el("dialog", "gp-ask");
    dlg.id = "gp-ask";
    document.body.append(dlg);
  }
  const body = el("div", "gp-body");
  body.append(el("p", "gp-title", `✓ ${title}`));
  if (sub) body.append(el("p", "gp-sub", sub));
  body.append(el("p", "gp-q", question));
  const sw = new Map();
  for (const c of choices) {
    const row = el("label", "gp-sw");
    const input = el("input", "");
    input.type = "checkbox";
    input.setAttribute("role", "switch");
    input.checked = c.on !== false;
    input.tabIndex = -1;
    row.append(el("span", "", c.label), input);
    body.append(row);
    sw.set(c.key, input);
  }
  const actions = el("div", "gp-actions");
  const no = el("button", "gp-no", "No");
  no.type = "button";
  const yes = el("button", "gp-yes", "Yes, print");
  yes.type = "button";
  actions.append(no, yes);
  body.append(actions);
  dlg.replaceChildren(body);
  const paintYes = () => {
    yes.disabled = sw.size > 0 && ![...sw.values()].some((i) => i.checked);
  };
  sw.forEach((i) => i.addEventListener("change", paintYes));
  paintYes();
  return new Promise((resolve) => {
    const done = (v) => {
      dlg.removeEventListener("cancel", onCancel);
      dlg.removeEventListener("keydown", onKey, true);
      if (dlg.open) dlg.close();
      resolve(v);
    };
    // No keyboard shortcut: the cashier taps Yes or No.
    const onCancel = (e) => e.preventDefault();
    const onKey = (e) => {
      if (e.key === "Enter" || e.key === " ") e.preventDefault();
    };
    dlg.addEventListener("cancel", onCancel);
    dlg.addEventListener("keydown", onKey, true);
    no.addEventListener("click", () => done(null));
    yes.addEventListener("click", () => {
      const out = {};
      sw.forEach((i, k) => { out[k] = i.checked; });
      done(out);
    });
    dlg.showModal();
    // Nothing selected: take focus off the buttons.
    body.tabIndex = -1;
    body.focus();
  });
}
