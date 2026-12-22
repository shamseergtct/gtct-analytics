import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { collection, doc, getDoc, getDocs, query, setDoc, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { db, functions } from "../../firebase";
import { formatMoney } from "../../utils/money.js";
import { posMoney } from "../../utils/posDayLinks.js";
import { normPhone, shopDialCode } from "../../utils/posPhone.js";
import { findPostedPosRefs, posMoneyKind, posMoneyParts, postPosMoneyPart } from "./posMoneyPost.js";
import PosPayouts from "./PosPayouts.jsx";
import PosCounts from "./PosCounts.jsx";
import PosTransfers from "./PosTransfers.jsx";
import { findPostedTransferRefs, postTransfer, transferBlocker } from "./posTransferPost.js";
import PartyPicker from "./PartyPicker.jsx";

const norm = (s) => String(s || "").trim().toLowerCase();
const rowId = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `r${Date.now()}${Math.random()}`);
const NEW_PARTY = "__new__";
const nowMs = () => Date.now();
const sendDayFn = httpsCallable(functions, "restaurantPosOfficeSendDay");

/**
 * Rider cash handed over by bank: older POS versions counted it in Cash (and only
 * the bills in Bank). Move it so Cash + Bank + Credit = sales, like newer POS sends.
 */
function adjustRiderBank(s) {
  const banks = s.banks || [];
  const rider = banks.reduce((n, b) => n + Number(b.riderCents || 0), 0);
  const bills = banks.reduce((n, b) => n + Number(b.billsCents || 0), 0);
  if (!(rider > 0) || Number(s.bankCents || 0) !== bills) return s;
  return { ...s, cashCents: Number(s.cashCents || 0) - rider, bankCents: Number(s.bankCents || 0) + rider };
}

/**
 * Restaurant POS day summary for this business date (sent by the POS when its
 * shift closes). Each POS bank account and credit customer of the day is linked
 * once to an Analytics bank account / party (remembered per shop in
 * pos_party_links); "Fill from POS" then pre-fills the Z sales breakdown from
 * those links. Nothing of the Z-report is saved by this card.
 */
export default function PosDayFill({
  clientId, businessDate, decimals, currency, parties = [], bankAccounts = [],
  canCreateParty = false, canViewBills = true, canPost = false, openShift = null, userId = "", posDay = false,
  onAddCustomer, onFill,
}) {
  const key = `${clientId}_${businessDate}`;
  const [loaded, setLoaded] = useState({ key: "", data: null });
  const [linkQ, setLinkQ] = useState("");
  const [onlyUnlinked, setOnlyUnlinked] = useState(false);
  const [linksFor, setLinksFor] = useState({ key: "", map: new Map() });
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState("");
  const [postedFor, setPostedFor] = useState({ key: "", set: null });
  const [posting, setPosting] = useState(false);
  const [noteFor, setNoteFor] = useState({ key: "", text: "" });
  const [sentFor, setSentFor] = useState({ key: "", at: 0, busy: false });
  const [trPostedFor, setTrPostedFor] = useState({ key: "", set: null });
  const setNote = (text) => setNoteFor({ key, text });
  const note = noteFor.key === key ? noteFor.text : "";

  // One-time reads (no live listener): a refused listener can break the page's other listeners.
  useEffect(() => {
    if (!clientId || !/^\d{4}-\d{2}-\d{2}$/.test(String(businessDate || ""))) return undefined;
    const k = `${clientId}_${businessDate}`;
    let alive = true;
    const read = () => {
      getDoc(doc(db, "pos_day_summaries", k))
        .then((snap) => { if (alive) setLoaded({ key: k, data: snap.exists() ? snap.data() : null }); })
        .catch(() => { if (alive) setLoaded({ key: k, data: null }); });
      getDocs(query(collection(db, "pos_party_links"), where("clientId", "==", clientId)))
        .then((snap) => { if (alive) setLinksFor({ key: k, map: new Map(snap.docs.map((d) => [d.data().posCustomerId, d.data()])) }); })
        .catch(() => { if (alive) setLinksFor({ key: k, map: new Map() }); });
    };
    read();
    // Check again when staff come back to this tab (the POS may have sent it meanwhile).
    const onFocus = () => { if (!document.hidden) read(); };
    document.addEventListener("visibilitychange", onFocus);
    return () => { alive = false; document.removeEventListener("visibilitychange", onFocus); };
  }, [clientId, businessDate]);

  const day = loaded.key === key ? loaded.data : null;
  const moneyRefs = (day?.summary?.money || []).flatMap((it) => posMoneyParts(it).map((p) => p.posRef)).join("|");
  useEffect(() => {
    if (!clientId || !moneyRefs) return undefined;
    let alive = true;
    findPostedPosRefs(clientId, moneyRefs.split("|"))
      .then((set) => { if (alive) setPostedFor({ key: `${key}|${moneyRefs}`, set }); })
      .catch(() => { if (alive) setPostedFor({ key: `${key}|${moneyRefs}`, set: null }); });
    return () => { alive = false; };
  }, [clientId, key, moneyRefs]);
  const trRefs = (day?.summary?.transfers || []).map((t) => t.id).join("|");
  useEffect(() => {
    if (!clientId || !trRefs) return undefined;
    let alive = true;
    findPostedTransferRefs(clientId, trRefs.split("|"))
      .then((set) => { if (alive) setTrPostedFor({ key: `${key}|${trRefs}`, set }); })
      .catch(() => { if (alive) setTrPostedFor({ key: `${key}|${trRefs}`, set: null }); });
    return () => { alive = false; };
  }, [clientId, key, trRefs]);
  if (!day?.summary) return null;
  const links = linksFor.key === key ? linksFor.map : new Map();
  const s = adjustRiderBank(day.summary);
  const dec = Number(s.currencyDecimals ?? decimals ?? 3);
  const m = (c) => formatMoney(posMoney(c, dec), dec);
  const received = day.receivedAt ? new Date(day.receivedAt).toLocaleString([], { hour12: false }) : "";
  const dial = shopDialCode(currency);
  const partyById = new Map(parties.map((p) => [p.id, p]));
  const accountById = new Map(bankAccounts.map((a) => [a.id, a]));

  // ---- What each POS line is linked to (link first, then a safe automatic match) ----
  const money = s.money || [];
  const payouts = Array.isArray(s.payouts) ? s.payouts : [];
  const moneyBankIds = new Set(money.filter((it) => Number(it.bankCents) > 0).map((it) => it.bankAccountId));
  // Banks the shop paid payouts from need a link too.
  for (const p of payouts) for (const x of p.parts || []) if (x.account === "BANK" && x.bankAccountId) moneyBankIds.add(x.bankAccountId);
  const counts = Array.isArray(s.counts) ? s.counts : [];
  const transfers = Array.isArray(s.transfers) ? s.transfers : [];
  for (const t of transfers) for (const side of [t.from, t.to]) if (side?.account === "BANK" && side.bankAccountId) moneyBankIds.add(side.bankAccountId);
  const bankRows = (s.banks || [])
    .map((b) => ({ ...b, salesCents: Number(b.billsCents || 0) + Number(b.riderCents || 0) }))
    .filter((b) => b.salesCents > 0 || moneyBankIds.has(b.accountId))
    .map((b) => {
      const l = links.get(`bank:${b.accountId}`);
      if (l && accountById.has(l.partyId)) return { key: `bank:${b.accountId}`, kind: "bank", label: b.label, cents: b.salesCents, posAccountId: b.accountId, id: l.partyId, how: "linked" };
      // POS label is "Name · Bank": exactly the same name as an Analytics account.
      const parts = norm(b.label).split(/\s*·\s*/).filter(Boolean);
      const hits = bankAccounts.filter((a) => [norm(a.accountName), norm(a.bankName)].some((n) => n && (n === norm(b.label) || parts.includes(n))));
      return { key: `bank:${b.accountId}`, kind: "bank", label: b.label, cents: b.salesCents, posAccountId: b.accountId,
        id: hits.length === 1 ? hits[0].id : "", how: hits.length === 1 ? "name" : "" };
    });
  const custMap = new Map();
  const addCust = (c, field, cents) => {
    if (!c.posCustomerId) return;
    const cur = custMap.get(c.posCustomerId) || { ...c, cents: 0, creditCents: 0, advanceUsedCents: 0, moneyCents: 0 };
    cur[field] += Number(cents || 0);
    if (field !== "moneyCents") cur.cents += Number(cents || 0);
    custMap.set(c.posCustomerId, cur);
  };
  for (const c of s.creditCustomers || []) if (Number(c.cents) > 0) addCust(c, "creditCents", c.cents);
  for (const c of s.advanceUsed || []) if (Number(c.cents) > 0) addCust(c, "advanceUsedCents", c.cents);
  for (const it of money) addCust(it, "moneyCents", Number(it.cashCents || 0) + Number(it.bankCents || 0));
  const custRows = [...custMap.values()].map((c) => {
    const label = [c.customerCode, c.name, c.phone].filter(Boolean).join(" · ");
    const l = links.get(c.posCustomerId);
    if (l && partyById.has(l.partyId)) return { key: c.posCustomerId, kind: "party", label, cents: c.cents, pos: c, id: l.partyId, how: "linked" };
    // Same phone exactly (without the country code); never by name.
    const ph = normPhone(c.phone, dial);
    const hits = ph ? parties.filter((p) => normPhone(p.contact || p.phone, dial) === ph) : [];
    return { key: c.posCustomerId, kind: "party", label, cents: c.cents, pos: c,
      id: hits.length === 1 ? hits[0].id : "", how: hits.length === 1 ? "phone" : "" };
  });
  // Cash is one line for the day's total cash sales (no customer to link).
  const rows = [...bankRows, ...custRows];
  const toLink = rows.filter((r) => !r.id).length;

  async function saveLink(row, targetId, targetName) {
    await setDoc(doc(db, "pos_party_links", `${clientId}_${row.key}`), {
      clientId, posCustomerId: row.key, partyId: targetId, partyName: targetName || "",
      posLabel: row.label || "", updatedAt: nowMs(),
    }, { merge: true });
    setLinksFor((cur) => {
      const map = new Map(cur.map);
      map.set(row.key, { clientId, posCustomerId: row.key, partyId: targetId, partyName: targetName || "" });
      return { key: cur.key, map };
    });
  }

  async function choose(row, value) {
    if (!value) return;
    setSaving(row.key);
    setNote("");
    try {
      if (value === NEW_PARTY) {
        const party = await onAddCustomer({ name: row.pos?.name || row.label, contact: row.pos?.phone || "" });
        await saveLink(row, party.id, party.name);
      } else if (row.kind === "bank") {
        await saveLink(row, value, accountById.get(value)?.accountName || "");
      } else {
        await saveLink(row, value, partyById.get(value)?.name || "");
      }
    } catch (err) {
      setNote(err?.message || "Could not save the link.");
    } finally {
      setSaving("");
    }
  }

  // Office finished and checked this day: post the shop's transfers (once each), then send
  // the day to the shop's POS (payout details, office entries, transfers posted).
  async function sendToShop() {
    setSentFor({ key, at: 0, busy: true });
    setNote("");
    try {
      let postedNow = 0;
      let waitingNote = "";
      if (transfers.length) {
        const already = await findPostedTransferRefs(clientId, transfers.map((t) => t.id));
        const bankFor = (posId) => accountById.get(bankLink.get(posId)) || null;
        for (const t of transfers) {
          if (already.has(t.id) || transferBlocker(t, bankFor, openShift, posDay)) continue;
          await postTransfer({ clientId, t, bankFor, openShift, posDate: businessDate, userId, decimals: dec, posDay });
          postedNow += 1;
        }
        const left = transfers.filter((t) => t.status !== "CANCELLED" && !already.has(t.id) && transferBlocker(t, bankFor, openShift, posDay)).length;
        if (left) waitingNote = ` ${left} transfer${left === 1 ? "" : "s"} still waiting (${openShift?.id || posDay ? "link the bank above" : "open a shift"}), then send again.`;
        const set = await findPostedTransferRefs(clientId, transfers.map((t) => t.id)).catch(() => null);
        setTrPostedFor({ key: `${key}|${trRefs}`, set });
      }
      const out = await sendDayFn({ clientId, businessDate });
      setSentFor({ key, at: Number(out?.data?.sentAt) || Date.now(), busy: false });
      // What the sales should have used (recipes) — for the usage report; stock is not changed.
      const u = out?.data?.usage;
      const usageNote = u?.error ? ` ${u.error}`
        : u?.noRecipe ? ` ${u.noRecipe} sold item${u.noRecipe === 1 ? " has" : "s have"} no recipe${u.noRecipeTop?.length ? ` (${u.noRecipeTop.join(", ")}…)` : ""} — add them in Recipes for the usage report.`
          : "";
      setNote(`Sent ${businessDate} to the shop.${postedNow ? ` ${postedNow} transfer${postedNow === 1 ? "" : "s"} posted to Internal Transfers.` : ""}${usageNote}${waitingNote} The POS picks it up at its next check (shift open, Money or Reports, or within a few hours).`);
    } catch (err) {
      setSentFor({ key, at: 0, busy: false });
      setNote(err?.message || "Could not send the day to the shop.");
    }
  }
  const sent = sentFor.key === key ? sentFor : { at: 0, busy: false };

  async function fill() {
    setBusy(true);
    setNote("");
    try {
      // Automatic matches (same bank name / same phone) are remembered as links too.
      await Promise.all(rows.filter((r) => r.id && r.how !== "linked").map((r) =>
        saveLink(r, r.id, r.kind === "bank" ? accountById.get(r.id)?.accountName : partyById.get(r.id)?.name)));
      const cash = s.cashCents
        ? [{ rowId: rowId(), partyId: "", partyName: "Cash sales", amount: String(posMoney(s.cashCents, dec)) }]
        : [];
      const bank = bankRows.map((r) => ({ rowId: rowId(), bankAccountId: r.id, bankAccountName: accountById.get(r.id)?.accountName || "",
        amount: String(posMoney(r.cents, dec)), posAccountId: r.posAccountId || "" }));
      if (!bank.length && s.bankCents) {
        bank.push({ rowId: rowId(), bankAccountId: "", bankAccountName: "", amount: String(posMoney(s.bankCents, dec)), posAccountId: "" });
      }
      // Credit = bills on credit + bills paid from the customer's advance (the advance
      // itself is posted as a receipt, so the two meet on the customer's account).
      const credit = custRows.filter((r) => r.cents > 0).map((r) => ({ rowId: rowId(), partyId: r.id,
        partyName: r.id ? partyById.get(r.id)?.name || "" : r.pos?.name || "",
        amount: String(posMoney(r.cents, dec)), posCustomerId: r.key,
        posName: `${r.label}${r.pos?.advanceUsedCents ? ` (incl. ${m(r.pos.advanceUsedCents)} paid from advance)` : ""}` }));
      const drawer = counts.map((c) => c.close?.lines?.find((l) => l.key === "DRAWER")).filter(Boolean);
      const closingCash = drawer.length ? String(posMoney(drawer.reduce((n, l) => n + Number(l.cents || 0), 0), dec)) : null;
      onFill({ cash, bank, credit, closingCash });
      setNote(toLink
        ? `Filled. ${toLink} line${toLink === 1 ? " is" : "s are"} not linked yet: link ${toLink === 1 ? "it" : "them"} above or pick in the line below.`
        : "Filled from POS. Check the lines, enter cash counted, then save.");
    } catch (err) {
      setNote(err?.message || "Could not fill from POS.");
    } finally {
      setBusy(false);
    }
  }

  function rowSub(r) {
    if (r.kind === "bank") {
      const b = (s.banks || []).find((x) => x.accountId === r.posAccountId) || {};
      const extra = Number(b.receiptsCents || 0) + Number(b.advanceCents || 0);
      return [r.cents ? `sales ${m(r.cents)}` : "", extra ? `receipts / advance ${m(extra)}` : ""].filter(Boolean).join(" · ") || m(0);
    }
    const c = r.pos || {};
    return [c.creditCents ? `credit ${m(c.creditCents)}` : "", c.advanceUsedCents ? `paid from advance ${m(c.advanceUsedCents)}` : "",
      c.moneyCents ? `receipts / advance ${m(c.moneyCents)}` : ""].filter(Boolean).join(" · ") || m(0);
  }

  // ---- Receipts and advance → Analytics Payments & Receipts ----
  const posted = postedFor.key === `${key}|${moneyRefs}` ? postedFor.set : null;
  const custLink = new Map(custRows.map((r) => [r.key, r.id]));
  const bankLink = new Map(bankRows.map((r) => [r.posAccountId, r.id]));
  const moneyRows = money.map((it) => {
    const kind = posMoneyKind(it.type);
    const parts = posMoneyParts(it);
    const done = posted ? parts.filter((p) => posted.has(p.posRef)) : [];
    const partyId = custLink.get(it.posCustomerId) || "";
    const needBank = Number(it.bankCents) > 0 && !bankLink.get(it.bankAccountId);
    const needCashShift = Number(it.cashCents) > 0 && !openShift?.id && !posDay;
    let state = "ready";
    if (!posted) state = "checking";
    else if (it.status === "CANCELLED") state = done.length ? "cancelled-posted" : "cancelled";
    else if (done.length === parts.length) state = "posted";
    else if (!partyId) state = "link-customer";
    else if (needBank) state = "link-bank";
    else if (needCashShift) state = "no-shift";
    return { it, kind, parts, done, partyId, state };
  });
  const toPost = moneyRows.filter((r) => r.state === "ready");

  async function postMoney() {
    if (!toPost.length) return;
    setPosting(true);
    setNote("");
    let ok = 0;
    try {
      const fresh = await findPostedPosRefs(clientId, toPost.flatMap((r) => r.parts.map((p) => p.posRef)));
      for (const r of toPost) {
        const party = partyById.get(r.partyId);
        for (const part of r.parts) {
          if (fresh.has(part.posRef)) continue;
          await postPosMoneyPart({ clientId, item: r.it, part, party, bankAccount: accountById.get(bankLink.get(r.it.bankAccountId)),
            openShift, posDate: businessDate, userId, decimals: dec, posDay });
          fresh.add(part.posRef);
          ok += 1;
        }
      }
      setNote(`Posted ${ok} entr${ok === 1 ? "y" : "ies"} to Payments & Receipts.`);
    } catch (err) {
      setNote(`${ok ? `Posted ${ok}, then stopped: ` : ""}${err?.message || "Could not post."}`);
    } finally {
      const set = await findPostedPosRefs(clientId, moneyRefs.split("|")).catch(() => null);
      setPostedFor({ key: `${key}|${moneyRefs}`, set });
      setPosting(false);
    }
  }
  const stateText = {
    checking: ["Checking…", "text-slate-400"],
    ready: ["Ready to post", "text-sky-300"],
    posted: ["✓ Posted", "text-emerald-300"],
    "link-customer": ["Link the customer above", "text-amber-300"],
    "link-bank": ["Link the bank above", "text-amber-300"],
    "no-shift": ["Open a shift to post cash", "text-amber-300"],
    cancelled: ["Cancelled in POS — not posted", "text-slate-400"],
    "cancelled-posted": ["Cancelled in POS after posting — reverse it in Payments & Receipts", "text-rose-300"],
  };

  const sortedParties = [...parties].sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
  const credits = s.creditCustomers || [];
  const howText = { linked: "Linked", name: "Same name", phone: "Same phone" };
  return (
    <section className="mt-5 rounded-2xl border border-emerald-800/60 bg-emerald-950/30 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-emerald-200">📥 POS day summary · {businessDate}</div>
          <p className="mt-0.5 text-xs text-slate-400">Sent by the restaurant POS{received ? ` at ${received}` : ""}{day.sendCount > 1 ? ` (sent ${day.sendCount} times — latest shown)` : ""}.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canViewBills ? (
            <Link to={`/reports/pos-day?date=${businessDate}`} className="rounded-xl border border-slate-700 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800">
              View bills
            </Link>
          ) : null}
          {canPost ? (
            <button type="button" disabled={sent.busy} onClick={() => void sendToShop()}
              title="When the day's entries are done and checked: send payout details and office entries to the shop's POS"
              className="rounded-xl border border-sky-700 bg-sky-950/50 px-3 py-2 text-sm font-semibold text-sky-100 hover:bg-sky-900 disabled:opacity-60">
              {sent.busy ? "Sending…" : sent.at ? "✓ Sent to shop · send again" : "✅ Day checked — send to shop"}
            </button>
          ) : null}
          {onFill ? (
            <button type="button" disabled={busy} onClick={() => void fill()}
              className="rounded-xl bg-emerald-600 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-60">
              {busy ? "Filling…" : "📥 Fill from POS"}
            </button>
          ) : null}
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
          ...(payouts.length ? [["Payouts", m(payouts.filter((p) => p.status !== "CANCELLED").reduce((n, p) => n + Number(p.totalCents || 0), 0))]] : []),
        ].map(([k, v]) => (
          <div key={k} className="rounded-xl border border-slate-800 bg-slate-950/50 px-3 py-2">
            <div className="text-xs text-slate-400">{k}</div>
            <div className="font-semibold text-white">{v}</div>
          </div>
        ))}
      </div>

      {rows.length ? (
        <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/40">
          <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-3 py-2">
            <span className="text-sm font-semibold text-slate-200">POS links</span>
            <span className={`rounded-lg px-2 py-0.5 text-xs ${toLink ? "bg-amber-900/50 text-amber-200" : "bg-emerald-900/50 text-emerald-200"}`}>
              {toLink ? `${toLink} to link` : "All linked"}
            </span>
          </div>
          {rows.length > 6 ? (
            <div className="flex flex-wrap items-center gap-3 border-b border-slate-800 px-3 py-2 text-sm">
              <input value={linkQ} onChange={(e) => setLinkQ(e.target.value)} placeholder="Search this list"
                aria-label="Search POS links" className="min-w-[12rem] flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100" />
              <label className="flex items-center gap-2 text-slate-300">
                <input type="checkbox" checked={onlyUnlinked} onChange={(e) => setOnlyUnlinked(e.target.checked)} /> Only not linked
              </label>
            </div>
          ) : null}
          <ul className="divide-y divide-slate-800">
            {rows.filter((r) => (!onlyUnlinked || !r.id)
              && (!linkQ.trim() || `${r.label} ${rowSub(r)}`.toLowerCase().includes(linkQ.trim().toLowerCase()))).map((r) => (
              <li key={r.key} className="grid grid-cols-1 items-center gap-2 px-3 py-2 text-sm sm:grid-cols-[minmax(0,1.2fr)_auto_minmax(0,1.3fr)_7rem]">
                <div className="min-w-0">
                  <div className="truncate text-slate-100">{r.kind === "bank" ? "🏦 " : ""}{r.label}</div>
                  <div className="text-xs text-slate-400">{rowSub(r)}</div>
                </div>
                <span className="hidden text-slate-500 sm:inline" aria-hidden="true">→</span>
                {r.kind === "party" ? (
                  <PartyPicker
                    parties={sortedParties}
                    value={r.id}
                    disabled={saving === r.key}
                    hint={r.pos?.name || r.label}
                    onChange={(id) => void choose(r, id)}
                    extraOption={r.pos && canCreateParty && onAddCustomer ? { value: NEW_PARTY, label: `+ Create new party “${r.pos.name || r.label}”` } : null}
                    ariaLabel={`Analytics party for ${r.label}`}
                  />
                ) : (
                  <select
                    value={r.id}
                    disabled={saving === r.key}
                    onChange={(e) => void choose(r, e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100"
                    aria-label={`Analytics ${r.kind === "bank" ? "bank account" : "party"} for ${r.label}`}
                  >
                    <option value="">{r.kind === "bank" ? "Choose bank account…" : "Choose party…"}</option>
                    {r.kind === "bank"
                      ? bankAccounts.map((a) => <option key={a.id} value={a.id}>{[a.accountName, a.bankName].filter(Boolean).join(" · ")}</option>)
                      : sortedParties.map((p) => <option key={p.id} value={p.id}>{[p.partyCode, p.name, p.contact || p.phone].filter(Boolean).join(" · ")}</option>)}
                  </select>
                )}
                <span className={`text-xs ${r.id ? (r.how === "linked" ? "text-emerald-300" : "text-sky-300") : "text-amber-300"}`}>
                  {saving === r.key ? "Saving…" : r.id ? `✓ ${howText[r.how] || "Linked"}` : "Not linked"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {moneyRows.length ? (
        <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/40">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3 py-2">
            <span className="text-sm font-semibold text-slate-200">Receipts and advance</span>
            {canPost ? (
              <button type="button" disabled={posting || !toPost.length} onClick={() => void postMoney()}
                className="rounded-lg bg-sky-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-sky-600 disabled:opacity-50">
                {posting ? "Posting…" : toPost.length ? `📥 Post ${toPost.length} to Payments & Receipts` : "Nothing to post"}
              </button>
            ) : (
              <span className="text-xs text-slate-400">A shop admin posts these.</span>
            )}
          </div>
          <ul className="divide-y divide-slate-800">
            {moneyRows.map((r) => (
              <li key={r.it.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <div className="min-w-0">
                  <div className="text-slate-100">
                    {r.kind?.label || r.it.type}{r.it.ref ? ` ${r.it.ref}` : ""} · {[r.it.customerCode, r.it.name].filter(Boolean).join(" · ")}
                  </div>
                  <div className="text-xs text-slate-400">
                    {[r.it.cashCents ? `cash ${m(r.it.cashCents)}` : "", r.it.bankCents ? `bank ${m(r.it.bankCents)}` : ""].filter(Boolean).join(" · ")}
                  </div>
                </div>
                <span className={`text-xs ${stateText[r.state][1]}`}>{stateText[r.state][0]}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <PosCounts clientId={clientId} businessDate={businessDate} counts={counts} bankAccounts={bankAccounts}
        bankLink={bankLink} openShift={openShift} posDay={posDay} userId={userId} canPost={canPost} decimals={dec} m={m} />

      <PosTransfers clientId={clientId} transfers={transfers} m={m}
        posted={trPostedFor.key === `${key}|${trRefs}` ? trPostedFor.set : null}
        blockerOf={(t) => transferBlocker(t, (posId) => accountById.get(bankLink.get(posId)) || null, openShift, posDay)} />

      <PosPayouts clientId={clientId} businessDate={businessDate} payouts={payouts} bankAccounts={bankAccounts}
        bankLink={bankLink} openShift={openShift} posDay={posDay} userId={userId} canPost={canPost} canCreateParty={canCreateParty} decimals={dec} m={m} />

      {!Array.isArray(s.advanceUsed) && Number(s.advanceUsedCents) > 0 ? (
        <p className="mt-2 text-xs text-amber-300/90">
          This day was sent by an older POS: bills paid from advance are not included. Send the day again from the POS to include them.
        </p>
      ) : null}
      {Number(s.outstandingCents) > 0 ? (
        <p className="mt-2 text-xs text-amber-300/90">Unpaid bills are not cash, bank or credit, so they are not part of this Z-report.</p>
      ) : null}
      {note ? <p className="mt-2 text-sm text-emerald-200">{note}</p> : null}
    </section>
  );
}
