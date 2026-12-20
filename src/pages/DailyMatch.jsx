import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { collection, doc, getDoc, getDocs, query, where } from "firebase/firestore";
import { db } from "../firebase";
import { useClient } from "../context/ClientContext";
import { formatMoney, resolveCurrencyDecimals } from "../utils/money.js";
import { findPostedPayoutRefs, payoutPartRef } from "../components/restaurant/posPayoutPost.js";
import { findPostedTransferRefs } from "../components/restaurant/posTransferPost.js";

/**
 * Daily Match: per day (and per shop), each account's closing count minus expected (from the day file
 * the POS / Shop page sent) and what is still open for the office: not sent, counts missing, count
 * differences not resolved, payouts / transfers not posted, Day checked. Read only.
 * Tap a day to open its Z-Report card, where the office fixes things.
 */

const MAX_DAYS = 31;
const box = "rounded-xl border border-slate-800 bg-slate-950/40 p-3";
const input = "rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100";
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const ACC = { DRAWER: "Cash", PETTY: "Petty", LOCKER: "Locker" };
const keyLabel = (key, label) => ACC[key] || String(label || "Bank").split(" · ")[0];
const keyOrder = (k) => (k === "DRAWER" ? 0 : k === "PETTY" ? 1 : k === "LOCKER" ? 2 : 3);

function datesBetween(from, to) {
  const out = [];
  const d = new Date(`${to}T12:00:00`);
  const start = new Date(`${from}T12:00:00`);
  while (d >= start && out.length < MAX_DAYS) {
    out.push(ymd(d));
    d.setDate(d.getDate() - 1);
  }
  return out; // newest first
}

/** One shop: a row per day with account differences and the office's open items. */
async function loadShop(shop, dates) {
  const clientId = shop.id;
  const [sums, reviews] = await Promise.all([
    Promise.all(dates.map((d) => getDoc(doc(db, "pos_day_summaries", `${clientId}_${d}`)).catch(() => null))),
    Promise.all(dates.map((d) => getDocs(query(collection(db, "pos_count_reviews"), where("clientId", "==", clientId),
      where("businessDate", "==", d))).catch(() => null))),
  ]);
  const days = dates.map((date, i) => ({ date, data: sums[i]?.exists() ? sums[i].data() : null, reviews: reviews[i]?.docs?.map((x) => x.data()) || [] }));
  // Posted payouts / transfers (one lookup for the whole range).
  const payRefs = [];
  const trRefs = [];
  for (const d of days) {
    const s = d.data?.summary;
    for (const p of s?.payouts || []) if (p.status !== "CANCELLED") for (const x of p.parts || []) payRefs.push(payoutPartRef(p, x));
    for (const t of s?.transfers || []) if (t.status !== "CANCELLED") trRefs.push(t.id);
  }
  const [postedPay, postedTr] = await Promise.all([
    payRefs.length ? findPostedPayoutRefs(clientId, payRefs).catch(() => null) : new Map(),
    trRefs.length ? findPostedTransferRefs(clientId, trRefs).catch(() => null) : new Set(),
  ]);
  const accounts = new Map();
  const rows = days.map(({ date, data, reviews: rv }) => {
    const s = data?.summary;
    if (!s) return { shop, date, missing: true, diffs: {}, open: ["POS didn't send"], salesCents: null };
    const diffs = {};
    let countsMissing = false;
    let unresolved = 0;
    for (const c of s.counts || []) {
      if (!c.close) countsMissing = true;
      const resolved = rv.some((r) => r.shiftId === c.shiftId && r.status === "RESOLVED");
      let issue = false;
      for (const l of c.close?.lines || []) {
        accounts.set(l.key, keyLabel(l.key, l.label));
        if (!c.expected || c.expected[l.key] == null) continue;
        const diff = Number(l.cents || 0) - Number(c.expected[l.key] || 0);
        diffs[l.key] = (diffs[l.key] || 0) + diff;
        if (diff) issue = true;
      }
      for (const l of c.open?.lines || []) if (l.lastCloseCents != null && l.cents !== l.lastCloseCents) issue = true;
      if (issue && !resolved) unresolved += 1;
    }
    const open = [];
    if (!(s.counts || []).length) open.push("No money counts");
    else if (countsMissing) open.push("Closing count missing");
    if (unresolved) open.push("Count difference not resolved");
    const payouts = (s.payouts || []).filter((p) => p.status !== "CANCELLED");
    const payWaiting = postedPay ? payouts.filter((p) => !(p.parts || []).every((x) => postedPay.has(payoutPartRef(p, x)))).length : 0;
    if (payWaiting) open.push(`Payouts not posted: ${payWaiting}`);
    const trWaiting = postedTr ? (s.transfers || []).filter((t) => t.status !== "CANCELLED" && !postedTr.has(t.id)).length : 0;
    if (trWaiting) open.push(`Transfers not posted: ${trWaiting}`);
    // Day checked is kept on the day file (officeCheckedAt) since 19 Dec 2026.
    const checked = Boolean(data.officeCheckedAt);
    if (!checked) open.push("Not checked");
    return { shop, date, diffs, open, checked, salesCents: Number(s.grossSalesCents ?? s.totalCents ?? 0), decimals: Number(s.currencyDecimals ?? 3) };
  });
  return { rows, accounts };
}

export default function DailyMatch() {
  const navigate = useNavigate();
  const { clients, activeClientId, activeClientData, setActiveClient } = useClient();
  const [allShops, setAllShops] = useState(false);
  const [to, setTo] = useState(() => { const d = new Date(); d.setDate(d.getDate() - 1); return ymd(d); });
  const [from, setFrom] = useState(() => { const d = new Date(); d.setDate(d.getDate() - 14); return ymd(d); });
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);

  // Reload only when the chosen shops change (not on every new context object).
  const shopList = allShops
    ? (clients || []).filter((c) => c.shop_type === "restaurant" || c.moneyEntry === "WEB")
    : activeClientId ? [{ id: activeClientId, name: activeClientData?.name || "" }] : [];
  const shopsKey = shopList.map((c) => `${c.id}:${c.name || ""}`).join("|");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const shops = useMemo(() => shopList, [shopsKey]);

  const load = useCallback(async () => {
    if (!shops.length || !from || !to || from > to) return;
    setLoading(true);
    setErr("");
    try {
      const dates = datesBetween(from, to);
      const parts = await Promise.all(shops.map((s) => loadShop(s, dates)));
      const accounts = new Map();
      for (const p of parts) for (const [k, l] of p.accounts) if (!accounts.has(k)) accounts.set(k, l);
      setData({ rows: parts.flatMap((p) => p.rows), accounts: [...accounts.entries()].sort((a, b) => keyOrder(a[0]) - keyOrder(b[0]) || a[1].localeCompare(b[1])) });
    } catch (e) {
      setErr(e?.message || "Could not load.");
    } finally {
      setLoading(false);
    }
  }, [shops, from, to]);

  useEffect(() => { load(); }, [load]);

  const dec = resolveCurrencyDecimals(activeClientData);
  const rows = (data?.rows || []).filter((r) => !onlyOpen || r.open.length);
  const totals = useMemo(() => {
    let short = 0;
    let over = 0;
    let openDays = 0;
    let notSent = 0;
    for (const r of data?.rows || []) {
      for (const v of Object.values(r.diffs)) { if (v < 0) short += v; else over += v; }
      if (r.missing) notSent += 1;
      else if (r.open.length) openDays += 1;
    }
    return { short, over, openDays, notSent };
  }, [data]);
  const m = (c, d = dec) => formatMoney((Number(c) || 0) / 10 ** d, d);

  function openDay(r) {
    if (r.shop.id !== activeClientId) setActiveClient(r.shop.id);
    navigate(`/shift-close?date=${r.date}`);
  }

  if (!activeClientId && !allShops) return <div className="p-4 text-slate-300">Choose a shop first.</div>;

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-3 text-slate-100">
      <div>
        <h1 className="text-xl font-bold">Daily Match{allShops ? " · all my shops" : ` · ${activeClientData?.name || ""}`}</h1>
        <p className="mt-1 text-sm text-slate-400">
          Each account: closing count minus expected. Office: what is still open for the day. Tap a day to open its Z-Report.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="flex items-center gap-1">From <input aria-label="From" type="date" className={input} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="flex items-center gap-1">To <input aria-label="To" type="date" className={input} value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <label className="flex items-center gap-1"><input type="checkbox" checked={allShops} onChange={(e) => setAllShops(e.target.checked)} /> All my shops</label>
        <label className="flex items-center gap-1"><input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> Only days with something open</label>
      </div>
      {err ? <div className="rounded-lg bg-rose-900/40 px-3 py-2 text-sm text-rose-200">{err}</div> : null}
      {loading ? <div className="text-sm text-slate-400">Loading…</div> : null}

      {data && !loading ? (
        <>
          <div className="grid gap-2 text-sm sm:grid-cols-3">
            <div className={box}>Short (counted less): <b className="text-rose-300">{m(-totals.short)}</b></div>
            <div className={box}>Over (counted more): <b className="text-sky-300">{m(totals.over)}</b></div>
            <div className={box}>
              Days still open: <b className={totals.openDays ? "text-amber-300" : "text-emerald-300"}>{totals.openDays}</b>
              {totals.notSent ? <span className="text-xs text-slate-400"> · {totals.notSent} day{totals.notSent === 1 ? "" : "s"} not sent (closed?)</span> : null}
            </div>
          </div>
          <div className="overflow-x-auto rounded-xl border border-slate-800">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-slate-900 text-left text-xs uppercase text-slate-400">
                <tr>
                  {allShops ? <th className="px-3 py-2">Shop</th> : null}
                  <th className="px-3 py-2">Day</th>
                  <th className="px-3 py-2 text-right">Sales</th>
                  {data.accounts.map(([k, l]) => <th key={k} className="px-3 py-2 text-right">{l}</th>)}
                  <th className="px-3 py-2">Office</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <Fragment key={`${r.shop.id}_${r.date}`}>
                    <tr className={`cursor-pointer border-t border-slate-800 hover:bg-slate-900/60 ${r.missing ? "text-slate-500" : ""}`} onClick={() => openDay(r)}>
                      {allShops ? <td className="px-3 py-2">{r.shop.name || r.shop.id}</td> : null}
                      <td className="px-3 py-2 whitespace-nowrap">{r.date}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.salesCents == null ? "—" : m(r.salesCents, r.decimals)}</td>
                      {data.accounts.map(([k]) => {
                        const v = r.diffs[k];
                        return (
                          <td key={k} className={`px-3 py-2 text-right tabular-nums ${v < 0 ? "text-rose-300" : v > 0 ? "text-sky-300" : "text-emerald-300"}`}>
                            {v == null ? "" : v === 0 ? "✓" : `${v > 0 ? "+" : "−"}${m(Math.abs(v), r.decimals)}`}
                          </td>
                        );
                      })}
                      <td className="px-3 py-2 text-xs">
                        {r.open.length ? <span className="text-amber-300">{r.open.join(" · ")}</span> : <span className="text-emerald-300">✓ Checked</span>}
                      </td>
                    </tr>
                  </Fragment>
                ))}
                {!rows.length ? <tr><td colSpan={9} className="px-3 py-4 text-center text-slate-400">Nothing to show.</td></tr> : null}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-500">✓ counted = expected. Red: counted less (short). Blue: counted more (over). Expected = opening + the day&apos;s sales, payouts and transfers.</p>
        </>
      ) : null}
    </div>
  );
}
