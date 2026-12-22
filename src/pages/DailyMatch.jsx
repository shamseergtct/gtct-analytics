import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useClient } from "../context/ClientContext";
import { formatMoney, resolveCurrencyDecimals } from "../utils/money.js";
import { datesBetween, keyOrder, loadShop, ymd } from "../utils/dayMatch.js";
import ModuleHelpButton from "../components/ModuleHelpButton.jsx";

/**
 * Daily Match: per day (and per shop), each account's closing count minus expected (from the day file
 * the POS / Shop page sent) and what is still open for the office: not sent, counts missing, count
 * differences not resolved, payouts / transfers not posted, Day checked. Read only.
 * Tap a day to finish it in the Day desk (POS shops).
 */

const box = "rounded-xl border border-slate-800 bg-slate-950/40 p-3";
const input = "rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100";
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
    // Day desk (POS shops) finishes any past day without a shift; Basic shops: the read-only POS day.
    const posShop = r.shop.id === activeClientId ? activeClientData?.moneyEntry !== "WEB" : r.shop.moneyEntry !== "WEB";
    navigate(posShop ? `/day-desk?date=${r.date}` : `/reports/pos-day?date=${r.date}`);
  }

  if (!activeClientId && !allShops) return <div className="p-4 text-slate-300">Choose a shop first.</div>;

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-3 text-slate-100">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-bold">Daily Match{allShops ? " · all my shops" : ` · ${activeClientData?.name || ""}`}</h1>
          <ModuleHelpButton moduleId="pos-days" />
        </div>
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
                  {data.accounts.map(([k, l]) => <th key={k} className="whitespace-nowrap px-3 py-2 text-right">{l}</th>)}
                  <th className="min-w-[260px] px-3 py-2">Office</th>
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
                      <td className="min-w-[260px] px-3 py-2 text-xs">
                        {r.open.length ? (
                          <div className="flex flex-wrap gap-1">
                            {r.open.map((o) => <span key={o} className="whitespace-nowrap rounded bg-amber-900/40 px-1.5 py-0.5 text-amber-200">{o}</span>)}
                          </div>
                        ) : <span className="text-emerald-300">✓ Checked</span>}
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
