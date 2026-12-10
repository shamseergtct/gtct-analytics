// Super Admin → POS licences: plans, prices per currency, each shop's licence and payments.
// Talks only to the licensing callables in functions/index.js (super_admin only).
import { useEffect, useMemo, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../../firebase";
import PosBackups from "./PosBackups.jsx";

const PLAN_IDS = ["starter", "standard", "pro"];
const STATE_LABEL = {
  none: "No licence (trial)",
  active: "Active",
  due: "Due soon",
  grace: "Grace",
  readonly: "Read-only",
  stopped: "Stopped",
};
const STATE_CLASS = {
  none: "bg-slate-800 text-slate-300 border-slate-700",
  active: "bg-emerald-950/50 text-emerald-200 border-emerald-900",
  due: "bg-amber-950/50 text-amber-200 border-amber-900",
  grace: "bg-orange-950/50 text-orange-200 border-orange-900",
  readonly: "bg-red-950/50 text-red-200 border-red-900",
  stopped: "bg-red-950/50 text-red-200 border-red-900",
};
const COMMON_CURRENCIES = { BHD: 3, SAR: 2, AED: 2, QAR: 2, KWD: 3, OMR: 3, INR: 2, USD: 2 };

const call = (name, data) => httpsCallable(functions, name)(data || {}).then((r) => r.data);

function fmtMoney(amount, currency, decimals) {
  const n = Number(amount || 0);
  return `${currency} ${n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

function fmtDay(day) {
  if (!day) return "—";
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(d.getTime())
    ? d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" })
    : day;
}

function ago(ms) {
  if (!ms) return "never";
  const m = Math.round((Date.now() - Number(ms)) / 60000);
  if (m < 2) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

const input = "p-2 rounded bg-slate-950 border border-slate-800 text-sm";
const btn = "px-3 py-2 rounded border border-slate-700 hover:bg-slate-800 text-sm disabled:opacity-50";
const btnPrimary = "px-3 py-2 rounded border border-sky-700 bg-sky-900/40 hover:bg-sky-900/70 text-sky-100 text-sm disabled:opacity-50";

export default function PosLicences() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [summary, setSummary] = useState(null);
  const [version, setVersion] = useState(0);

  async function load() {
    setLoading(true);
    setErr("");
    try {
      const [d, s] = await Promise.all([call("getPosLicensing"), call("posPaymentSummary")]);
      setData(d);
      setSummary(s);
      setVersion((v) => v + 1);
    } catch (e) {
      setErr(e?.message || "Could not load licences.");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);

  const shops = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.shops || []).filter((s) => !q || s.name.toLowerCase().includes(q) || s.clientId.toLowerCase().includes(q));
  }, [data, search]);
  const selected = (data?.shops || []).find((s) => s.clientId === selectedId) || null;

  const flash = (text) => {
    setMsg(text);
    setErr("");
    setTimeout(() => setMsg(""), 5000);
  };

  return (
    <div className="space-y-5">
      {err && <div className="text-sm text-red-200 bg-red-950/40 border border-red-900 rounded-xl p-2">{err}</div>}
      {msg && <div className="text-sm text-emerald-200 bg-emerald-950/30 border border-emerald-900/40 rounded-xl p-2">{msg}</div>}

      {summary && (
        <div className="grid sm:grid-cols-3 gap-3">
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div className="text-xs opacity-70">Payments this month</div>
            <div className="text-xl font-semibold">{summary.count}</div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div className="text-xs opacity-70">Income this month (per currency)</div>
            <div className="text-sm mt-1">
              {Object.keys(summary.byCurrency || {}).length
                ? Object.entries(summary.byCurrency).map(([c, v]) => (
                    <div key={c}>{fmtMoney(v, c, data?.currencies?.[c]?.decimals ?? COMMON_CURRENCIES[c] ?? 2)}</div>
                  ))
                : "—"}
            </div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div className="text-xs opacity-70">Received in INR this month</div>
            <div className="text-xl font-semibold">₹ {Number(summary.inrReceived || 0).toLocaleString("en-IN")}</div>
          </div>
        </div>
      )}

      <div className="grid lg:grid-cols-2 gap-5">
        <div className="space-y-3">
          <ShopPicker shops={data?.shops || []} selectedId={selectedId} onPick={setSelectedId} />
          {selected ? (
            <>
              <ShopLicence key={selected.clientId} shop={selected} cfg={data} version={version} onSaved={async (text) => { flash(text); await load(); }} onError={setErr} />
              <PosBackups clientId={selected.clientId} />
            </>
          ) : (
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 text-sm opacity-70">Search and pick a shop above (or tap one in the list below) to record a payment or change its licence.</div>
          )}
        </div>
        {data && <PlanSettings cfg={data} onSaved={async () => { flash("Plans saved."); await load(); }} onError={setErr} />}
      </div>

      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
        <div className="flex items-center justify-between gap-3 mb-3 flex-wrap">
          <div className="font-semibold">Shops</div>
          <div className="flex gap-2">
            <input className={`${input} w-56`} placeholder="Search shop" value={search} onChange={(e) => setSearch(e.target.value)} />
            <button className={btn} onClick={() => void load()} disabled={loading}>
              {loading ? "Loading…" : "Refresh"}
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left opacity-70">
                <th className="py-2 pr-3">Shop</th>
                <th className="pr-3">Plan</th>
                <th className="pr-3">Billing</th>
                <th className="pr-3">Paid until</th>
                <th className="pr-3">Status</th>
                <th className="pr-3">Main PC</th>
              </tr>
            </thead>
            <tbody>
              {shops.map((s) => (
                <tr
                  key={s.clientId}
                  className={`border-t border-slate-800 cursor-pointer hover:bg-slate-800/50 ${selectedId === s.clientId ? "bg-slate-800/60" : ""}`}
                  onClick={() => {
                    setSelectedId(s.clientId);
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                >
                  <td className="py-2 pr-3">
                    <div className="font-medium">{s.name}</div>
                    <div className="text-xs opacity-60">{s.clientId}</div>
                  </td>
                  <td className="pr-3">{s.licence ? data.plans[s.licence.plan]?.name || s.licence.plan : "—"}</td>
                  <td className="pr-3 capitalize">{s.licence?.billing || "—"}</td>
                  <td className="pr-3">{fmtDay(s.licence?.paidUntil)}</td>
                  <td className="pr-3">
                    <span className={`px-2 py-0.5 rounded border text-xs ${STATE_CLASS[s.state] || ""}`}>{STATE_LABEL[s.state] || s.state}</span>
                  </td>
                  <td className="pr-3 text-xs opacity-80">
                    {s.device ? `Activated · seen ${ago(s.device.lastSeenAt)}` : "Not activated"}
                    {s.licence?.lastCheckAt ? ` · licence checked ${ago(s.licence.lastCheckAt)}` : ""}
                  </td>
                </tr>
              ))}
              {!shops.length && (
                <tr>
                  <td colSpan={6} className="py-4 opacity-70">
                    {loading ? "Loading…" : "No shops found."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

    </div>
  );
}

/** Type to find a shop by name or id; pick it to open its licence card. */
function ShopPicker({ shops, selectedId, onPick }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const selected = shops.find((s) => s.clientId === selectedId);
  const matches = useMemo(() => {
    const t = q.trim().toLowerCase();
    return shops.filter((s) => !t || s.name.toLowerCase().includes(t) || s.clientId.toLowerCase().includes(t)).slice(0, 12);
  }, [shops, q]);
  return (
    <div className="relative">
      <input
        className={`${input} w-full`}
        placeholder={selected ? `${selected.name} — type to pick another shop` : "Select shop: type a name or ID"}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && matches[0]) {
            onPick(matches[0].clientId);
            setQ("");
            setOpen(false);
          }
          if (e.key === "Escape") setOpen(false);
        }}
      />
      {open && (
        <div className="absolute z-20 mt-1 w-full max-h-80 overflow-auto rounded-xl border border-slate-700 bg-slate-950 shadow-xl">
          {matches.length ? (
            matches.map((s) => (
              <button
                key={s.clientId}
                type="button"
                className={`w-full text-left px-3 py-2 hover:bg-slate-800 flex items-center justify-between gap-3 ${s.clientId === selectedId ? "bg-slate-800/70" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onPick(s.clientId);
                  setQ("");
                  setOpen(false);
                }}
              >
                <span>
                  <span className="font-medium">{s.name}</span>
                  <span className="block text-xs opacity-60">{s.clientId}{s.device ? " · main PC activated" : ""}</span>
                </span>
                <span className={`px-2 py-0.5 rounded border text-xs whitespace-nowrap ${STATE_CLASS[s.state] || ""}`}>{STATE_LABEL[s.state] || s.state}</span>
              </button>
            ))
          ) : (
            <div className="px-3 py-2 text-sm opacity-70">No shop matches “{q}”.</div>
          )}
        </div>
      )}
    </div>
  );
}

function ShopLicence({ shop, cfg, version, onSaved, onError }) {
  const lic = shop.licence;
  const defaultCurrency = lic?.currency || shop.shopCurrency || "USD";
  const [plan, setPlan] = useState(lic?.plan || "standard");
  const [period, setPeriod] = useState(lic?.billing === "monthly" ? "month" : "year");
  const [currency, setCurrency] = useState(defaultCurrency);
  const cur = cfg.currencies?.[currency];
  const decimals = cur?.decimals ?? COMMON_CURRENCIES[currency] ?? 2;
  const listPrice = cur?.prices?.[plan]?.[period === "year" ? "yearly" : "monthly"];
  const [amount, setAmount] = useState("");
  const [inr, setInr] = useState("");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [payments, setPayments] = useState(null);
  const [edit, setEdit] = useState(false);
  const [editPaidUntil, setEditPaidUntil] = useState(lic?.paidUntil || "");
  const [code, setCode] = useState(null);

  useEffect(() => {
    setAmount(listPrice != null ? String(listPrice) : "");
  }, [plan, period, currency, listPrice]);
  useEffect(() => {
    call("listPosPayments", { clientId: shop.clientId })
      .then((r) => setPayments(r.payments || []))
      .catch(() => setPayments([]));
  }, [shop.clientId, version]);

  const today = cfg.today;
  const from = lic?.paidUntil && lic.paidUntil >= today ? lic.paidUntil : today;
  const preview = (() => {
    const [y, m, d] = from.split("-").map(Number);
    const t = new Date(Date.UTC(y, m - 1 + (period === "year" ? 12 : 1), 1));
    const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
    t.setUTCDate(Math.min(d, last));
    return t.toISOString().slice(0, 10);
  })();
  const tax = Number(cur?.taxPercent || 0);

  async function run(fn, okText) {
    setBusy(true);
    onError("");
    try {
      const r = await fn();
      await onSaved(typeof okText === "function" ? okText(r) : okText);
      return r;
    } catch (e) {
      onError(e?.message || "Could not save.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-4">
      <div>
        <div className="font-semibold">{shop.name}</div>
        <div className="text-xs opacity-70">
          {lic ? `${cfg.plans[lic.plan]?.name || lic.plan} · ${lic.billing} · ${lic.currency} · paid until ${fmtDay(lic.paidUntil)}` : "No licence yet — the POS runs its 14-day trial."}
        </div>
      </div>

      <div className="space-y-2">
        <div className="text-sm font-medium">Record payment</div>
        <div className="flex gap-2 flex-wrap">
          <select className={input} value={plan} onChange={(e) => setPlan(e.target.value)}>
            {PLAN_IDS.map((id) => (
              <option key={id} value={id}>{cfg.plans[id]?.name || id}</option>
            ))}
          </select>
          <select className={input} value={period} onChange={(e) => setPeriod(e.target.value)}>
            <option value="month">1 month</option>
            <option value="year">1 year</option>
          </select>
          <select className={input} value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {[...new Set([...Object.keys(cfg.currencies || {}), ...Object.keys(COMMON_CURRENCIES), defaultCurrency])].map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </div>
        <div className="flex gap-2 flex-wrap">
          <input className={`${input} w-36`} inputMode="decimal" placeholder={`Amount (${currency})`} value={amount} onChange={(e) => setAmount(e.target.value)} />
          <input className={`${input} w-36`} inputMode="decimal" placeholder="Received in INR" value={inr} onChange={(e) => setInr(e.target.value)} />
          <input className={`${input} flex-1 min-w-40`} placeholder="Reference / note" value={reference} onChange={(e) => setReference(e.target.value)} />
        </div>
        <div className="text-xs opacity-80">
          {listPrice != null ? `List price ${fmtMoney(listPrice, currency, decimals)}` : `No ${currency} price set for this plan yet`}
          {tax > 0 && amount !== "" ? ` · incl. tax ${tax}%: ${fmtMoney(Number(amount) * (1 + tax / 100), currency, decimals)}` : ""}
          {` · New paid-until: `}
          <b>{fmtDay(preview)}</b>
        </div>
        <button
          className={btnPrimary}
          disabled={busy || amount === "" || !Number.isFinite(Number(amount))}
          onClick={() =>
            void run(
              () => call("recordPosPayment", { clientId: shop.clientId, plan, period, currency, amount: Number(amount), inrReceived: inr === "" ? null : Number(inr), reference }),
              (r) => `${shop.name}: payment saved, paid until ${fmtDay(r.paidUntil)}.`
            ).then((r) => {
              if (r) {
                setInr("");
                setReference("");
              }
            })
          }
        >
          Save payment
        </button>
      </div>

      <div className="flex gap-2 flex-wrap border-t border-slate-800 pt-3">
        <button className={btn} disabled={busy} onClick={() => setEdit((v) => !v)}>
          {edit ? "Close edit" : "Edit licence"}
        </button>
        <button
          className={btn}
          disabled={busy}
          onClick={() =>
            void run(() => call("createRestaurantPosActivationCode", { clientId: shop.clientId, label: "Activation", validHours: 72 }), "Activation code created (valid 72 hours).").then((r) => r && setCode(r))
          }
        >
          Activation code
        </button>
        <button
          className={btn}
          disabled={busy}
          onClick={() => {
            if (!window.confirm(`Move ${shop.name} to a new PC?\n\nThe current main PC stops syncing and loses its licence right away. You get a new activation code for the new PC.`)) return;
            void run(() => call("movePosLicense", { clientId: shop.clientId }), "Old PC stopped. Give the new code to the shop.").then((r) => r && setCode(r));
          }}
        >
          Move to new PC
        </button>
        {lic && (
          <button
            className={`${btn} text-red-300`}
            disabled={busy}
            onClick={() => {
              const stopping = lic.status !== "stopped";
              if (stopping && !window.confirm(`Stop ${shop.name}'s licence now?\n\nThe POS becomes read-only at its next check (within a few hours).`)) return;
              void run(
                () => call("savePosLicense", { clientId: shop.clientId, plan: lic.plan, billing: lic.billing, currency: lic.currency, paidUntil: lic.paidUntil, status: stopping ? "stopped" : "active" }),
                stopping ? "Licence stopped." : "Licence restarted."
              );
            }}
          >
            {lic.status === "stopped" ? "Restart licence" : "Stop licence"}
          </button>
        )}
      </div>

      {code && (
        <div className="text-sm bg-sky-950/40 border border-sky-900 rounded-xl p-3">
          Activation code: <span className="font-mono text-lg tracking-wider">{code.code}</span>
          <div className="text-xs opacity-80">Valid until {new Date(code.expiresAt).toLocaleString("en-GB")}. Enter it on the shop's main PC: Shop settings → Licence.</div>
        </div>
      )}

      {edit && (
        <div className="space-y-2 border-t border-slate-800 pt-3">
          <div className="text-sm font-medium">Edit licence (corrections, existing shops)</div>
          <div className="flex gap-2 flex-wrap items-center">
            <select className={input} value={plan} onChange={(e) => setPlan(e.target.value)}>
              {PLAN_IDS.map((id) => (
                <option key={id} value={id}>{cfg.plans[id]?.name || id}</option>
              ))}
            </select>
            <select className={input} value={period} onChange={(e) => setPeriod(e.target.value)}>
              <option value="month">Monthly</option>
              <option value="year">Yearly</option>
            </select>
            <select className={input} value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {[...new Set([...Object.keys(cfg.currencies || {}), ...Object.keys(COMMON_CURRENCIES), defaultCurrency])].map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <label className="text-xs opacity-80">Paid until</label>
            <input type="date" className={input} value={editPaidUntil} onChange={(e) => setEditPaidUntil(e.target.value)} />
          </div>
          <button
            className={btnPrimary}
            disabled={busy || !editPaidUntil}
            onClick={() =>
              void run(
                () => call("savePosLicense", { clientId: shop.clientId, plan, billing: period === "year" ? "yearly" : "monthly", currency, paidUntil: editPaidUntil, status: "active" }),
                `${shop.name}: licence saved.`
              ).then((r) => r && setEdit(false))
            }
          >
            Save licence
          </button>
        </div>
      )}

      <div className="border-t border-slate-800 pt-3">
        <div className="text-sm font-medium mb-1">Payment history</div>
        {payments == null ? (
          <div className="text-xs opacity-70">Loading…</div>
        ) : payments.length ? (
          <div className="text-xs space-y-1">
            {payments.map((p) => (
              <div key={p.id} className="flex justify-between gap-3">
                <span>
                  {new Date(p.recordedAt).toLocaleDateString("en-GB")} · {cfg.plans[p.plan]?.name || p.plan} {p.period === "year" ? "1 year" : "1 month"} · until {fmtDay(p.paidUntil)}
                  {p.reference ? ` · ${p.reference}` : ""}
                </span>
                <span className="whitespace-nowrap">
                  {fmtMoney(p.amount, p.currency, cfg.currencies?.[p.currency]?.decimals ?? COMMON_CURRENCIES[p.currency] ?? 2)}
                  {p.inrReceived != null ? ` · ₹${Number(p.inrReceived).toLocaleString("en-IN")}` : ""}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-xs opacity-70">No payments yet.</div>
        )}
      </div>
    </div>
  );
}

function PlanSettings({ cfg, onSaved, onError }) {
  const [plans, setPlans] = useState(cfg.plans);
  const [currencies, setCurrencies] = useState(cfg.currencies || {});
  const [newCur, setNewCur] = useState("");
  const [busy, setBusy] = useState(false);

  const setPlan = (id, key, value) => setPlans((p) => ({ ...p, [id]: { ...p[id], [key]: value } }));
  const setPrice = (code, id, key, value) =>
    setCurrencies((c) => ({
      ...c,
      [code]: { ...c[code], prices: { ...c[code].prices, [id]: { ...(c[code].prices?.[id] || {}), [key]: value } } },
    }));

  function addCurrency() {
    const code = newCur.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code) || currencies[code]) return;
    setCurrencies((c) => ({ ...c, [code]: { decimals: COMMON_CURRENCIES[code] ?? 2, taxPercent: 0, prices: {} } }));
    setNewCur("");
  }

  async function save() {
    setBusy(true);
    onError("");
    try {
      await call("savePosPlans", { plans, currencies });
      await onSaved();
    } catch (e) {
      onError(e?.message || "Could not save plans.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-4">
      <div className="font-semibold">Plans</div>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left opacity-70">
            <th className="py-1">Plan</th>
            <th>Second PCs</th>
            <th>Rider app</th>
            <th>Caller ID</th>
          </tr>
        </thead>
        <tbody>
          {PLAN_IDS.map((id) => (
            <tr key={id} className="border-t border-slate-800">
              <td className="py-2 pr-2">
                <input className={`${input} w-28`} value={plans[id]?.name || ""} onChange={(e) => setPlan(id, "name", e.target.value)} />
              </td>
              <td>
                <input className={`${input} w-16`} type="number" min="0" max="50" value={plans[id]?.secondPcs ?? 0} onChange={(e) => setPlan(id, "secondPcs", Number(e.target.value))} />
              </td>
              <td>
                <input type="checkbox" checked={Boolean(plans[id]?.riders)} onChange={(e) => setPlan(id, "riders", e.target.checked)} />
              </td>
              <td>
                <input type="checkbox" checked={Boolean(plans[id]?.callerId)} onChange={(e) => setPlan(id, "callerId", e.target.checked)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="space-y-3">
        <div className="text-sm font-medium">Prices per currency</div>
        {Object.entries(currencies).map(([code, cur]) => (
          <div key={code} className="border border-slate-800 rounded-lg p-2">
            <div className="flex items-center gap-2 mb-2 text-sm">
              <b>{code}</b>
              <span className="opacity-70 text-xs">decimals</span>
              <input className={`${input} w-14`} type="number" min="0" max="3" value={cur.decimals} onChange={(e) => setCurrencies((c) => ({ ...c, [code]: { ...c[code], decimals: Number(e.target.value) } }))} />
              <span className="opacity-70 text-xs">tax %</span>
              <input className={`${input} w-16`} type="number" min="0" max="50" value={cur.taxPercent} onChange={(e) => setCurrencies((c) => ({ ...c, [code]: { ...c[code], taxPercent: Number(e.target.value) } }))} />
              <button
                className="ml-auto text-xs text-red-300"
                onClick={() =>
                  setCurrencies((c) => {
                    const n = { ...c };
                    delete n[code];
                    return n;
                  })
                }
              >
                Remove
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs">
              {PLAN_IDS.map((id) => (
                <div key={id}>
                  <div className="opacity-70 mb-1">{plans[id]?.name || id}</div>
                  <input className={`${input} w-full mb-1`} inputMode="decimal" placeholder="Monthly" value={cur.prices?.[id]?.monthly ?? ""} onChange={(e) => setPrice(code, id, "monthly", e.target.value)} />
                  <input className={`${input} w-full`} inputMode="decimal" placeholder="Yearly" value={cur.prices?.[id]?.yearly ?? ""} onChange={(e) => setPrice(code, id, "yearly", e.target.value)} />
                </div>
              ))}
            </div>
          </div>
        ))}
        <div className="flex gap-2">
          <input className={`${input} w-28`} placeholder="Currency (BHD)" maxLength={3} value={newCur} onChange={(e) => setNewCur(e.target.value)} />
          <button className={btn} onClick={addCurrency}>Add currency</button>
        </div>
      </div>
      <button className={btnPrimary} disabled={busy} onClick={() => void save()}>
        {busy ? "Saving…" : "Save plans and prices"}
      </button>
    </div>
  );
}
