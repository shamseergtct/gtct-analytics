import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { collection, doc, getDoc, getDocs, query, where } from "firebase/firestore";
import { db } from "../../firebase";
import { formatMoney } from "../../utils/money.js";
import { posMoney } from "../../utils/posDayLinks.js";

const norm = (s) => String(s || "").trim().toLowerCase();
const digits = (s) => String(s || "").replace(/\D/g, "");
const rowId = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `r${Date.now()}${Math.random()}`);

/**
 * Restaurant POS day summary for this business date (sent by the POS when its
 * shift closes). "Fill from POS" pre-fills the Z sales breakdown; staff still
 * check it, pick any missing customer / bank, enter cash counted and save as
 * normal. Nothing is saved by this card.
 */
export default function PosDayFill({ clientId, businessDate, decimals, parties = [], bankAccounts = [], onFill }) {
  const key = `${clientId}_${businessDate}`;
  const [loaded, setLoaded] = useState({ key: "", data: null });
  const [busy, setBusy] = useState(false);
  const [noteFor, setNoteFor] = useState({ key: "", text: "" });
  const setNote = (text) => setNoteFor({ key, text });
  const note = noteFor.key === key ? noteFor.text : "";

  // One-time read (no live listener): a listener that is refused (rules not yet
  // deployed / no access) can break Firestore's other listeners on this page.
  useEffect(() => {
    if (!clientId || !/^\d{4}-\d{2}-\d{2}$/.test(String(businessDate || ""))) return undefined;
    const k = `${clientId}_${businessDate}`;
    let alive = true;
    const read = () => getDoc(doc(db, "pos_day_summaries", k))
      .then((snap) => { if (alive) setLoaded({ key: k, data: snap.exists() ? snap.data() : null }); })
      .catch(() => { if (alive) setLoaded({ key: k, data: null }); });
    void read();
    // Check again when staff come back to this tab (the POS may have sent it meanwhile).
    const onFocus = () => { if (!document.hidden) void read(); };
    document.addEventListener("visibilitychange", onFocus);
    return () => { alive = false; document.removeEventListener("visibilitychange", onFocus); };
  }, [clientId, businessDate]);

  const day = loaded.key === key ? loaded.data : null;
  if (!day?.summary) return null;
  const s = day.summary;
  const dec = Number(s.currencyDecimals ?? decimals ?? 3);
  const m = (c) => formatMoney(posMoney(c, dec), dec);
  const received = day.receivedAt ? new Date(day.receivedAt).toLocaleString([], { hour12: false }) : "";

  async function fill() {
    setBusy(true);
    setNote("");
    try {
      const snap = await getDocs(query(collection(db, "pos_party_links"), where("clientId", "==", clientId)));
      const links = new Map(snap.docs.map((d) => [d.data().posCustomerId, d.data()]));
      const partyById = new Map(parties.map((p) => [p.id, p]));
      const linkedParty = (key) => {
        const l = links.get(key);
        const p = l && partyById.get(l.partyId);
        return p ? { partyId: p.id, partyName: p.name || l.partyName || "" } : null;
      };
      let missing = 0;
      // Cash: one line (pick the cash customer once, then remembered).
      const cashParty = linkedParty("cash");
      if (!cashParty && s.cashCents) missing += 1;
      const cash = s.cashCents
        ? [{ rowId: rowId(), partyId: cashParty?.partyId || "", partyName: cashParty?.partyName || "", amount: String(posMoney(s.cashCents, dec)), posKey: "cash" }]
        : [];
      // Bank: one line per POS bank account (bill payments only).
      const bank = (s.banks || []).filter((b) => Number(b.billsCents) > 0).map((b) => {
        const l = links.get(`bank:${b.accountId}`);
        let acc = l && bankAccounts.find((a) => a.id === l.partyId);
        // POS label is "Name · Bank": match the Analytics account by either part.
        const parts = norm(b.label).split(/\s*·\s*/).filter(Boolean);
        if (!acc) acc = bankAccounts.find((a) => [norm(a.accountName), norm(a.bankName)].some((n) => n && (n === norm(b.label) || parts.includes(n))));
        if (!acc) missing += 1;
        return { rowId: rowId(), bankAccountId: acc?.id || "", bankAccountName: acc?.accountName || "",
          amount: String(posMoney(b.billsCents, dec)), posAccountId: b.accountId || "" };
      });
      if (!bank.length && s.bankCents) {
        missing += 1;
        bank.push({ rowId: rowId(), bankAccountId: "", bankAccountName: "", amount: String(posMoney(s.bankCents, dec)), posAccountId: "" });
      }
      // Credit: one line per POS customer.
      const credit = (s.creditCustomers || []).filter((c) => Number(c.cents) > 0).map((c) => {
        let p = linkedParty(c.posCustomerId);
        if (!p) {
          const byPhone = digits(c.phone) && parties.find((x) => digits(x.contact || x.phone) && digits(x.contact || x.phone).endsWith(digits(c.phone).slice(-8)));
          const byName = parties.find((x) => norm(x.name) === norm(c.name));
          const hit = byPhone || byName;
          p = hit ? { partyId: hit.id, partyName: hit.name || "" } : null;
        }
        if (!p) missing += 1;
        // Not matched yet: the POS name is put in the search box so staff can pick the party.
        return { rowId: rowId(), partyId: p?.partyId || "", partyName: p?.partyName || c.name || "",
          amount: String(posMoney(c.cents, dec)), posCustomerId: c.posCustomerId || "",
          posName: [c.customerCode, c.name, c.phone].filter(Boolean).join(" · ") };
      });
      onFill({ cash, bank, credit });
      setNote(missing
        ? `Filled. ${missing} line${missing === 1 ? "" : "s"} need a customer / bank chosen (the POS name is shown). Your choice is remembered next time.`
        : "Filled from POS. Check the lines, enter cash counted, then save.");
    } catch (err) {
      setNote(err?.message || "Could not fill from POS.");
    } finally {
      setBusy(false);
    }
  }

  const credits = s.creditCustomers || [];
  return (
    <section className="mt-5 rounded-2xl border border-emerald-800/60 bg-emerald-950/30 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-emerald-200">📥 POS day summary · {businessDate}</div>
          <p className="mt-0.5 text-xs text-slate-400">Sent by the restaurant POS{received ? ` at ${received}` : ""}{day.sendCount > 1 ? ` (sent ${day.sendCount} times — latest shown)` : ""}.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to={`/reports/pos-day?date=${businessDate}`} className="rounded-xl border border-slate-700 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800">
            View bills
          </Link>
          <button type="button" disabled={busy} onClick={() => void fill()}
            className="rounded-xl bg-emerald-600 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-60">
            {busy ? "Filling…" : "📥 Fill from POS"}
          </button>
        </div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        {[
          ["Orders", String(s.orderCount || 0)],
          ["Gross sales", m(s.grossSalesCents)],
          ["Cash", m(s.cashCents)],
          ["Bank", m(s.bankCents)],
          ["Credit", `${m(s.creditSalesCents)}${credits.length ? ` · ${credits.length}` : ""}`],
          ["Paid from advance", m(s.advanceUsedCents)],
          ["Unpaid", m(s.outstandingCents)],
          ["Voids", `${s.voids?.count || 0} · ${m(s.voids?.cents)}`],
        ].map(([k, v]) => (
          <div key={k} className="rounded-xl border border-slate-800 bg-slate-950/50 px-3 py-2">
            <div className="text-xs text-slate-400">{k}</div>
            <div className="font-semibold text-white">{v}</div>
          </div>
        ))}
      </div>
      {Number(s.advanceUsedCents) > 0 || Number(s.outstandingCents) > 0 ? (
        <p className="mt-2 text-xs text-amber-300/90">
          Bills paid from customer advance and unpaid bills are not cash, bank or credit, so they are not part of this Z-report.
        </p>
      ) : null}
      {note ? <p className="mt-2 text-sm text-emerald-200">{note}</p> : null}
    </section>
  );
}
