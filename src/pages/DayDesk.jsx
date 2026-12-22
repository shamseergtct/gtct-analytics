import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { db } from "../firebase";
import { useAuth } from "../context/AuthContext";
import { useClient } from "../context/ClientContext";
import { useBankAccounts } from "../hooks/useBankAccounts.js";
import PosDayFill from "../components/restaurant/PosDayFill.jsx";
import { formatMoney, resolveCurrencyDecimals } from "../utils/money.js";
import { datesBetween, loadShop, ymd } from "../utils/dayMatch.js";
import ModuleHelpButton from "../components/ModuleHelpButton.jsx";

/**
 * Day desk (GTCT POS shops): the office finishes any past POS day on one page, with no
 * Analytics shift: check the money counts, post what the shop paid out and moved between
 * its accounts, then "Day checked". Drawer cash from a POS day is booked on that POS day
 * (decision 21 Dec 2026), so daily and monthly figures stay on the right day.
 */

const card = "rounded-2xl border border-slate-800 bg-slate-900/60 p-4";
const input = "rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100";
const WEEKDAY = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
const LONG = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "short", year: "numeric" });
const dayLabel = (date, fmt = WEEKDAY) => fmt.format(new Date(`${date}T12:00:00`));

export default function DayDesk() {
  const [params, setParams] = useSearchParams();
  const { user } = useAuth();
  const { activeClientId, activeClientData } = useClient();
  const { accounts: bankAccounts } = useBankAccounts(activeClientId);
  const dec = resolveCurrencyDecimals(activeClientData);
  const m = (c, d = dec) => formatMoney((Number(c) || 0) / 10 ** d, d);

  const [to, setTo] = useState(() => { const d = new Date(); d.setDate(d.getDate() - 1); return ymd(d); });
  const [from, setFrom] = useState(() => { const d = new Date(); d.setDate(d.getDate() - 14); return ymd(d); });
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);
  const [parties, setParties] = useState([]);
  const picked = String(params.get("date") || "").slice(0, 10);

  const shopId = activeClientId;
  const shopName = activeClientData?.name || "";
  const load = useCallback(async () => {
    if (!shopId || !from || !to || from > to) return;
    setLoading(true);
    setErr("");
    try {
      const out = await loadShop({ id: shopId, name: shopName }, datesBetween(from, to));
      setRows(out.rows);
    } catch (e) {
      setErr(e?.message || "Could not load the days.");
    } finally {
      setLoading(false);
    }
  }, [shopId, shopName, from, to]);
  useEffect(() => { setRows(null); void load(); }, [load]);

  // Customers for linking POS credit customers (same list the Z-Report uses).
  useEffect(() => {
    if (!shopId) return undefined;
    const q = query(collection(db, "parties"), where("clientId", "==", shopId),
      where("type", "in", ["Customer", "customer", "CUSTOMER", "Both", "both", "BOTH"]));
    return onSnapshot(q, (snap) => setParties(snap.docs.map((d) => ({ id: d.id, ...d.data() }))), () => setParties([]));
  }, [shopId]);

  const todo = useMemo(() => (rows || []).filter((r) => !r.missing && r.open.length), [rows]);
  const done = useMemo(() => (rows || []).filter((r) => !r.missing && !r.open.length), [rows]);
  const notSent = useMemo(() => (rows || []).filter((r) => r.missing), [rows]);
  const date = picked || todo[0]?.date || done[0]?.date || "";
  const row = (rows || []).find((r) => r.date === date) || null;
  const pick = (d) => setParams((p) => { const n = new URLSearchParams(p); n.set("date", d); return n; }, { replace: true });

  if (!shopId) return <div className="p-6 text-slate-400">Choose a shop first.</div>;

  const dayButton = (r) => {
    const on = r.date === date;
    return (
      <button key={r.date} type="button" onClick={() => pick(r.date)}
        className={`flex w-full flex-col gap-1 rounded-xl border px-3 py-2.5 text-left ${on ? "border-blue-500 bg-blue-950/60" : "border-slate-800 bg-slate-900/60 hover:bg-slate-800/60"}`}>
        <span className="flex justify-between gap-2 font-semibold text-slate-100">
          <span>{dayLabel(r.date)}</span>
          <span className="tabular-nums">{r.salesCents == null ? "—" : m(r.salesCents, r.decimals)}</span>
        </span>
        <span className={`text-xs ${r.open.length ? "text-amber-300" : "text-emerald-300"}`}>
          {r.open.length ? r.open.join(" · ") : "✓ Checked"}
        </span>
      </button>
    );
  };

  const s = row?.summary;
  return (
    <div className="space-y-4 p-3 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold text-slate-100">Day desk · {shopName || shopId}</h1>
            <ModuleHelpButton moduleId="pos-days" />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-400">
          <label className="flex items-center gap-1">Days <input aria-label="From" type="date" className={input} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="flex items-center gap-1">to <input aria-label="To" type="date" className={input} value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <button type="button" onClick={() => void load()} className="rounded-lg border border-slate-700 px-3 py-1.5 text-slate-200 hover:bg-slate-800">Refresh</button>
        </div>
      </div>
      {err ? <div className="rounded-lg bg-rose-900/40 px-3 py-2 text-sm text-rose-200">{err}</div> : null}

      <div className="flex flex-wrap items-start gap-4">
        <aside className="flex w-full flex-col gap-2 sm:w-72 sm:shrink-0">
          {!rows ? <p className="text-sm text-slate-400">{loading ? "Loading…" : ""}</p> : (
            <>
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">Days to finish · {todo.length}</div>
              {todo.map(dayButton)}
              {!todo.length ? <p className="text-sm text-emerald-300">✓ Every day in this range is checked.</p> : null}
              {done.length ? <div className="pt-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Checked · {done.length}</div> : null}
              {done.map(dayButton)}
              {notSent.length ? (
                <p className="pt-2 text-xs text-slate-500">
                  POS didn&apos;t send (shop closed?): {notSent.map((r) => dayLabel(r.date)).join(", ")}
                </p>
              ) : null}
            </>
          )}
        </aside>

        <main className="min-w-0 flex-1 space-y-4" style={{ flexBasis: 560 }}>
          {!date ? null : !row || row.missing ? (
            <div className={card}>
              <p className="text-sm text-slate-300">No POS day file for {date}. The POS sends it when the shift for that day is closed.</p>
            </div>
          ) : (
            <>
              <div className={`${card} flex flex-wrap items-start justify-between gap-3`}>
                <div>
                  <h2 className="text-xl font-semibold text-slate-100">{dayLabel(date, LONG)}</h2>
                  <p className="mt-1 text-sm text-slate-400">
                    {s?.orderCount || 0} bills · Sales <b className="text-slate-100">{m(s?.grossSalesCents, row.decimals)}</b>
                    {" · "}Cash {m(s?.cashCents, row.decimals)} · Bank {m(s?.bankCents, row.decimals)} · Credit {m(s?.creditSalesCents, row.decimals)}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {row.open.length ? row.open.map((o) => (
                    <span key={o} className="whitespace-nowrap rounded-full bg-amber-950/70 px-2.5 py-1 text-xs text-amber-200">{o}</span>
                  )) : <span className="rounded-full bg-emerald-950/70 px-2.5 py-1 text-xs text-emerald-200">✓ Day checked</span>}
                </div>
              </div>
              {row.zeroCounted.length ? (
                <div className="rounded-xl border border-amber-800/60 bg-amber-950/30 px-4 py-3 text-sm text-amber-100">
                  Counted 0.000 at closing: <b>{row.zeroCounted.join(", ")}</b>. Probably not counted: ask the shop before explaining it as short.
                </div>
              ) : null}
              <PosDayFill
                key={`${shopId}_${date}`}
                clientId={shopId}
                businessDate={date}
                currency={activeClientData?.currency}
                parties={parties}
                bankAccounts={bankAccounts}
                canCreateParty
                canViewBills
                canPost
                posDay
                userId={user?.uid || ""}
              />
            </>
          )}
        </main>
      </div>
    </div>
  );
}
