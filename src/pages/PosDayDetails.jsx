import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { collection, doc, getDoc, getDocs, query, where } from "firebase/firestore";
import { getBytes, ref as storageRef } from "firebase/storage";
import { db, storage } from "../firebase";
import { useClient } from "../context/ClientContext";
import { formatMoney } from "../utils/money.js";

/**
 * POS day details (read-only): the day file the restaurant POS sends when its
 * shift closes — every bill with items and payments, receipts, advance, riders.
 */
function todayYmd() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function gunzipJson(bytes) {
  const ds = new DecompressionStream("gzip");
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return JSON.parse(await new Response(stream).text());
}

const TABS = [
  ["summary", "Summary"],
  ["bills", "Bills"],
  ["receipts", "Receipts"],
  ["advance", "Advance"],
  ["riders", "Riders"],
];

function Card({ label, value, warn }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/50 px-3 py-2">
      <div className="text-xs text-slate-400">{label}</div>
      <div className={`font-semibold ${warn ? "text-amber-300" : "text-white"}`}>{value}</div>
    </div>
  );
}

function Table({ head, rows, foot }) {
  if (!rows.length) return <p className="py-6 text-center text-sm text-slate-500">Nothing for this day.</p>;
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-800">
      <table className="min-w-full text-sm">
        <thead className="bg-slate-900 text-left text-xs uppercase tracking-wide text-slate-400">
          <tr>{head.map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-slate-800 text-slate-200">{rows}</tbody>
        {foot ? <tfoot className="bg-slate-900/70 font-semibold text-white">{foot}</tfoot> : null}
      </table>
    </div>
  );
}

export default function PosDayDetails() {
  const { activeClientId, activeClientData } = useClient();
  const [params, setParams] = useSearchParams();
  const [date, setDateRaw] = useState(params.get("date") || todayYmd());
  const setDate = (d) => {
    setDateRaw(d);
    setParams({ date: d }, { replace: true });
  };
  const key = `${activeClientId}_${date}`;
  const [loaded, setLoaded] = useState({ key: "", error: "", day: null, file: null, bytes: null, zReport: null });
  const [tab, setTab] = useState("summary");
  const [q, setQ] = useState("");
  const [fType, setFType] = useState("");
  const [fPay, setFPay] = useState("");
  const [open, setOpen] = useState("");

  useEffect(() => {
    if (!activeClientId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    let alive = true;
    const k = `${activeClientId}_${date}`;
    const setState = (v) => setLoaded({ key: k, ...v });
    (async () => {
      try {
        const snap = await getDoc(doc(db, "pos_day_summaries", `${activeClientId}_${date}`));
        if (!snap.exists()) {
          if (alive) setState({ error: "", day: null, file: null, bytes: null, zReport: null });
          return;
        }
        const day = snap.data();
        const bytes = await getBytes(storageRef(storage, day.filePath));
        const file = await gunzipJson(bytes);
        let zReport = null;
        try {
          const z = await getDocs(query(collection(db, "z_reports"), where("clientId", "==", activeClientId), where("businessDate", "==", date)));
          zReport = z.docs[0]?.data() || null;
        } catch {
          zReport = null;
        }
        if (alive) setState({ error: "", day, file, bytes, zReport });
      } catch (err) {
        if (alive) setState({ error: err?.message || "Could not open the day file.", day: null, file: null, bytes: null, zReport: null });
      }
    })();
    return () => { alive = false; };
  }, [activeClientId, date]);

  const valid = Boolean(activeClientId) && /^\d{4}-\d{2}-\d{2}$/.test(date);
  const state = loaded.key === key
    ? { ...loaded, loading: false }
    : { loading: valid, error: "", day: null, file: null, bytes: null, zReport: null };
  const file = state.file;
  const s = file?.summary || state.day?.summary || {};
  const dec = Number(s.currencyDecimals ?? 3);
  const m = (cents) => formatMoney(Number(cents || 0) / 10 ** dec, dec);
  const bills = file?.bills || [];
  const types = [...new Set(bills.map((b) => b.orderType).filter(Boolean))];
  const shown = (() => {
    const term = q.trim().toLowerCase();
    return bills.filter((b) => {
      if (fType && b.orderType !== fType) return false;
      if (fPay === "VOID" && b.status !== "VOID") return false;
      if (fPay && fPay !== "VOID") {
        if (b.status === "VOID") return false;
        const p = b.payment || {};
        const has = { CASH: p.cashCents > 0, BANK: p.bankCents > 0, CREDIT: p.creditCents > 0, ADVANCE: p.advanceCents > 0, UNPAID: p.dueCents > 0 }[fPay];
        if (!has) return false;
      }
      if (!term) return true;
      return [b.orderNumber, b.token != null ? String(b.token).padStart(3, "0") : "", b.customer?.name, b.customer?.phone, b.customer?.code, b.rider?.name]
        .some((x) => String(x || "").toLowerCase().includes(term));
    });
  })();

  function download() {
    if (!state.bytes) return;
    const url = URL.createObjectURL(new Blob([state.bytes], { type: "application/gzip" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `POS-day-${activeClientData?.name || activeClientId}-${date}.json.gz`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  const z = state.zReport;
  const zCompare = z ? [
    ["Cash", Number(z.cashTotal || 0), Number(s.cashCents || 0) / 10 ** dec],
    ["Bank", Number(z.bankTotal || 0), Number(s.bankCents || 0) / 10 ** dec],
    ["Credit", Number(z.creditSalesTotal || 0), Number(s.creditSalesCents || 0) / 10 ** dec],
  ] : [];

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-white">POS day details</h1>
          <p className="mt-1 text-sm text-slate-400">{activeClientData?.name || activeClientId} · read-only copy sent by the restaurant POS</p>
        </div>
        <div className="flex items-end gap-2">
          <label className="text-sm text-slate-300">Business date
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
              className="mt-1 block rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-white" />
          </label>
          <button type="button" onClick={download} disabled={!state.bytes}
            className="rounded-xl border border-slate-700 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-40">⬇ Download file</button>
        </div>
      </div>

      {state.loading ? <p className="text-slate-400">Opening the day file…</p> : null}
      {state.error ? <p className="rounded-xl border border-red-900 bg-red-950/40 p-3 text-red-200">{state.error}</p> : null}
      {!state.loading && !state.error && !state.day ? (
        <p className="rounded-xl border border-slate-800 bg-slate-900/40 p-6 text-center text-slate-400">
          No POS day file for {date}. The POS sends it when the shift for that day is closed.
        </p>
      ) : null}

      {file ? (
        <>
          <p className="text-xs text-slate-500">Sent {state.day?.receivedAt ? new Date(state.day.receivedAt).toLocaleString([], { hour12: false }) : ""} · {bills.length} bills · {Math.round((state.day?.fileBytes || 0) / 1024)} KB</p>
          <nav className="flex flex-wrap gap-2">
            {TABS.map(([k, label]) => (
              <button key={k} type="button" onClick={() => setTab(k)}
                className={`rounded-full border px-3 py-1.5 text-sm ${tab === k ? "border-blue-500 bg-blue-500/20 text-white" : "border-slate-700 text-slate-300 hover:bg-slate-800"}`}>{label}</button>
            ))}
          </nav>

          {tab === "summary" ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Card label="Orders" value={String(s.orderCount || 0)} />
                <Card label="Sales total" value={m(s.grossSalesCents)} />
                <Card label="Discount" value={m(s.discountCents)} />
                <Card label="Tax" value={m(s.taxCents)} />
                <Card label="Cash" value={m(s.cashCents)} />
                <Card label="Bank" value={m(s.bankCents)} />
                <Card label="Credit given" value={m(s.creditSalesCents)} />
                <Card label="Paid from advance" value={m(s.advanceUsedCents)} />
                <Card label="Unpaid" value={m(s.outstandingCents)} warn={s.outstandingCents > 0} />
                <Card label="Voids" value={`${s.voids?.count || 0} · ${m(s.voids?.cents)}`} warn={s.voids?.count > 0} />
                <Card label="Credit collected" value={m(s.creditCollected?.totalCents)} />
                <Card label="Cash in hand (POS)" value={m(s.cashInHand?.totalCents)} />
              </div>
              {z ? (
                <div>
                  <h2 className="mb-2 font-semibold text-white">Saved Z-report vs POS</h2>
                  <Table head={["", "Z-report", "POS", "Difference"]} rows={zCompare.map(([k, a, b]) => (
                    <tr key={k}><td className="px-3 py-2">{k}</td><td className="px-3 py-2">{formatMoney(a, dec)}</td><td className="px-3 py-2">{formatMoney(b, dec)}</td>
                      <td className={`px-3 py-2 font-semibold ${Math.abs(a - b) > 0.0005 ? "text-amber-300" : "text-emerald-300"}`}>{Math.abs(a - b) > 0.0005 ? formatMoney(a - b, dec) : "✓ same"}</td></tr>
                  ))} />
                </div>
              ) : <p className="text-sm text-slate-500">No Z-report saved for this date yet.</p>}
              <div>
                <h2 className="mb-2 font-semibold text-white">Bank accounts</h2>
                <Table head={["Account", "Bills", "Rider", "Receipts", "Advance", "Total"]} rows={(s.banks || []).map((b) => (
                  <tr key={b.accountId || b.label}><td className="px-3 py-2">{b.label}</td><td className="px-3 py-2">{m(b.billsCents)}</td><td className="px-3 py-2">{m(b.riderCents)}</td>
                    <td className="px-3 py-2">{m(b.receiptsCents)}</td><td className="px-3 py-2">{m(b.advanceCents)}</td><td className="px-3 py-2 font-semibold">{m(b.totalCents)}</td></tr>
                ))} />
              </div>
              <div>
                <h2 className="mb-2 font-semibold text-white">Credit given</h2>
                <Table head={["Customer", "Phone", "Amount"]} rows={(s.creditCustomers || []).map((c) => (
                  <tr key={c.posCustomerId}><td className="px-3 py-2">{[c.customerCode, c.name].filter(Boolean).join(" ")}</td><td className="px-3 py-2">{c.phone}</td><td className="px-3 py-2 font-semibold">{m(c.cents)}</td></tr>
                ))} />
              </div>
              <div>
                <h2 className="mb-2 font-semibold text-white">By order type</h2>
                <Table head={["Type", "Orders", "Total"]} rows={(s.byOrderType || []).map((t) => (
                  <tr key={t.orderType}><td className="px-3 py-2">{t.orderType}</td><td className="px-3 py-2">{t.orderCount}</td><td className="px-3 py-2">{m(t.totalCents)}</td></tr>
                ))} />
              </div>
            </div>
          ) : null}

          {tab === "bills" ? (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="🔍 Token, invoice, customer, phone, rider"
                  className="min-w-[240px] flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-white" />
                <select value={fType} onChange={(e) => setFType(e.target.value)} className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-white">
                  <option value="">All types</option>{types.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                <select value={fPay} onChange={(e) => setFPay(e.target.value)} className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-white">
                  <option value="">All payments</option><option value="CASH">Cash</option><option value="BANK">Bank</option>
                  <option value="CREDIT">Credit</option><option value="ADVANCE">Advance</option><option value="UNPAID">Unpaid</option><option value="VOID">Voided</option>
                </select>
              </div>
              <Table head={["Token", "Invoice", "Time", "Type", "Customer", "Total", "Payment", "Rider"]}
                rows={shown.map((b) => {
                  const p = b.payment || {};
                  const pay = b.status === "VOID" ? "VOID" : [p.cashCents && `Cash ${m(p.cashCents)}`, ...(p.banks?.length ? p.banks.map((x) => `${x.name} ${m(x.cents)}`) : p.bankCents ? [`Bank ${m(p.bankCents)}`] : []),
                    p.creditCents && `Credit ${m(p.creditCents)}`, p.advanceCents && `Advance ${m(p.advanceCents)}`, p.dueCents && `Unpaid ${m(p.dueCents)}`].filter(Boolean).join(" + ");
                  const isOpen = open === b.orderId;
                  return [
                    <tr key={b.orderId} onClick={() => setOpen(isOpen ? "" : b.orderId)}
                      className={`cursor-pointer hover:bg-slate-800/60 ${b.status === "VOID" ? "text-slate-500 line-through" : ""}`}>
                      <td className="px-3 py-2 font-semibold">{b.token != null ? String(b.token).padStart(3, "0") : "—"}</td>
                      <td className="px-3 py-2">{b.orderNumber}</td>
                      <td className="px-3 py-2">{b.createdAt ? new Date(b.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }) : ""}</td>
                      <td className="px-3 py-2">{b.orderType}</td>
                      <td className="px-3 py-2">{[b.customer?.code, b.customer?.name].filter(Boolean).join(" ") || "—"}</td>
                      <td className="px-3 py-2 font-semibold">{m(b.totalCents)}</td>
                      <td className="px-3 py-2">{pay || "—"}</td>
                      <td className="px-3 py-2">{b.rider?.name || "—"}</td>
                    </tr>,
                    isOpen ? (
                      <tr key={`${b.orderId}-d`} className="bg-slate-950/60">
                        <td colSpan={8} className="px-4 py-3 text-sm">
                          {b.customer ? <p className="text-slate-300">{[b.customer.name, b.customer.phone, b.customer.address].filter(Boolean).join(" · ")}</p> : null}
                          <ul className="mt-2 space-y-1">
                            {b.lines.map((l, i) => (
                              <li key={i} className="flex justify-between gap-4">
                                <span>{l.qty} × {l.name}{l.variant ? ` (${l.variant})` : ""}{l.addons?.length ? ` + ${l.addons.map((a) => a.name).join(", ")}` : ""}{l.notes?.length ? ` · ${l.notes.join(", ")}` : ""}{l.priceChanged ? " · price changed" : ""}</span>
                                <span>{m(l.totalCents)}</span>
                              </li>
                            ))}
                          </ul>
                          <p className="mt-2 text-slate-400">
                            {b.discount ? `Discount ${m(b.discount.cents)}${b.discount.reason ? ` (${b.discount.reason})` : ""} · ` : ""}
                            {b.deliveryCents ? `Delivery ${m(b.deliveryCents)} · ` : ""}Tax {m(b.taxCents)} · Total {m(b.totalCents)}
                            {b.note ? ` · Note: ${b.note}` : ""}
                          </p>
                          {b.voided ? <p className="mt-1 text-amber-300">Voided: {b.voided.reason}</p> : null}
                        </td>
                      </tr>
                    ) : null,
                  ];
                })}
                foot={<tr><td colSpan={5} className="px-3 py-2">{shown.length} bills</td><td className="px-3 py-2">{m(shown.filter((b) => b.status !== "VOID").reduce((n, b) => n + b.totalCents, 0))}</td><td colSpan={2} /></tr>} />
            </div>
          ) : null}

          {tab === "receipts" ? (
            <Table head={["Receipt", "Customer", "Bills", "Cash", "Bank", "Advance", "Total", "By"]} rows={(file.receipts || []).map((r) => (
              <tr key={r.receiptId} className={r.status === "ACTIVE" ? "" : "text-slate-500 line-through"}>
                <td className="px-3 py-2">{r.receiptNo}</td><td className="px-3 py-2">{[r.customerCode, r.customerName].filter(Boolean).join(" ")}</td>
                <td className="px-3 py-2">{(r.lines || []).map((l) => l.orderNumber).join(", ")}</td><td className="px-3 py-2">{m(r.cashCents)}</td>
                <td className="px-3 py-2">{m(r.bankCents)}</td><td className="px-3 py-2">{m(r.advanceCents)}</td><td className="px-3 py-2 font-semibold">{m(r.totalCents)}</td><td className="px-3 py-2">{r.createdBy}</td>
              </tr>
            ))} />
          ) : null}

          {tab === "advance" ? (
            <div className="space-y-3">
              {file.advance ? (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
                  <Card label="Opening" value={m(file.advance.openingCents)} />
                  <Card label="Received" value={m(file.advance.receivedCents)} />
                  <Card label="Used on bills" value={m(file.advance.usedOnBillsCents)} />
                  <Card label="Used on receipts" value={m(file.advance.usedOnReceiptsCents)} />
                  <Card label="Given back" value={m(file.advance.returnedCents)} />
                  <Card label="Closing" value={m(file.advance.closingCents)} />
                </div>
              ) : null}
              <Table head={["Customer", "What", "Bill / Payment", "Cash", "Bank", "Amount", "By"]} rows={(file.advance?.movements || []).map((x, i) => (
                <tr key={i}><td className="px-3 py-2">{[x.customerCode, x.name].filter(Boolean).join(" ")}</td><td className="px-3 py-2">{x.label}</td><td className="px-3 py-2">{x.ref || "—"}</td>
                  <td className="px-3 py-2">{x.cashCents ? m(x.cashCents) : "—"}</td><td className="px-3 py-2">{x.bankCents ? m(x.bankCents) : "—"}</td>
                  <td className={`px-3 py-2 font-semibold ${x.amountCents < 0 ? "text-amber-300" : ""}`}>{x.amountCents < 0 ? "−" : "+"}{m(Math.abs(x.amountCents))}</td><td className="px-3 py-2">{x.by}</td></tr>
              ))} />
            </div>
          ) : null}

          {tab === "riders" ? (
            <Table head={["Rider", "Bills", "Total", "Cash", "Bank", "Credit", "Commission", "Still with rider"]} rows={(file.riders || []).map((r, i) => (
              <tr key={i}><td className="px-3 py-2">{r.riderName || "—"}</td><td className="px-3 py-2">{r.billCount ?? "—"}</td>
                <td className="px-3 py-2">{m(r.totalCents)}</td><td className="px-3 py-2">{m(r.cashCents)}</td>
                <td className="px-3 py-2">{m(r.bankCents)}</td><td className="px-3 py-2">{m(r.creditCents)}</td>
                <td className="px-3 py-2">{m(r.commissionCents)}</td>
                <td className={`px-3 py-2 ${r.stillWithRiderCents > 0 ? "font-semibold text-amber-300" : ""}`}>{m(r.stillWithRiderCents)}</td></tr>
            ))} />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
