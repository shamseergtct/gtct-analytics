/*
 * "Remember me on this PC" — one-tap sign-in for cashier / staff (never admin).
 * Works on every page that has the standard sign-in form (#login-username,
 * #login-password, #login-btn). The device keeps a random key, never the
 * password; the server ends it on password change, user disabled, 30 days
 * unused, ✕ here, or Staff → "Sign out remembered devices".
 */
(function () {
  if (window.GTCTRememberLogin) return;
  window.GTCTRememberLogin = true;
  const KEY = "gtct.remembered.v1";

  function load() {
    try {
      const list = JSON.parse(localStorage.getItem(KEY) || "[]");
      return Array.isArray(list) ? list.filter((r) => r && r.token && r.userId) : [];
    } catch {
      return [];
    }
  }
  function save(list) {
    try {
      localStorage.setItem(KEY, JSON.stringify(list.slice(0, 12)));
    } catch {
      /* private mode / storage blocked: nothing remembered */
    }
  }
  function upsert(entry) {
    const list = load().filter((r) => r.userId !== entry.userId);
    list.unshift(entry);
    save(list);
  }
  function drop(userId) {
    save(load().filter((r) => r.userId !== userId));
  }

  let lastLoginUsername = "";
  // Add "remember" to password sign-ins and keep the key the server returns.
  const realFetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    const url = typeof input === "string" ? input : input?.url || "";
    const isLogin = /\/v1\/session\/login(\?|$)/.test(url) && String(init?.method || "").toUpperCase() === "POST";
    if (!isLogin || typeof init?.body !== "string") return realFetch(input, init);
    let body;
    try {
      body = JSON.parse(init.body);
    } catch {
      return realFetch(input, init);
    }
    if (!body || typeof body.password !== "string") return realFetch(input, init);
    const box = document.getElementById("gtct-remember-box");
    const wantRemember = Boolean(box && box.checked);
    lastLoginUsername = String(body.username || "");
    if (wantRemember) body.remember = true;
    const res = await realFetch(input, { ...init, body: JSON.stringify(body) });
    if (wantRemember && res.ok) {
      try {
        const json = await res.clone().json();
        if (json?.remembered?.token) {
          upsert({
            token: json.remembered.token,
            userId: json.remembered.userId,
            username: json.remembered.username,
            fullName: json.remembered.fullName,
            savedAt: Date.now(),
          });
        } else if (json?.rememberRefused) {
          setTimeout(() => window.alert(json.rememberRefused), 0);
        }
      } catch {
        /* response without JSON: nothing to remember */
      }
    }
    return res;
  };

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function showError(msg) {
    const err = document.getElementById("login-error");
    if (!err) return;
    err.hidden = !msg;
    err.textContent = msg || "";
  }

  async function signInAs(entry, btn) {
    btn.disabled = true;
    showError("");
    let res;
    let json = {};
    try {
      res = await realFetch("/v1/session/remembered", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ token: entry.token }),
      });
      json = await res.json().catch(() => ({}));
    } catch {
      btn.disabled = false;
      showError("Could not reach the POS. Check the connection and try again.");
      return;
    }
    if (res.ok) {
      location.reload();
      return;
    }
    btn.disabled = false;
    if (json.forget) {
      drop(entry.userId);
      render();
      const u = document.getElementById("login-username");
      if (u) u.value = entry.username || "";
      document.getElementById("login-password")?.focus();
    }
    showError(json.error || "Could not sign in. Use your password.");
  }

  async function forget(entry) {
    drop(entry.userId);
    render();
    try {
      await realFetch("/v1/session/remembered/forget", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: entry.token }),
      });
    } catch {
      /* forgotten on this device anyway */
    }
  }

  function render() {
    const form = document.getElementById("login-btn")?.closest(".login-form");
    if (!form) return;
    let box = form.querySelector(".gtct-remembered");
    if (!box) {
      box = el("div", "gtct-remembered");
      form.insertBefore(box, form.firstChild);
    }
    box.innerHTML = "";
    const list = load();
    box.hidden = !list.length;
    if (!list.length) return;
    box.append(el("p", "gtct-remembered-title", "Tap your name to sign in"));
    for (const entry of list) {
      const row = el("div", "gtct-remembered-row");
      const go = el("button", "btn primary gtct-remembered-go");
      go.type = "button";
      go.append(el("span", "gtct-remembered-name", entry.fullName || entry.username));
      if (entry.fullName && entry.username && entry.fullName.toLowerCase() !== entry.username.toLowerCase()) {
        go.append(el("small", "", entry.username));
      }
      go.addEventListener("click", () => void signInAs(entry, go));
      const x = el("button", "btn ghost gtct-remembered-x", "✕");
      x.type = "button";
      x.title = `Forget ${entry.fullName || entry.username} on this PC`;
      x.setAttribute("aria-label", x.title);
      x.addEventListener("click", () => {
        if (window.confirm(`Forget ${entry.fullName || entry.username} on this PC?`)) void forget(entry);
      });
      row.append(go, x);
      box.append(row);
    }
    box.append(el("p", "gtct-remembered-or", "or sign in with username and password"));
  }

  function addCheckbox() {
    const btn = document.getElementById("login-btn");
    if (!btn || document.getElementById("gtct-remember-box")) return;
    const label = el("label", "gtct-remember");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.id = "gtct-remember-box";
    label.append(cb, el("span", "", "Remember me on this PC"));
    label.append(el("small", "", "Cashier & staff only · 30 days · never the admin"));
    btn.parentNode.insertBefore(label, btn);
  }

  function addStyles() {
    if (document.getElementById("gtct-remember-css")) return;
    const st = document.createElement("style");
    st.id = "gtct-remember-css";
    st.textContent = `
      .gtct-remembered{display:grid;gap:8px;margin:0 0 14px}
      .gtct-remembered[hidden]{display:none}
      .gtct-remembered-title{margin:0;font-weight:700;color:#0f172a}
      .gtct-remembered-row{display:flex;gap:8px;align-items:stretch}
      .gtct-remembered-go{flex:1;display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:12px 16px;text-align:left;min-height:52px}
      .gtct-remembered-name{font-size:17px;font-weight:700}
      .gtct-remembered-go small{opacity:.8;font-weight:500}
      .gtct-remembered-x{min-width:48px;font-size:18px}
      .gtct-remembered-or{margin:6px 0 0;text-align:center;color:#64748b;font-size:13px}
      .gtct-remember{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;margin:4px 0 12px;cursor:pointer;font-weight:600}
      .gtct-remember input{width:20px;height:20px;margin:0}
      .gtct-remember small{flex-basis:100%;margin-left:30px;color:#64748b;font-weight:500}
    `;
    document.head.appendChild(st);
  }

  function start() {
    if (!document.getElementById("login-btn")) return;
    addStyles();
    addCheckbox();
    render();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
