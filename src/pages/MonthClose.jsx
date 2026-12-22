import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useClient } from "../context/ClientContext";
import { formatMoney, resolveCurrencyDecimals } from "../utils/money.js";
import { lastMonth, listMonthCloses, monthLabel, prepareMonthClose, saveMonthClose, shiftMonth } from "../utils/monthClose.js";
import ModuleHelpButton from "../components/ModuleHelpButton.jsx";

/**
 * Month close: the office saves the stock value at the end of each month (stock qty × cost).
 * The owner's profit report needs it for the cost of goods sold. Redo if bills come in late.
 */

const SHOW_MONTHS = 6;
const box = "rounded-xl border border-slate-800 bg-slate-950/40 p-4";
const btn = "rounded-lg px-3 py-1.5 text-sm font-semibold disabled:opacity-50";

export default function MonthClose() {
  const { activeClientId: clientId, activeClientData: client } = useClient();
  const { user, displayName } = useAuth();
  const navigate = useNavigate();
  const dec = resolveCurrencyDecimals(client);
  const money = (v) => formatMoney(v, dec);
  const months = useMemo(() => {
    const first = lastMonth();
    return Array.from({ length: SHOW_MONTHS }, (_, i) => shiftMonth(first, -i));
  }, []);
  const [closes, setCloses] = useState(null);
  const [prep, setPrep] = useState(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [showItems, setShowItems] = useState(false);

  const load = useCallback(async () => {
    if (!clientId) return;
    setErr("");
    try {
      setCloses(await listMonthCloses(clientId, months));
    } catch (e) {
      setErr(e.message || "Could not load the months.");
    }
  }, [clientId, months]);

  useEffect(() => { setPrep(null); setCloses(null); void load(); }, [load]);

  const openMonth = async (month) => {
    setBusy(month); setErr(""); setNote(""); setShowItems(false);
    try {
      setPrep(await prepareMonthClose(clientId, month));
    } catch (e) {
      setErr(e.message || "Could not work out the stock for this month.");
    } finally {
      setBusy("");
    }
  };

  const save = async () => {
    if (!prep) return;
    setBusy("save"); setErr("");
    try {
      const r = await saveMonthClose(clientId, prep, { uid: user?.uid, userName: displayName || user?.email || "" });
      setNote(`${monthLabel(prep.month)} ${r.redo ? "closed again" : "closed"}. Stock value ${money(r.stockValue)}.`);
      setPrep(null);
      await load();
    } catch (e) {
      setErr(e.code === "permission-denied" ? "Only the office (admin) can close a month." : e.message || "Could not save.");
    } finally {
      setBusy("");
    }
  };

  if (!clientId) return <div className="p-6 text-slate-400">Choose a shop first.</div>;

  return (
    <div className="space-y-4 p-3 sm:p-6">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold text-slate-100">Month Close</h1>
          <ModuleHelpButton moduleId="month-close" />
        </div>
        <p className="mt-1 text-sm text-slate-400">
          {client?.name || clientId}
        </p>
      </div>

      {err ? <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">{err}</p> : null}
      {note ? <p className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">{note}</p> : null}

      <div className={box}>
        {!closes ? <p className="text-sm text-slate-400">Loading…</p> : (
          <table className="w-full text-sm">
            <tbody>
              {months.map((m, i) => {
                const c = closes[m];
                return (
                  <tr key={m} className="border-b border-slate-800 last:border-0">
                    <td className="py-2 pr-3 font-medium text-slate-100">{monthLabel(m)}</td>
                    <td className="py-2 pr-3">
                      {c ? (
                        <span className="text-slate-300">
                          Closed {c.closedAtMs ? new Date(c.closedAtMs).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : ""}
                          {c.closedByName ? ` by ${c.closedByName}` : ""}
                          {c.redoCount ? ` · redone ${c.redoCount}×` : ""}
                        </span>
                      ) : (
                        <span className={i === 0 ? "font-semibold text-amber-300" : "text-slate-500"}>Not closed</span>
                      )}
                    </td>
                    <td className="py-2 pr-3 text-right text-slate-200">{c ? `Stock ${money(c.stockValue)}` : ""}</td>
                    <td className="py-2 text-right">
                      <button type="button" disabled={!!busy} onClick={() => openMonth(m)}
                        className={`${btn} ${!c && i === 0 ? "bg-white text-slate-950" : "border border-slate-700 text-slate-200 hover:bg-slate-800"}`}>
                        {busy === m ? "Working…" : c ? "Redo" : "Close month"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {prep ? (
        <div className={`${box} space-y-3`}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-semibold text-slate-100">{monthLabel(prep.month)}: stock at month end</h2>
            <div className="text-xl font-semibold text-white">{money(prep.stockValue)}</div>
          </div>
          <p className="text-sm text-slate-400">{prep.items.length} items · quantity on the last day of the month × cost per unit.</p>

          {prep.noCost.length || prep.billMissing.length || prep.negative.length ? (
            <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-100">
              <div className="font-semibold">Check before closing</div>
              {prep.noCost.length ? (
                <div>{prep.noCost.length} item{prep.noCost.length > 1 ? "s have" : " has"} no cost, so {prep.noCost.length > 1 ? "they count" : "it counts"} as 0: {prep.noCost.slice(0, 8).map((i) => i.itemName).join(", ")}{prep.noCost.length > 8 ? "…" : ""}. Enter their bills first.</div>
              ) : null}
              {prep.billMissing.length ? (
                <div>
                  {prep.billMissing.length} purchase order{prep.billMissing.length > 1 ? "s were" : " was"} received but the bill is not entered: {prep.billMissing.slice(0, 6).map((p) => `${p.poNumber}${p.supplier ? ` (${p.supplier})` : ""}`).join(", ")}{prep.billMissing.length > 6 ? "…" : ""}.{" "}
                  <button type="button" className="underline" onClick={() => navigate("/purchase-orders")}>Open purchase orders</button>
                </div>
              ) : null}
              {prep.negative.length ? (
                <div>{prep.negative.length} item{prep.negative.length > 1 ? "s were" : " was"} below zero at month end (counted as 0): {prep.negative.slice(0, 6).map((i) => i.itemName).join(", ")}.</div>
              ) : null}
              <div className="text-amber-200/80">You can still close now and press Redo later.</div>
            </div>
          ) : (
            <p className="text-sm text-emerald-300">All items have a cost and all received purchase orders have their bill.</p>
          )}

          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy === "save"} onClick={save} className={`${btn} bg-white text-slate-950`}>
              {busy === "save" ? "Saving…" : `Save ${monthLabel(prep.month)}`}
            </button>
            <button type="button" onClick={() => setShowItems((v) => !v)} className={`${btn} border border-slate-700 text-slate-200`}>
              {showItems ? "Hide items" : "Show items"}
            </button>
            <button type="button" onClick={() => setPrep(null)} className={`${btn} text-slate-400`}>Cancel</button>
          </div>

          {showItems ? (
            <div className="max-h-96 overflow-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-slate-400">
                  <tr><th className="py-1 pr-2">Item</th><th className="py-1 pr-2 text-right">Qty</th><th className="py-1 pr-2 text-right">Cost / unit</th><th className="py-1 text-right">Value</th></tr>
                </thead>
                <tbody>
                  {prep.items.map((i) => (
                    <tr key={i.itemId} className="border-t border-slate-800">
                      <td className="py-1 pr-2 text-slate-200">{i.itemName}</td>
                      <td className={`py-1 pr-2 text-right ${i.qty < 0 ? "text-red-300" : "text-slate-300"}`}>{i.qty} {i.unit}</td>
                      <td className={`py-1 pr-2 text-right ${i.cost > 0 ? "text-slate-300" : "text-amber-300"}`}>{i.cost > 0 ? money(i.cost) : "no cost"}</td>
                      <td className="py-1 text-right text-slate-100">{money(i.value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
