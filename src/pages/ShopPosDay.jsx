import { useEffect, useState } from "react";
import { doc, getDoc } from "firebase/firestore";
import { db } from "../firebase";
import { formatMoneyLocale } from "../utils/money.js";
import { localDate } from "../utils/shopMoney.js";

/**
 * Shop page for a GTCT POS shop (chosen staff): the day the POS sent, in plain words. Nothing to type —
 * money is entered on the POS. Counts are shown as done / not done only (no expected amounts).
 */

const KIND = { PURCHASE: "Purchase", EXPENSE: "Expense", SALARY: "Salary", OTHER: "Other", SUPPLIER: "Supplier", STAFF: "Staff", FIXED: "Fixed bill" };
const ACC = { DRAWER: "Drawer cash", CASH: "Drawer cash", LOCKER: "Locker", PETTY: "Petty cash" };
const box = "rounded-xl border border-slate-800 bg-slate-950/40 p-3";
const shortDate = (d) => {
  const t = new Date(`${d}T12:00:00`);
  return Number.isNaN(t.getTime()) ? d : t.toLocaleDateString([], { day: "numeric", month: "short" });
};
const bankName = (label) => String(label || "Bank").split(" · ")[0];

export default function ShopPosDay({ clientId, client, dec, tab }) {
  const [date, setDate] = useState(localDate());
  const [state, setState] = useState({ key: "", doc: null, err: "" });
  const key = `${clientId}_${date}`;
  const loading = state.key !== key;

  useEffect(() => {
    let alive = true;
    getDoc(doc(db, "pos_day_summaries", key))
      .then((snap) => { if (alive) setState({ key, doc: snap.exists() ? snap.data() : null, err: "" }); })
      .catch((err) => { if (alive) setState({ key, doc: null, err: err?.message || "Could not load the day." }); });
    return () => { alive = false; };
  }, [key]);

  const s = state.doc?.summary || null;
  const d = Number(s?.currencyDecimals ?? dec ?? 3);
  const m = (c) => formatMoneyLocale((Number(c) || 0) / 10 ** d, d);
  const sent = state.doc?.receivedAt ? new Date(state.doc.receivedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }) : "";
  const checked = Number(state.doc?.officeCheckedAt) || 0;
  const payouts = (s?.payouts || []).filter((p) => p.status !== "CANCELLED");
  const transfers = (s?.transfers || []).filter((t) => t.status !== "CANCELLED");
  const counts = s?.counts || [];
  const banks = (s?.banks || []).map((b) => ({ ...b, sales: Number(b.billsCents || 0) + Number(b.riderCents || 0) })).filter((b) => b.sales > 0);
  const credit = (s?.creditCustomers || []).filter((c) => Number(c.cents) > 0);
  const side = (x) => (x?.account === "BANK" ? bankName(x.label) : ACC[x?.account] || x?.label || "");

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-xl font-bold">Shop · {client?.name}</h1>
      <div className="flex items-center gap-2 text-sm">
        <label className="text-slate-400" htmlFor="pos-day-date">Day</label>
        <input id="pos-day-date" type="date" className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100"
          value={date} onChange={(e) => setDate(e.target.value)} />
      </div>
    </div>
  );

  if (tab === "money") {
    return (
      <div className="space-y-3">
        {header}
        <div className={box}><p className="text-sm text-slate-300">Money paid out and transfers are entered on the POS. The list for the day is on the Today tab.</p></div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {header}
      {loading ? <div className="text-sm text-slate-400">Loading…</div> : null}
      {state.err ? <div className="rounded-lg bg-rose-900/40 px-3 py-2 text-sm text-rose-200">{state.err}</div> : null}
      {!loading && !state.err && !s ? (
        <div className={box}><p className="text-sm text-slate-300">The POS hasn&apos;t sent {shortDate(date)} yet. Close the shift on the POS.</p></div>
      ) : null}
      {!loading && s ? (
        <>
          <div className={`${box} flex flex-wrap items-center justify-between gap-2 text-sm`}>
            <span>Day {shortDate(date)}{sent ? ` · Sent by the POS ${sent}` : ""}</span>
            {checked ? <span className="text-emerald-300">✓ Office checked</span> : <span className="text-amber-300">Waiting for the office</span>}
          </div>

          <div className={box}>
            <div className="font-semibold">Sales</div>
            <ul className="mt-2 space-y-1 text-sm text-slate-300">
              <li className="flex justify-between"><span>Total</span><span className="font-semibold text-slate-100">{m(s.grossSalesCents ?? s.totalCents)}</span></li>
              <li className="flex justify-between"><span>Cash</span><span>{m(s.cashCents)}</span></li>
              {banks.map((b) => <li key={b.accountId} className="flex justify-between"><span>{bankName(b.label)} machine</span><span>{m(b.sales)}</span></li>)}
              {credit.map((c) => <li key={c.posCustomerId} className="flex justify-between"><span>Credit · {c.name || c.customerCode}</span><span>{m(c.cents)}</span></li>)}
              {s.orderCount ? <li className="text-xs text-slate-500">{s.orderCount} bills</li> : null}
            </ul>
          </div>

          <div className={box}>
            <div className="font-semibold">Money paid out ({payouts.length})</div>
            {payouts.length ? (
              <ul className="mt-2 space-y-1 text-sm text-slate-300">
                {payouts.map((p) => (
                  <li key={p.id} className="flex justify-between gap-2">
                    <span>#{p.no} · {KIND[p.payType] || KIND[p.kind] || p.kind}{p.payTo?.name ? ` · ${p.payTo.name}` : ""} · {(p.parts || []).map((x) => (x.account === "BANK" ? bankName(x.bankName) : ACC[x.account] || x.account)).join(" + ")}</span>
                    <span>{m(p.totalCents)}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="mt-1 text-sm text-slate-500">None.</p>}
          </div>

          <div className={box}>
            <div className="font-semibold">Transfers ({transfers.length})</div>
            {transfers.length ? (
              <ul className="mt-2 space-y-1 text-sm text-slate-300">
                {transfers.map((t) => <li key={t.id} className="flex justify-between gap-2"><span>#{t.no} · {side(t.from)} → {side(t.to)}</span><span>{m(t.cents)}</span></li>)}
              </ul>
            ) : <p className="mt-1 text-sm text-slate-500">None.</p>}
          </div>

          <div className={box}>
            <div className="font-semibold">Money counts</div>
            {counts.length ? counts.map((c, i) => (
              <p key={c.shiftId || i} className="mt-1 text-sm text-slate-300">
                {counts.length > 1 ? `Shift ${i + 1}: ` : ""}
                Opening {c.open ? <span className="text-emerald-300">✓</span> : <span className="text-amber-300">not done</span>}
                {" · "}Closing {c.close ? <span className="text-emerald-300">✓</span> : <span className="text-amber-300">not done</span>}
              </p>
            )) : <p className="mt-1 text-sm text-slate-500">No counts for this day.</p>}
          </div>
        </>
      ) : null}
    </div>
  );
}
