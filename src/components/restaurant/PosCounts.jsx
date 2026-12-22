import { useEffect, useMemo, useState } from "react";
import { addDoc, arrayUnion, collection, deleteDoc, doc, getDocs, query, setDoc, where } from "firebase/firestore";
import { db } from "../../firebase";
import { useAuth } from "../../context/AuthContext";
import { isOperationalBankAccount } from "../../utils/bankAccountTypes.js";
import { findPostedPayoutRefs, payoutPartRef, postPayout } from "./posPayoutPost.js";

/**
 * Money counts the shop entered at the POS (per shift):
 *  - Closing count: counted vs expected per account (expected = opening + the shift's movements, worked out by the POS).
 *  - Opening amounts: shop opening vs last close; a difference is approved and adjusted once here
 *    (missing money → expense OTHER from that account; extra → receipt OTHER), with the shop's note.
 *  - Mark resolved with a note (alerts to the shop admin / owners come next).
 */
const keyAccount = (key) => (key === "DRAWER" ? { account: "CASH" } : key === "PETTY" ? { account: "PETTY" }
  : key.startsWith("BANK:") ? { account: "BANK", bankAccountId: key.slice(5) } : null);

export default function PosCounts({ clientId, businessDate, counts, bankAccounts, bankLink, openShift, posDay = false, userId, canPost, decimals, m }) {
  const { displayName } = useAuth();
  const [reviews, setReviews] = useState({ key: "", map: new Map() });
  const [parties, setParties] = useState({ clientId: "", list: [] });
  const [postedFor, setPostedFor] = useState({ key: "", map: null });
  const [adjParty, setAdjParty] = useState("");
  const [busy, setBusy] = useState("");
  const [notes, setNotes] = useState({});
  const [msg, setMsg] = useState({ id: "", text: "", bad: false });
  const [ask, setAsk] = useState({});
  const [owners, setOwners] = useState({ clientId: "", list: [] });
  const [pick, setPick] = useState({});
  const [newOwner, setNewOwner] = useState({ name: "", role: "" });
  const key = `${clientId}_${businessDate}`;
  const openRefs = useMemo(() => counts.flatMap((c) => (c.open?.lines || [])
    .filter((l) => keyAccount(l.key) && l.lastCloseCents != null && l.cents !== l.lastCloseCents)
    .map((l) => payoutPartRef({ id: `CNT:${c.shiftId}:OPEN` }, keyAccount(l.key)))), [counts]);
  const refKey = `${key}|${openRefs.join("|")}`;

  useEffect(() => {
    if (!clientId) return undefined;
    let alive = true;
    getDocs(query(collection(db, "pos_count_reviews"), where("clientId", "==", clientId), where("businessDate", "==", businessDate)))
      .then((snap) => { if (alive) setReviews({ key, map: new Map(snap.docs.map((d) => [d.data().shiftId, d.data()])) }); })
      .catch(() => { if (alive) setReviews({ key, map: new Map() }); });
    getDocs(query(collection(db, "shop_owners"), where("clientId", "==", clientId)))
      .then((snap) => { if (alive) setOwners({ clientId, list: snap.docs.map((d) => ({ id: d.id, ...d.data() })) }); })
      .catch(() => { if (alive) setOwners({ clientId, list: [] }); });
    getDocs(query(collection(db, "parties"), where("clientId", "==", clientId)))
      .then((snap) => { if (alive) setParties({ clientId, list: snap.docs.map((d) => ({ id: d.id, ...d.data() })) }); })
      .catch(() => {});
    return () => { alive = false; };
  }, [clientId, businessDate, key]);
  useEffect(() => {
    if (!clientId || !openRefs.length) return undefined;
    let alive = true;
    findPostedPayoutRefs(clientId, openRefs)
      .then((map) => { if (alive) setPostedFor({ key: refKey, map }); })
      .catch(() => { if (alive) setPostedFor({ key: refKey, map: null }); });
    return () => { alive = false; };
  }, [clientId, refKey, openRefs]);

  if (!counts.length) return null;
  const review = reviews.key === key ? reviews.map : new Map();
  const posted = postedFor.key === refKey ? postedFor.map : null;
  const partyList = (parties.clientId === clientId ? parties.list : []).filter((p) => p.isActive !== false)
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
  const partyById = new Map(partyList.map((p) => [p.id, p]));
  const suggested = partyList.find((p) => /adjust/i.test(String(p.name || "")));
  const partyId = adjParty || suggested?.id || "";
  const accountById = new Map(bankAccounts.map((a) => [a.id, a]));
  const bankFor = (posId) => {
    const a = accountById.get(bankLink.get(posId));
    return a && a.isActive !== false && isOperationalBankAccount(a) ? a : null;
  };
  const ownerList = (owners.clientId === clientId ? owners.list : []).filter((o) => o.active !== false)
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
  const when = (ms) => (ms ? new Date(ms).toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");
  const time = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }) : "");
  const diffCell = (d) => (d === 0 ? <span className="text-emerald-300">✓</span>
    : <span className="font-bold text-rose-300">{d > 0 ? "+" : "−"}{m(Math.abs(d))}</span>);

  async function adjust(c, l) {
    const id = `${c.shiftId}:${l.key}`;
    const acct = keyAccount(l.key);
    setBusy(id);
    setMsg({ id: "", text: "", bad: false });
    try {
      const d = l.cents - l.lastCloseCents;
      const payout = { id: `CNT:${c.shiftId}:OPEN`, no: "", status: "ACTIVE", parts: [{ ...acct, bankName: l.label, cents: Math.abs(d) }] };
      const fresh = await findPostedPayoutRefs(clientId, [payoutPartRef(payout, acct)]);
      await postPayout({
        clientId, payout, party: partyById.get(partyId), bankFor, openShift, posDay, posDate: c.open.businessDate || businessDate, userId, decimals,
        already: new Set(fresh.keys()),
        entry: d < 0
          ? { postAs: "expense", entryType: "expense", category: "OTHER", noteText: `POS opening adjustment · ${l.label} short ${m(-d)} · ${l.note || "no note"} · ${c.open.businessDate || businessDate}` }
          : { postAs: "receipt", noteText: `POS opening adjustment · ${l.label} extra ${m(d)} · ${l.note || "no note"} · ${c.open.businessDate || businessDate}` },
      });
      setMsg({ id, text: `Approved and adjusted ${l.label}.`, bad: false });
    } catch (err) {
      setMsg({ id, text: err?.message || "Could not adjust.", bad: true });
    } finally {
      const map = await findPostedPayoutRefs(clientId, openRefs).catch(() => null);
      setPostedFor({ key: refKey, map });
      setBusy("");
    }
  }

  /** The differences of a shift as plain lines (for the shop admin and owners). */
  function diffLines(c) {
    const out = [];
    for (const l of c.close?.lines || []) {
      const e = c.expected?.[l.key];
      if (e != null && l.cents !== e) out.push(`Closing · ${l.label}: ${l.cents > e ? "+" : "−"}${m(Math.abs(l.cents - e))} (counted ${m(l.cents)}, expected ${m(e)})`);
    }
    for (const l of c.open?.lines || []) {
      if (l.lastCloseCents != null && l.cents !== l.lastCloseCents) {
        out.push(`Opening · ${l.label}: ${l.cents > l.lastCloseCents ? "+" : "−"}${m(Math.abs(l.cents - l.lastCloseCents))} vs last close${l.note ? ` (shop: “${l.note}”)` : ""}`);
      }
    }
    return out;
  }
  const saveReview = async (c, data) => {
    const full = { clientId, shiftId: c.shiftId, businessDate, updatedAt: Date.now(), ...data };
    await setDoc(doc(db, "pos_count_reviews", `${clientId}_${c.shiftId}`), full, { merge: true });
    return full;
  };

  // Office → shop admin: the differences + a question; the POS shows it under Money.
  async function sendToShop(c) {
    const text = String(ask[c.shiftId] || "").trim();
    if (!text) return;
    setBusy(`a:${c.shiftId}`);
    try {
      const at = Date.now();
      const message = { from: "OFFICE", text: text.slice(0, 500), at, byName: String(displayName || "Office").slice(0, 80) };
      await saveReview(c, { alertOpen: true, status: "ASKED", alert: { lines: diffLines(c), at, byName: message.byName }, thread: arrayUnion(message) });
      setReviews((cur) => {
        const prev = cur.map.get(c.shiftId) || {};
        return { key: cur.key, map: new Map(cur.map).set(c.shiftId, { ...prev, alertOpen: true, status: "ASKED", thread: [...(prev.thread || []), message] }) };
      });
      setAsk((a) => ({ ...a, [c.shiftId]: "" }));
      setMsg({ id: `a:${c.shiftId}`, text: "Sent to the shop admin. The POS shows it at its next check (shift open, Money or Reports).", bad: false });
    } catch (err) {
      setMsg({ id: `a:${c.shiftId}`, text: err?.message || "Could not send.", bad: true });
    } finally {
      setBusy("");
    }
  }

  // Office → owners (one or several): waits for the owner app.
  async function sendToOwners(c) {
    const ids = Object.keys(pick).filter((k) => pick[k]);
    const chosen = ownerList.filter((o) => ids.includes(o.id));
    if (!chosen.length) return;
    setBusy(`o:${c.shiftId}`);
    try {
      const at = Date.now();
      await addDoc(collection(db, "owner_messages"), {
        clientId, ownerIds: chosen.map((o) => o.id), ownerNames: chosen.map((o) => o.name), kind: "COUNT_MISMATCH",
        shiftId: c.shiftId, businessDate, lines: diffLines(c), text: String(ask[c.shiftId] || "").trim().slice(0, 500),
        status: "WAITING", createdBy: userId, createdByName: String(displayName || ""), createdAt: at,
      });
      await saveReview(c, { ownersSent: arrayUnion({ names: chosen.map((o) => o.name).join(", "), at }) });
      setReviews((cur) => {
        const prev = cur.map.get(c.shiftId) || {};
        return { key: cur.key, map: new Map(cur.map).set(c.shiftId, { ...prev, ownersSent: [...(prev.ownersSent || []), { names: chosen.map((o) => o.name).join(", "), at }] }) };
      });
      setPick({});
      setMsg({ id: `o:${c.shiftId}`, text: `Sent to ${chosen.map((o) => o.name).join(", ")} (waits for the owner app).`, bad: false });
    } catch (err) {
      setMsg({ id: `o:${c.shiftId}`, text: err?.message || "Could not send.", bad: true });
    } finally {
      setBusy("");
    }
  }

  async function addOwner() {
    const name = newOwner.name.trim();
    if (!name) return;
    try {
      const data = { clientId, name: name.slice(0, 80), role: newOwner.role.trim().slice(0, 40), active: true, createdBy: userId, createdAt: Date.now() };
      const ref = await addDoc(collection(db, "shop_owners"), data);
      setOwners((cur) => ({ clientId, list: [...cur.list, { id: ref.id, ...data }] }));
      setNewOwner({ name: "", role: "" });
    } catch (err) {
      setMsg({ id: "owners", text: err?.message || "Could not add the owner.", bad: true });
    }
  }
  async function removeOwner(o) {
    try {
      await deleteDoc(doc(db, "shop_owners", o.id));
      setOwners((cur) => ({ clientId, list: cur.list.filter((x) => x.id !== o.id) }));
    } catch (err) {
      setMsg({ id: "owners", text: err?.message || "Could not remove the owner.", bad: true });
    }
  }

  async function resolve(c, reopen = false) {
    setBusy(`r:${c.shiftId}`);
    try {
      const data = {
        clientId, shiftId: c.shiftId, businessDate,
        status: reopen ? "OPEN" : "RESOLVED",
        // Resolved: the alert closes at the shop too.
        ...(reopen ? {} : { alertOpen: false }),
        note: String(notes[c.shiftId] ?? review.get(c.shiftId)?.note ?? "").trim().slice(0, 500),
        resolvedBy: reopen ? "" : userId, resolvedByName: reopen ? "" : String(displayName || ""), resolvedAt: reopen ? 0 : Date.now(),
        updatedAt: Date.now(),
      };
      await setDoc(doc(db, "pos_count_reviews", `${clientId}_${c.shiftId}`), data, { merge: true });
      setReviews((cur) => ({ key: cur.key, map: new Map(cur.map).set(c.shiftId, { ...(cur.map.get(c.shiftId) || {}), ...data }) }));
    } catch (err) {
      setMsg({ id: `r:${c.shiftId}`, text: err?.message || "Could not save.", bad: true });
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="mt-4 space-y-3">
      {counts.map((c) => {
        const closeRows = (c.close?.lines || []).map((l) => ({ ...l, expected: c.expected?.[l.key], diff: c.expected && c.expected[l.key] != null ? l.cents - c.expected[l.key] : null }));
        const openRows = (c.open?.lines || []).filter((l) => l.lastCloseCents != null).map((l) => ({ ...l, diff: l.cents - l.lastCloseCents }));
        const closeDiffs = closeRows.filter((r) => r.diff);
        const openDiffs = openRows.filter((r) => r.diff);
        const rv = review.get(c.shiftId);
        const resolved = rv?.status === "RESOLVED";
        const issues = closeDiffs.length + openDiffs.length;
        return (
          <div key={c.shiftId} className="rounded-xl border border-slate-800 bg-slate-950/40">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3 py-2">
              <span className="text-sm font-semibold text-slate-200">
                Money count · shift {time(c.openedAt)}{c.closedAt ? `–${time(c.closedAt)}` : " (open)"}
              </span>
              <span className={`rounded-lg px-2 py-0.5 text-xs font-semibold ${resolved ? "bg-emerald-900/50 text-emerald-200" : issues ? "bg-rose-950/70 text-rose-200" : "bg-emerald-900/50 text-emerald-200"}`}>
                {resolved ? `✓ Resolved${rv.resolvedByName ? ` · ${rv.resolvedByName}` : ""}`
                  : issues ? `${issues} difference${issues === 1 ? "" : "s"}${rv?.status === "ANSWERED" ? " · shop answered" : rv?.alertOpen ? " · asked shop" : ""}` : "All match"}
              </span>
            </div>

            {c.close ? (
              <div className="px-3 py-2">
                <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">
                  Closing count{c.close.countedBy ? ` · ${c.close.countedBy}` : ""}{c.close.at ? ` · ${time(c.close.at)}` : ""}
                </div>
                <table className="w-full text-sm">
                  <thead><tr className="text-xs text-slate-400"><th className="py-1 text-left font-medium">Account</th><th className="text-right font-medium">Counted</th><th className="text-right font-medium">Expected</th><th className="text-right font-medium">Difference</th></tr></thead>
                  <tbody>
                    {closeRows.map((r) => (
                      <tr key={r.key} className="border-t border-slate-800">
                        <th scope="row" className="py-1.5 text-left font-medium text-slate-100">{r.label}</th>
                        <td className="text-right text-slate-100">{m(r.cents)}</td>
                        <td className="text-right text-slate-400">{r.expected == null ? "—" : m(r.expected)}</td>
                        <td className="text-right">{r.diff == null ? "—" : diffCell(r.diff)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {c.close.note ? <p className="mt-1 text-xs text-slate-300">Shop note: “{c.close.note}”</p> : null}
                {!c.expected ? <p className="mt-1 text-xs text-amber-300/90">No opening amounts for this shift, so nothing is expected yet.</p> : null}
              </div>
            ) : (
              <p className="px-3 py-2 text-xs text-slate-400">No closing count yet (the shift is open, or a cashier closed it).</p>
            )}

            {openDiffs.length ? (
              <div className="border-t border-slate-800 px-3 py-2">
                <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">
                  Opening amounts{c.open.countedBy ? ` · ${c.open.countedBy}` : ""} — different from the last close
                </div>
                <table className="w-full text-sm">
                  <thead><tr className="text-xs text-slate-400"><th className="py-1 text-left font-medium">Account</th><th className="text-right font-medium">Last close</th><th className="text-right font-medium">Shop opening</th><th className="text-right font-medium">Difference</th><th className="pl-3 text-left font-medium">Shop note</th><th /></tr></thead>
                  <tbody>
                    {openDiffs.map((r) => {
                      const acct = keyAccount(r.key);
                      const ref = acct ? payoutPartRef({ id: `CNT:${c.shiftId}:OPEN` }, acct) : "";
                      const done = posted?.get(ref);
                      const id = `${c.shiftId}:${r.key}`;
                      return (
                        <tr key={r.key} className="border-t border-slate-800 align-top">
                          <th scope="row" className="py-1.5 text-left font-medium text-slate-100">{r.label}</th>
                          <td className="text-right text-slate-400">{m(r.lastCloseCents)}</td>
                          <td className="text-right text-slate-100">{m(r.cents)}</td>
                          <td className="text-right">{diffCell(r.diff)}</td>
                          <td className="pl-3 text-xs text-slate-300">{r.note ? `“${r.note}”` : "—"}</td>
                          <td className="py-1 pl-2 text-right">
                            {!acct ? <span className="text-xs text-slate-400">Use Internal Transfers</span>
                              : done ? <span className="text-xs text-emerald-300">✓ Adjusted</span>
                              : canPost ? (
                                <button type="button" disabled={busy === id || !posted || !partyId} onClick={() => void adjust(c, r)}
                                  className="whitespace-nowrap rounded-lg bg-sky-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-sky-600 disabled:opacity-50">
                                  {busy === id ? "Posting…" : "Approve & adjust"}
                                </button>
                              ) : null}
                            {msg.id === id ? <div className={`mt-1 text-xs ${msg.bad ? "text-rose-300" : "text-emerald-300"}`}>{msg.text}</div> : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {canPost ? (
                  <label className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                    Adjustment party
                    <select value={partyId} onChange={(e) => setAdjParty(e.target.value)} className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-sm text-slate-100">
                      <option value="">Choose…</option>
                      {partyList.map((p) => <option key={p.id} value={p.id}>{[p.type, p.name].filter(Boolean).join(" · ")}</option>)}
                    </select>
                    <span>Missing money is posted as an expense (OTHER), extra money as a receipt (OTHER), on that account. Tip: a party named “Cash adjustment”.</span>
                  </label>
                ) : null}
              </div>
            ) : null}

            {(rv?.thread || []).length ? (
              <div className="space-y-1.5 border-t border-slate-800 px-3 py-2">
                <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">Ask shop</div>
                {[...rv.thread].sort((a, b) => (a.at || 0) - (b.at || 0)).map((t, i) => (
                  <div key={`${t.at}-${i}`} className={`rounded-lg px-3 py-2 text-sm ${t.from === "SHOP" ? "ml-10 bg-sky-950/60" : "bg-slate-900"}`}>
                    <div className="text-xs text-slate-400">{t.from === "SHOP" ? t.byName || "Shop (POS)" : `Office${t.byName && t.byName !== "Office" ? ` · ${t.byName}` : ""}`} · {when(t.at)}</div>
                    <div className="text-slate-100">{t.text}</div>
                  </div>
                ))}
              </div>
            ) : null}

            {canPost && issues && !resolved ? (
              <div className="space-y-2 border-t border-slate-800 px-3 py-2">
                <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">Send alert</div>
                <div className="flex flex-wrap items-center gap-2">
                  <input value={ask[c.shiftId] || ""} onChange={(e) => setAsk((a) => ({ ...a, [c.shiftId]: e.target.value }))}
                    placeholder="Question to the shop admin (e.g. Benefit is BD 13 less — any payment not entered?)" maxLength={500}
                    aria-label="Question to the shop admin"
                    className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100" />
                  <button type="button" disabled={busy === `a:${c.shiftId}` || !String(ask[c.shiftId] || "").trim()} onClick={() => void sendToShop(c)}
                    className="rounded-lg border border-sky-700 bg-sky-950/50 px-3 py-1.5 text-sm font-semibold text-sky-100 hover:bg-sky-900 disabled:opacity-50">
                    {busy === `a:${c.shiftId}` ? "Sending…" : rv?.alertOpen ? "Ask shop again" : "Send to shop admin"}
                  </button>
                </div>
                {msg.id === `a:${c.shiftId}` ? <p className={`text-xs ${msg.bad ? "text-rose-300" : "text-emerald-300"}`}>{msg.text}</p> : null}
                <details className="rounded-lg border border-slate-800 px-2 py-1.5">
                  <summary className="cursor-pointer text-sm text-slate-200">
                    Send to owners{(rv?.ownersSent || []).length ? ` · sent ${rv.ownersSent.length}×, last to ${rv.ownersSent[rv.ownersSent.length - 1].names}` : ""}
                  </summary>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {ownerList.length ? ownerList.map((o) => (
                      <label key={o.id} className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-sm ${pick[o.id] ? "border-sky-500 bg-sky-900/50 text-sky-100" : "border-slate-700 text-slate-300"}`}>
                        <input type="checkbox" checked={Boolean(pick[o.id])} onChange={(e) => setPick((p) => ({ ...p, [o.id]: e.target.checked }))} className="accent-sky-500" />
                        {o.name}{o.role ? <span className="text-xs text-slate-400">· {o.role}</span> : null}
                      </label>
                    )) : <span className="text-xs text-slate-400">No owners yet — add them below.</span>}
                    <button type="button" disabled={busy === `o:${c.shiftId}` || !Object.values(pick).some(Boolean)} onClick={() => void sendToOwners(c)}
                      className="rounded-lg border border-sky-700 bg-sky-950/50 px-3 py-1.5 text-sm font-semibold text-sky-100 hover:bg-sky-900 disabled:opacity-50">
                      {busy === `o:${c.shiftId}` ? "Sending…" : "Send to owners"}
                    </button>
                  </div>
                  {msg.id === `o:${c.shiftId}` ? <p className={`mt-1 text-xs ${msg.bad ? "text-rose-300" : "text-emerald-300"}`}>{msg.text}</p> : null}
                  <div className="mt-2 border-t border-slate-800 pt-2 text-xs text-slate-400">
                    <div className="mb-1">Owners of this shop (the owner app will use this list):</div>
                    <div className="flex flex-wrap gap-1.5">
                      {ownerList.map((o) => (
                        <span key={o.id} className="flex items-center gap-1 rounded-full bg-slate-800 px-2 py-0.5 text-slate-200">
                          {o.name}{o.role ? ` · ${o.role}` : ""}
                          <button type="button" onClick={() => void removeOwner(o)} aria-label={`Remove ${o.name}`} className="px-1 text-slate-400 hover:text-rose-300">✕</button>
                        </span>
                      ))}
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      <input value={newOwner.name} onChange={(e) => setNewOwner((o) => ({ ...o, name: e.target.value }))} placeholder="Owner name" aria-label="Owner name" maxLength={80}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-sm text-slate-100" />
                      <input value={newOwner.role} onChange={(e) => setNewOwner((o) => ({ ...o, role: e.target.value }))} placeholder="Role (optional)" aria-label="Owner role" maxLength={40}
                        className="w-36 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-sm text-slate-100" />
                      <button type="button" disabled={!newOwner.name.trim()} onClick={() => void addOwner()}
                        className="rounded-lg border border-slate-700 px-2 py-1 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50">+ Add owner</button>
                    </div>
                    {msg.id === "owners" ? <p className="mt-1 text-rose-300">{msg.text}</p> : null}
                  </div>
                </details>
              </div>
            ) : null}

            {canPost && (issues || resolved) ? (
              <div className="flex flex-wrap items-center gap-2 border-t border-slate-800 px-3 py-2">
                <input value={notes[c.shiftId] ?? rv?.note ?? ""} onChange={(e) => setNotes((n) => ({ ...n, [c.shiftId]: e.target.value }))}
                  placeholder="Office note (what was found)" maxLength={500} aria-label="Office note"
                  className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100" />
                {resolved ? (
                  <button type="button" disabled={busy === `r:${c.shiftId}`} onClick={() => void resolve(c, true)}
                    className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800">Reopen</button>
                ) : (
                  <button type="button" disabled={busy === `r:${c.shiftId}`} onClick={() => void resolve(c)}
                    className="rounded-lg bg-sky-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-sky-600 disabled:opacity-50">Mark resolved</button>
                )}
                {msg.id === `r:${c.shiftId}` ? <span className="text-xs text-rose-300">{msg.text}</span> : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
