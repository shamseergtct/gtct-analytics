import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { collection, doc, getDoc, getDocs, query, where } from "firebase/firestore";
import { db } from "../firebase";
import { useAuth } from "../context/AuthContext";
import { useClient } from "../context/ClientContext";
import { useShift } from "../context/shift-context";
import { formatMoney, resolveCurrencyDecimals } from "../utils/money.js";
import { listOpenDocs, markDoc } from "../utils/clientDocs.js";
import { PO_STATUS } from "../utils/purchaseOrders.js";
import { openBill } from "../utils/billFloat.js";
import { BILL_CATEGORIES } from "../utils/purchaseBill.js";
import { findPostedPayoutRefs, payoutPartRef } from "../components/restaurant/posPayoutPost.js";
import PurchaseBillModal from "../components/purchase/PurchaseBillModal.jsx";
import ModuleExitButton from "../components/ModuleExitButton.jsx";

/**
 * Purchases: one place for every supplier bill.
 *  - "Enter supplier bill": the bill window (total only, or with items into stock), typed from the paper.
 *  - "Waiting for a bill": what the shop already did that still needs its bill — received / sent
 *    purchase orders, bill photos in the inbox, and POS pay outs for purchases (these open the
 *    Day desk for that day, where the pay out is matched with its bill). One tap, pre-filled.
 *  - Recent bills (last 60 days). Nothing here needs an open shift; the bill date decides the day.
 * Reads only: purchase orders, open documents, the last 14 POS days, and this shop's bills.
 */

const PAYOUT_DAYS = 14;
const RECENT_DAYS = 60;
const card = "rounded-2xl border border-slate-800 bg-slate-900/60 p-4";
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return ymd(d); };
const niceDate = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ""));
  if (!m) return String(s || "");
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
};
const docDate = (d) => d.businessDate || (Number(d.createdAt) ? ymd(new Date(Number(d.createdAt))) : "");
const CAT_LABEL = Object.fromEntries(BILL_CATEGORIES.map((c) => [c.value, c.label]));

export default function PurchaseBills() {
  const navigate = useNavigate();
  const { user, displayName, canManageShopOps } = useAuth();
  const canEditBills = canManageShopOps;
  const { activeClientId, activeClientData } = useClient();
  const { activeShift } = useShift();
  const decimals = resolveCurrencyDecimals(activeClientData);
  const currency = activeClientData?.currency || "";
  const m = (v) => formatMoney(Number(v) || 0, decimals);

  const [data, setData] = useState({ key: "", pos: [], docs: [], payouts: [], bills: [] });
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [note, setNote] = useState({ text: "", bad: false });
  const [billFor, setBillFor] = useState(null); // { source, docRow? }
  const [reload, setReload] = useState(0);

  const load = useCallback(async () => {
    if (!activeClientId) return;
    const clientId = activeClientId;
    setLoading(true);
    setErr("");
    try {
      const since = daysAgo(RECENT_DAYS);
      const payoutDates = Array.from({ length: PAYOUT_DAYS }, (_, i) => daysAgo(i));
      const [poSnap, docs, billSnap, daySnaps] = await Promise.all([
        getDocs(query(collection(db, "purchase_orders"), where("clientId", "==", clientId))),
        listOpenDocs(clientId).catch(() => []),
        getDocs(query(collection(db, "purchases"), where("clientId", "==", clientId), where("source", "==", "purchase_bill"))),
        Promise.all(payoutDates.map((d) => getDoc(doc(db, "pos_day_summaries", `${clientId}_${d}`)).catch(() => null))),
      ]);

      // Purchase orders that were sent or received but have no bill yet.
      const pos = poSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((po) => {
        const st = String(po.status || "").toUpperCase();
        if (po.bill?.purchaseId) return false;
        if (st === PO_STATUS.SENT || st === PO_STATUS.PARTIALLY_RECEIVED) return true;
        return st === PO_STATUS.COMPLETED && Boolean(po.stockReceivedAtMs);
      }).sort((a, b) => String(b.businessDate || "").localeCompare(String(a.businessDate || "")));

      // Bills already entered (this shop), newest first.
      const allBills = billSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((b) => b.status !== "VOID" && b.status !== "DELETED");
      const billedPayouts = new Set(allBills.map((b) => b.posPayoutId).filter(Boolean));
      const bills = allBills.filter((b) => String(b.businessDate || "") >= since)
        .sort((a, b) => String(b.businessDate || "").localeCompare(String(a.businessDate || "")) || Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0));

      // POS pay outs for purchases without a bill (and not posted straight as an expense).
      const raw = [];
      daySnaps.forEach((snap, i) => {
        if (!snap?.exists()) return;
        const s = snap.data()?.summary || snap.data() || {};
        for (const p of Array.isArray(s.payouts) ? s.payouts : []) {
          if (p.kind !== "PURCHASE" || p.payType || p.status === "CANCELLED" || billedPayouts.has(p.id)) continue;
          raw.push({ ...p, date: payoutDates[i], decimals: Number(s.currencyDecimals ?? decimals) });
        }
      });
      const posted = raw.length ? await findPostedPayoutRefs(clientId, raw.flatMap((p) => (p.parts || []).map((x) => payoutPartRef(p, x)))).catch(() => new Map()) : new Map();
      const payouts = raw.filter((p) => !(p.parts || []).some((x) => posted.get(payoutPartRef(p, x))?.as === "expense"));

      // Bill photos in the inbox (not the ones that came with a pay out listed above).
      const payoutDocIds = new Set(payouts.map((p) => (p.posDocId ? `${clientId}_${p.posDocId}` : "")).filter(Boolean));
      const billDocs = (docs || []).filter((d) => d.type === "PURCHASE" && !payoutDocIds.has(d.id));

      setData({ key: clientId, pos, docs: billDocs, payouts, bills });
    } catch (e) {
      setErr(e?.message || "Could not load purchases.");
    } finally {
      setLoading(false);
    }
  }, [activeClientId, decimals]);

  useEffect(() => { void load(); }, [load, reload]);

  const shown = data.key === activeClientId ? data : { pos: [], docs: [], payouts: [], bills: [] };
  const waitingCount = shown.pos.length + shown.docs.length + shown.payouts.length;
  const totals = useMemo(() => {
    const month = ymd(new Date()).slice(0, 7);
    const list = shown.bills.filter((b) => String(b.businessDate || "").startsWith(month));
    return { count: list.length, amount: list.reduce((n, b) => n + (Number(b.amount) || 0), 0), tax: list.reduce((n, b) => n + (Number(b.taxAmount) || 0), 0) };
  }, [shown.bills]);

  /** Edit a saved bill (super admin): opens it filled in; Save reverses the old one and saves the new. */
  async function editBill(b) {
    try {
      let po = null;
      if (b.billMode !== "TOTAL" && b.purchaseOrderId) {
        const snap = await getDoc(doc(db, "purchase_orders", b.purchaseOrderId));
        if (!snap.exists() || snap.data()?.bill?.purchaseId !== b.id) throw new Error("This bill's items could not be found. Refresh and try again.");
        po = { id: snap.id, ...snap.data() };
      }
      setBillFor({ source: { po, edit: { purchase: b, po } } });
    } catch (e) {
      setNote({ text: e?.message || "Could not open the bill.", bad: true });
    }
  }

  async function afterConfirm(out, extra, row) {
    setBillFor(null);
    const parts = [`${extra.edited ? "Bill updated" : "Bill saved"}: ${extra.supplier?.name || "supplier"} · ${m(out.total)}${currency ? ` ${currency}` : ""}.`];
    if (out.stockAdded) parts.push(`${out.stockAdded} item${out.stockAdded === 1 ? "" : "s"} into stock.`);
    if (extra.payment) parts.push(`Paid now (${extra.payment.mode === "BANK" ? "bank" : "cash"}).`);
    if (extra.payError) parts.push(`Payment not saved: ${extra.payError} Use Payments & Receipts.`);
    if (extra.closedMonth) parts.push(`${extra.closedMonth} was closed — press Redo on Month close.`);
    if (row?.kind === "doc") {
      try {
        await markDoc(row.doc.id, "ENTERED", user, displayName, { amount: out.total, entries: 1, purchaseIds: [out.purchaseId], poNumber: out.poNumber });
      } catch {
        parts.push("Could not mark the photo entered (do it in Documents).");
      }
    }
    setNote({ text: parts.join(" "), bad: Boolean(extra.payError) });
    setReload((n) => n + 1);
  }

  if (!activeClientId) return <div className="p-6 text-slate-400">Select a shop to enter purchases.</div>;

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-white">Purchases</h1>
          <p className="text-sm text-slate-400">{activeClientData?.name || ""}</p>
        </div>
        <ModuleExitButton ariaLabel="Close purchases" />
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <button type="button" onClick={() => setBillFor({ source: {} })}
          className="rounded-2xl border border-blue-700 bg-gradient-to-b from-blue-700 to-blue-800 p-4 text-left text-white shadow hover:from-blue-600">
          <div className="text-base font-semibold">+ Enter supplier bill</div>
          <div className="mt-1 text-sm text-blue-100">Got a bill or a photo from the shop? Start here.</div>
        </button>
        <Link to="/purchases" className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 text-left hover:bg-slate-800/60">
          <div className="text-base font-semibold text-white">+ Quick expense</div>
          <div className="mt-1 text-sm text-slate-400">Rent, electricity, salary… amount and category only.</div>
        </Link>
        <Link to="/purchase-orders" className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 text-left hover:bg-slate-800/60">
          <div className="text-base font-semibold text-white">Order from supplier (PO)</div>
          <div className="mt-1 text-sm text-slate-400">Optional. When the bill comes, it shows below to finish.</div>
        </Link>
      </div>

      {note.text ? (
        <div className={`rounded-xl border px-3 py-2 text-sm ${note.bad ? "border-amber-700 bg-amber-950/40 text-amber-100" : "border-emerald-800 bg-emerald-950/40 text-emerald-100"}`} role="status">
          {note.text}
        </div>
      ) : null}
      {err ? <div className="rounded-xl border border-red-800 bg-red-950/40 px-3 py-2 text-sm text-red-200" role="alert">{err}</div> : null}

      <section className={card} aria-labelledby="waiting-title">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="waiting-title" className="font-semibold text-white">Waiting for a bill · {loading && !data.key ? "…" : waitingCount}</h2>
          <button type="button" onClick={() => setReload((n) => n + 1)} className="rounded-lg border border-slate-700 px-3 py-1 text-xs text-slate-300 hover:bg-slate-800" disabled={loading}>
            {loading ? "Loading…" : "Refresh"}
          </button>
        </div>
        <p className="mb-2 mt-1 text-xs text-slate-500">What the shop already did that still needs the supplier bill. Each opens with everything filled in.</p>
        {!loading && data.key && waitingCount === 0 ? <p className="py-3 text-sm text-slate-400">Nothing waiting. 👍</p> : null}
        <ul className="divide-y divide-slate-800">
          {shown.payouts.map((p) => (
            <li key={`pay-${p.id}`} className="flex flex-wrap items-center gap-3 py-2.5">
              <span className="rounded-md bg-emerald-950 px-2 py-0.5 text-[11px] font-bold text-emerald-300">POS PAY OUT</span>
              <div className="min-w-0 flex-1">
                <div className="font-medium text-slate-100">{p.payTo?.name || "Purchase"} · paid at the shop</div>
                <div className="text-xs text-slate-500">{niceDate(p.date)} · #{p.no}{p.posDocId ? " · bill photo attached" : ""}</div>
              </div>
              <span className="font-semibold tabular-nums text-slate-100">{formatMoney((Number(p.totalCents) || 0) / 10 ** p.decimals, p.decimals)}</span>
              <button type="button" onClick={() => navigate(`/day-desk?date=${p.date}`)} className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-blue-500">Open day</button>
            </li>
          ))}
          {shown.pos.map((po) => (
            <li key={`po-${po.id}`} className="flex flex-wrap items-center gap-3 py-2.5">
              <span className="rounded-md bg-blue-950 px-2 py-0.5 text-[11px] font-bold text-blue-300">{po.stockReceivedAtMs ? "PO RECEIVED" : "PO SENT"}</span>
              <div className="min-w-0 flex-1">
                <div className="font-medium text-slate-100">{po.vendorName || "Supplier"} · {po.poNumber || "PO"}</div>
                <div className="text-xs text-slate-500">{niceDate(po.businessDate)} · {Number(po.lineCount || (po.lines || []).length) || 0} items · bill not entered</div>
              </div>
              <button type="button" onClick={() => setBillFor({ source: { po, date: po.businessDate } })} className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-blue-500">Enter bill</button>
            </li>
          ))}
          {shown.docs.map((d) => (
            <li key={`doc-${d.id}`} className="flex flex-wrap items-center gap-3 py-2.5">
              <span className="rounded-md bg-purple-950 px-2 py-0.5 text-[11px] font-bold text-purple-300">BILL PHOTO</span>
              <div className="min-w-0 flex-1">
                <div className="font-medium text-slate-100">{d.note || "Photo sent from the shop"}</div>
                <div className="text-xs text-slate-500">{niceDate(docDate(d))}{d.createdByName ? ` · ${d.createdByName}` : ""}{d.status === "QUERY" ? " · question open" : ""}</div>
              </div>
              <button type="button" onClick={() => openBill(d.id)} className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800">📄 Photo</button>
              <button type="button" onClick={() => setBillFor({ source: { docId: d.id, date: docDate(d) }, row: { kind: "doc", doc: d } })} className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-blue-500">Enter bill</button>
            </li>
          ))}
        </ul>
      </section>

      <section className={card} aria-labelledby="recent-title">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="recent-title" className="font-semibold text-white">Recent bills</h2>
          <span className="text-xs text-slate-400">This month: {totals.count} bill{totals.count === 1 ? "" : "s"} · {m(totals.amount)}{currency ? ` ${currency}` : ""}{totals.tax ? ` · VAT ${m(totals.tax)}` : ""}</span>
        </div>
        {shown.bills.length === 0 ? <p className="py-3 text-sm text-slate-400">{loading ? "Loading…" : `No bills in the last ${RECENT_DAYS} days.`}</p> : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="text-left text-xs text-slate-400">
                <tr><th className="py-2 pr-2">Date</th><th className="pr-2">Supplier</th><th className="pr-2">Bill no.</th><th className="pr-2">Type</th><th className="pr-2 text-right">Total</th><th className="pr-2 text-right">VAT</th>{canEditBills ? <th className="pr-2" /> : null}</tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {shown.bills.slice(0, 50).map((b) => (
                  <tr key={b.id} className="text-slate-200">
                    <td className="py-2 pr-2">{niceDate(b.businessDate)}</td>
                    <td className="pr-2">{b.vendorName || ""}</td>
                    <td className="pr-2 text-slate-400">{b.billNo || "—"}</td>
                    <td className="pr-2 text-slate-400">{b.billMode === "TOTAL" ? `Total only · ${CAT_LABEL[b.category] || b.category}` : `With items${b.lineCount ? ` (${b.lineCount})` : ""}`}{b.posPayoutId ? " · POS pay out" : ""}</td>
                    <td className="pr-2 text-right tabular-nums">{m(b.amount)}</td>
                    <td className="pr-2 text-right tabular-nums text-slate-400">{b.taxAmount ? m(b.taxAmount) : "—"}</td>
                    {canEditBills ? (
                      <td className="pr-2 text-right">
                        <button type="button" onClick={() => void editBill(b)} className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800" aria-label={`Edit bill ${b.billNo || ""} ${b.vendorName || ""}`}>Edit</button>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-xs text-slate-500">Supplier balances: Party Reports. Payments to suppliers: Payments & Receipts.</p>
      </section>

      {billFor ? (
        <PurchaseBillModal clientId={activeClientId} client={activeClientData} user={user} displayName={displayName}
          activeShift={activeShift} source={billFor.source}
          onClose={(msg) => { setBillFor(null); if (typeof msg === "string" && msg) setNote({ text: msg, bad: false }); }}
          onConfirmed={(out, extra) => afterConfirm(out, extra || {}, billFor.row)} />
      ) : null}
    </div>
  );
}
