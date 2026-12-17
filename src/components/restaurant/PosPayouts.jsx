import { useEffect, useMemo, useState } from "react";
import { collection, getDoc, getDocs, query, where, doc, serverTimestamp, setDoc } from "firebase/firestore";
import { db } from "../../firebase";
import { useAuth } from "../../context/AuthContext";
import { markDoc } from "../../utils/clientDocs.js";
import { openBill } from "../../utils/billFloat.js";
import { isOperationalBankAccount } from "../../utils/bankAccountTypes.js";
import { useClient } from "../../context/ClientContext.jsx";
import PurchaseBillModal from "../purchase/PurchaseBillModal.jsx";
import {
  EXPENSE_CATEGORIES, POS_PAY_LABEL, PURCHASE_CATEGORIES, findPostedPayoutRefs, payoutDefaults, payoutPartRef, postPayout,
} from "./posPayoutPost.js";

const KIND = { PURCHASE: "Purchase", EXPENSE: "Expense", SALARY: "Salary", OTHER: "Other" };
const ACCOUNT = { CASH: "Drawer cash", PETTY: "Petty cash" };

/**
 * Quick payouts the shop made (POS Money menu). The office picks party and
 * category (and bill no.) from the photo, then posts each payout once to
 * Purchases & Expenses; the photo in Documents is marked entered.
 */
const normName = (s) => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();

export default function PosPayouts({ clientId, businessDate, payouts, bankAccounts, bankLink, openShift, userId, canPost, canCreateParty = false, decimals, m }) {
  const { user, displayName } = useAuth();
  const [parties, setParties] = useState({ clientId: "", list: [] });
  const [postedFor, setPostedFor] = useState({ key: "", map: null });
  const [form, setForm] = useState({});
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState({ id: "", text: "", bad: false });
  const { activeClientData } = useClient();
  // Purchase payouts with their bill entered (purchases.posPayoutId): id → { poNumber, total }.
  const [billed, setBilled] = useState({ key: "", map: new Map() });
  const [billFor, setBillFor] = useState(null);
  const payoutIds = useMemo(() => payouts.map((p) => p.id).join("|"), [payouts]);
  useEffect(() => {
    const ids = payoutIds ? payoutIds.split("|") : [];
    if (!clientId || !ids.length) return undefined;
    let alive = true;
    (async () => {
      const map = new Map();
      for (let i = 0; i < ids.length; i += 30) {
        const snap = await getDocs(query(collection(db, "purchases"), where("clientId", "==", clientId), where("posPayoutId", "in", ids.slice(i, i + 30))));
        for (const d of snap.docs) {
          const v = d.data() || {};
          if (v.source === "purchase_bill" && v.status !== "VOID") map.set(v.posPayoutId, { poNumber: v.poNumber || "", total: Number(v.amount) || 0, purchaseId: d.id });
        }
      }
      if (alive) setBilled({ key: payoutIds, map });
    })().catch(() => {});
    return () => { alive = false; };
  }, [clientId, payoutIds]);
  const refs = useMemo(() => payouts.flatMap((p) => (p.parts || []).map((x) => payoutPartRef(p, x))), [payouts]);
  const key = `${clientId}|${refs.join("|")}`;

  useEffect(() => {
    if (!clientId) return undefined;
    let alive = true;
    getDocs(query(collection(db, "parties"), where("clientId", "==", clientId)))
      .then((snap) => { if (alive) setParties({ clientId, list: snap.docs.map((d) => ({ id: d.id, ...d.data() })) }); })
      .catch(() => { if (alive) setParties({ clientId, list: [] }); });
    return () => { alive = false; };
  }, [clientId]);
  useEffect(() => {
    if (!clientId || !refs.length) return undefined;
    let alive = true;
    findPostedPayoutRefs(clientId, refs)
      .then((map) => { if (alive) setPostedFor({ key, map }); })
      .catch(() => { if (alive) setPostedFor({ key, map: null }); });
    return () => { alive = false; };
  }, [clientId, key, refs]);

  if (!payouts.length) return null;
  const posted = postedFor.key === key ? postedFor.map : null;
  const partyList = (parties.clientId === clientId ? parties.list : [])
    .filter((p) => p.status !== "INACTIVE" && p.isActive !== false)
    .sort((a, b) => String(a.type || "").localeCompare(String(b.type || "")) || String(a.name || "").localeCompare(String(b.name || "")));
  const partyById = new Map(partyList.map((p) => [p.id, p]));
  const accountById = new Map(bankAccounts.map((a) => [a.id, a]));
  const bankFor = (posId) => {
    const a = accountById.get(bankLink.get(posId));
    return a && a.isActive !== false && isOperationalBankAccount(a) ? a : null;
  };
  // A supplier the shop paid that is not in Parties yet (name only): same name already there → use it.
  const matchNew = (p) => (p.payTo?.isNew
    ? partyList.find((x) => normName(x.name) === normName(p.payTo.name) && ["supplier", "vendor", "both"].includes(normName(x.type)))
      || partyList.find((x) => normName(x.name) === normName(p.payTo.name))
    : null);
  // Pay out from the POS: party, type and category come pre-filled (the office can change them).
  const formOf = (p) => ({ partyId: "", billNo: "", ...payoutDefaults(p.kind, p), ...(matchNew(p) ? { partyId: matchNew(p).id } : {}), ...(form[p.id] || {}) });
  async function createSupplier(p) {
    const name = String(p.payTo?.name || "").trim().replace(/\s+/g, " ");
    const by = userId || user?.uid || "";
    if (!name || !by) { setNote({ id: p.id, text: "Sign in again to add the supplier.", bad: true }); return; }
    setBusy(p.id);
    setNote({ id: "", text: "", bad: false });
    try {
      const ref = doc(collection(db, "parties"));
      await setDoc(ref, { clientId, name, contact: "", type: "Supplier", taxNumber: "", createdBy: by, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      setParties((cur) => ({ clientId, list: [...(cur.clientId === clientId ? cur.list : []), { id: ref.id, clientId, name, contact: "", type: "Supplier" }] }));
      setForm((cur) => ({ ...cur, [p.id]: { ...formOf(p), ...(cur[p.id] || {}), partyId: ref.id } }));
      setNote({ id: p.id, text: `Added supplier “${name}” to Parties. Check and post.`, bad: false });
    } catch (err) {
      setNote({ id: p.id, text: err?.message || "Could not add the supplier.", bad: true });
    } finally {
      setBusy("");
    }
  }
  // Vendor payments: suppliers first.
  const partiesFor = (f) => (f.postAs === "payment"
    ? [...partyList.filter((x) => x.type === "Supplier"), ...partyList.filter((x) => x.type !== "Supplier")]
    : partyList);
  const setField = (p, k, v) => setForm((cur) => {
    const next = { ...formOf(p), ...(cur[p.id] || {}), [k]: v };
    if (k === "entryType") next.category = payoutDefaults(v === "purchase" ? "PURCHASE" : p.kind === "SALARY" ? "SALARY" : "OTHER").category;
    return { ...cur, [p.id]: next };
  });

  function stateOf(p) {
    if (!posted) return { s: "checking" };
    const parts = p.parts || [];
    const done = parts.map((x) => posted.get(payoutPartRef(p, x))).filter(Boolean);
    if (p.status === "CANCELLED") return { s: done.length ? "cancelled-posted" : "cancelled", done };
    if (done.length === parts.length) return { s: "posted", done };
    const needBank = parts.find((x) => x.account === "BANK" && !bankFor(x.bankAccountId));
    if (needBank) return { s: "link-bank", bank: needBank.bankName, done };
    if (parts.some((x) => x.account === "CASH") && !openShift?.id) return { s: "no-shift", done };
    return { s: done.length ? "part" : "ready", done };
  }

  /** Bill confirmed: post this payout as Payment to vendor for that supplier, mark the photo entered. */
  async function afterBill(p, out, { supplier, billNo }) {
    setBillFor(null);
    setBilled((cur) => ({ key: cur.key, map: new Map(cur.map).set(p.id, { poNumber: out.poNumber, total: out.total, purchaseId: out.purchaseId }) }));
    setParties((cur) => (cur.list.some((x) => x.id === supplier.id) ? cur : { clientId, list: [...cur.list, supplier] }));
    let paid = "";
    try {
      const fresh = await findPostedPayoutRefs(clientId, (p.parts || []).map((x) => payoutPartRef(p, x)));
      if ((p.parts || []).every((x) => fresh.has(payoutPartRef(p, x)))) paid = " The payout was already posted.";
      else {
        await postPayout({ clientId, payout: p, entry: { postAs: "payment", entryType: "purchase", category: "COMMODITY", billNo }, party: supplier, bankFor, openShift,
          posDate: businessDate, userId, decimals, already: new Set(fresh.keys()) });
        paid = " Payout posted as Payment to vendor.";
      }
    } catch (e) {
      paid = ` Payout not posted yet (${e?.message || "error"}) — use Post below.`;
    }
    if (p.posDocId) {
      try {
        const docId = `${clientId}_${p.posDocId}`;
        const snap = await getDoc(doc(db, "client_documents", docId));
        if (snap.exists()) await markDoc(docId, "ENTERED", user, displayName, { amount: out.total, entries: 1, purchaseIds: [out.purchaseId], posPayoutId: p.id, poNumber: out.poNumber });
      } catch (e) { console.warn("Could not mark the bill photo entered", e); }
    }
    setNote({ id: p.id, text: `Bill ${out.poNumber} saved (${out.stockAdded} item${out.stockAdded === 1 ? "" : "s"} into stock).${paid}`, bad: paid.includes("not posted") });
    const map = await findPostedPayoutRefs(clientId, refs).catch(() => null);
    setPostedFor({ key, map });
  }

  async function post(p) {
    const f = formOf(p);
    setBusy(p.id);
    setNote({ id: "", text: "", bad: false });
    try {
      const fresh = await findPostedPayoutRefs(clientId, (p.parts || []).map((x) => payoutPartRef(p, x)));
      const ids = await postPayout({ clientId, payout: p, entry: f, party: partyById.get(f.partyId), bankFor, openShift,
        posDate: businessDate, userId, decimals, already: new Set(fresh.keys()) });
      if (p.posDocId && f.postAs !== "payment") {
        // Direct expense: the bill photo sent with the payout is now entered. (Paid as a
        // payment, the photo stays in the inbox until the bill itself is entered as a purchase.)
        const docId = `${clientId}_${p.posDocId}`;
        try {
          const snap = await getDoc(doc(db, "client_documents", docId));
          if (snap.exists()) {
            await markDoc(docId, "ENTERED", user, displayName, {
              amount: Number((p.totalCents / 10 ** decimals).toFixed(decimals)), entries: ids.length, purchaseIds: ids, posPayoutId: p.id,
            });
          }
        } catch (err) {
          console.warn("Could not mark the payout photo entered", err);
        }
      }
      setNote({ id: p.id, text: f.postAs === "payment"
        ? `Posted payout #${p.no} as a payment to ${partyById.get(f.partyId)?.name || "the vendor"} (Payments & Receipts).`
        : `Posted payout #${p.no} to Purchases & Expenses.`, bad: false });
    } catch (err) {
      setNote({ id: p.id, text: err?.message || "Could not post.", bad: true });
    } finally {
      const map = await findPostedPayoutRefs(clientId, refs).catch(() => null);
      setPostedFor({ key, map });
      setBusy("");
    }
  }

  const placeOf = (x) => ACCOUNT[x.account] || x.bankName || "Bank";
  const field = "w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100";
  const waiting = posted ? payouts.filter((p) => ["ready", "part", "link-bank", "no-shift"].includes(stateOf(p).s)).length : 0;
  return (
    <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/40">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3 py-2">
        <span className="text-sm font-semibold text-slate-200">Payouts at the shop</span>
        <span className={`rounded-lg px-2 py-0.5 text-xs ${waiting ? "bg-amber-900/50 text-amber-200" : "bg-emerald-900/50 text-emerald-200"}`}>
          {!posted ? "Checking…" : waiting ? `${waiting} to complete` : "All done"}
        </span>
      </div>
      <ul className="divide-y divide-slate-800">
        {payouts.map((p) => {
          const st = stateOf(p);
          const f = formOf(p);
          const cats = f.entryType === "purchase" ? PURCHASE_CATEGORIES : EXPENSE_CATEGORIES;
          const open = canPost && ["ready", "part", "link-bank", "no-shift"].includes(st.s);
          return (
            <li key={p.id} className="px-3 py-3 text-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className={`text-slate-100 ${p.status === "CANCELLED" ? "line-through opacity-70" : ""}`}>
                    #{p.no} · {POS_PAY_LABEL[p.payType] || KIND[p.kind] || p.kind} · <span className="font-semibold">{m(p.totalCents)}</span>
                  </div>
                  {p.payTo?.name ? (
                    <div className="text-xs text-sky-200">
                      {p.payType === "BILL" ? "Bill: " : "To: "}{p.payTo.name}{p.payTo.code ? ` (${p.payTo.code})` : ""}
                      {p.payMonth ? ` · ${p.payType === "BILL" ? "month" : "salary for"} ${p.payMonth}` : ""}
                      {p.billNo ? ` · bill ${p.billNo}` : ""}
                      {p.payTo.id && !partyById.has(p.payTo.id) && p.payType !== "BILL" ? " · not found in Parties — choose the party" : ""}
                    </div>
                  ) : null}
                  {p.payTo?.isNew ? (
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                      {matchNew(p) ? (
                        <span className="text-emerald-300">New supplier from the shop · matched “{matchNew(p).name}” in Parties</span>
                      ) : (
                        <>
                          <span className="rounded bg-amber-900/50 px-2 py-0.5 text-amber-200">New supplier from the shop: not in Parties</span>
                          {canPost && canCreateParty && ["ready", "part", "link-bank", "no-shift"].includes(st.s) ? (
                            <button type="button" disabled={busy === p.id} onClick={() => void createSupplier(p)}
                              className="rounded-lg border border-sky-600 px-2 py-0.5 font-semibold text-sky-200 hover:bg-sky-900/40 disabled:opacity-50">
                              + Create “{p.payTo.name}” in Parties
                            </button>
                          ) : null}
                          <span className="text-slate-400">or choose an existing party below if it is the same supplier.</span>
                        </>
                      )}
                    </div>
                  ) : null}
                  <div className="text-xs text-slate-400">
                    {(p.parts || []).map((x) => ((p.parts || []).length > 1 ? `${placeOf(x)} ${m(x.cents)}` : placeOf(x))).join(" + ")}
                    {p.note ? ` · ${p.note}` : ""}{p.by ? ` · by ${p.by}` : ""}
                    {p.status === "CANCELLED" && p.cancelReason ? ` · cancelled: ${p.cancelReason}` : ""}
                  </div>
                  {p.posDocId ? (
                    <button type="button" onClick={() => openBill(`${clientId}_${p.posDocId}`)} className="text-xs text-sky-300 hover:underline">
                      📄 Show the bill photo
                    </button>
                  ) : null}
                </div>
                <span className={`text-xs ${{
                  checking: "text-slate-400", ready: "text-sky-300", part: "text-amber-300", posted: "text-emerald-300",
                  "link-bank": "text-amber-300", "no-shift": "text-amber-300", cancelled: "text-slate-400", "cancelled-posted": "text-rose-300",
                }[st.s]}`}>
                  {{
                    checking: "Checking…",
                    ready: "Needs details",
                    part: "Partly posted — post the rest",
                    posted: `✓ Posted${st.done?.[0] ? ` · ${st.done[0].partyName} · ${st.done[0].category}` : ""}`,
                    "link-bank": `Link the POS bank “${st.bank || "Bank"}” above`,
                    "no-shift": "Open a shift to post drawer cash",
                    cancelled: "Cancelled in POS — not posted",
                    "cancelled-posted": `Cancelled in POS after posting — delete it in ${st.done?.[0]?.as === "payment" ? "Payments & Receipts" : "Purchases & Expenses"}`,
                  }[st.s]}
                </span>
              </div>
              {p.kind === "PURCHASE" && !p.payType && p.status !== "CANCELLED" ? (
                billed.map.get(p.id) ? (
                  <div className="mt-2 text-xs text-emerald-300">
                    🧾 Bill entered · {billed.map.get(p.id).poNumber} · {m(Math.round(billed.map.get(p.id).total * 10 ** decimals))}
                  </div>
                ) : canPost ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button type="button" onClick={() => setBillFor(p)} disabled={Boolean(busy)}
                      className="rounded-lg bg-emerald-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-600 disabled:opacity-50">
                      🧾 Enter bill items
                    </button>
                    <span className="text-xs text-slate-400">Items into stock, bill to the supplier, then this payout pays it.</span>
                  </div>
                ) : null
              ) : null}
              {open ? (
                <>
                <div className="mt-2 flex flex-wrap gap-1" role="radiogroup" aria-label={`Post payout ${p.no} as`}>
                  {[["payment", "Payment to vendor"], ...(billed.map.get(p.id) ? [] : [["expense", "Direct expense"]])].map(([v, label]) => (
                    <button key={v} type="button" role="radio" aria-checked={f.postAs === v} onClick={() => setField(p, "postAs", v)}
                      className={`rounded-lg border px-3 py-1 text-xs font-semibold ${f.postAs === v ? "border-sky-500 bg-sky-900/50 text-sky-100" : "border-slate-700 text-slate-300 hover:bg-slate-800"}`}>
                      {label}
                    </button>
                  ))}
                  <span className="self-center text-xs text-slate-500">
                    {f.postAs === "payment" ? "Pays the vendor's bill entered from the inbox." : "No separate bill: posted straight as purchase / expense."}
                  </span>
                </div>
                <div className={`mt-2 grid grid-cols-1 gap-2 ${f.postAs === "payment" ? "sm:grid-cols-[minmax(0,2fr)_7rem_auto]" : "sm:grid-cols-[minmax(0,1.6fr)_8rem_minmax(0,1fr)_7rem_auto]"}`}>
                  <select value={f.partyId} onChange={(e) => setField(p, "partyId", e.target.value)} className={field} aria-label={`Party for payout ${p.no}`}>
                    <option value="">{f.postAs === "payment" ? "Choose vendor…" : "Choose party…"}</option>
                    {partiesFor(f).map((x) => <option key={x.id} value={x.id}>{[x.type, x.partyCode, x.name].filter(Boolean).join(" · ")}</option>)}
                  </select>
                  {f.postAs === "payment" ? null : (
                    <>
                      <select value={f.entryType} onChange={(e) => setField(p, "entryType", e.target.value)} className={field} aria-label="Purchase or expense">
                        <option value="purchase">Purchase</option>
                        <option value="expense">Expense</option>
                      </select>
                      <select value={f.category} onChange={(e) => setField(p, "category", e.target.value)} className={field} aria-label="Category">
                        {cats.map((c) => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </>
                  )}
                  <input value={f.billNo} onChange={(e) => setField(p, "billNo", e.target.value)} placeholder="Bill no." maxLength={60} className={field} aria-label="Bill number" />
                  <button type="button" disabled={busy === p.id || !f.partyId || st.s === "link-bank" || st.s === "no-shift"} onClick={() => void post(p)}
                    className="rounded-lg bg-sky-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-sky-600 disabled:opacity-50">
                    {busy === p.id ? "Posting…" : "Post"}
                  </button>
                </div>
                </>
              ) : null}
              {note.id === p.id ? <p className={`mt-1 text-xs ${note.bad ? "text-rose-300" : "text-emerald-300"}`}>{note.text}</p> : null}
            </li>
          );
        })}
      </ul>
      {billFor ? (
        <PurchaseBillModal clientId={clientId} client={activeClientData} user={user} displayName={displayName} activeShift={openShift}
          source={{ payout: billFor, date: businessDate }}
          onClose={(msg) => { if (msg) setNote({ id: billFor.id, text: msg, bad: false }); setBillFor(null); }}
          onConfirmed={(out, info) => afterBill(billFor, out, info)} />
      ) : null}
      <p className="border-t border-slate-800 px-3 py-2 text-xs text-slate-400">
        The money already left the shop; each payout is posted once — as a payment to the vendor (pays the bill entered from the inbox) or as a direct purchase / expense. Drawer cash goes on the open shift, petty cash as Petti, bank on the linked account on the POS date.
        {!canPost ? " A shop admin posts these." : ""}
      </p>
    </div>
  );
}
