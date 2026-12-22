import { collection, doc, getDoc, getDocs, query, where } from "firebase/firestore";
import { db } from "../firebase";
import { findPostedPayoutRefs, payoutPartRef } from "../components/restaurant/posPayoutPost.js";
import { findPostedTransferRefs } from "../components/restaurant/posTransferPost.js";

/**
 * One POS day per row, for Daily Match and the Day desk: each account's closing count minus
 * expected (from the day file the POS sent) and what is still open for the office.
 */

export const MAX_DAYS = 31;
export const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const ACC = { DRAWER: "Cash", PETTY: "Petty", LOCKER: "Locker" };
export const keyLabel = (key, label) => ACC[key] || String(label || "Bank").split(" · ")[0];
export const keyOrder = (k) => (k === "DRAWER" ? 0 : k === "PETTY" ? 1 : k === "LOCKER" ? 2 : 3);

export function datesBetween(from, to) {
  const out = [];
  const d = new Date(`${to}T12:00:00`);
  const start = new Date(`${from}T12:00:00`);
  while (d >= start && out.length < MAX_DAYS) {
    out.push(ymd(d));
    d.setDate(d.getDate() - 1);
  }
  return out; // newest first
}

/** One shop: a row per day with account differences and the office's open items. */
export async function loadShop(shop, dates) {
  const clientId = shop.id;
  const [sums, reviews] = await Promise.all([
    Promise.all(dates.map((d) => getDoc(doc(db, "pos_day_summaries", `${clientId}_${d}`)).catch(() => null))),
    Promise.all(dates.map((d) => getDocs(query(collection(db, "pos_count_reviews"), where("clientId", "==", clientId),
      where("businessDate", "==", d))).catch(() => null))),
  ]);
  const days = dates.map((date, i) => ({ date, data: sums[i]?.exists() ? sums[i].data() : null, reviews: reviews[i]?.docs?.map((x) => x.data()) || [] }));
  // Posted payouts / transfers (one lookup for the whole range).
  const payRefs = [];
  const trRefs = [];
  for (const d of days) {
    const s = d.data?.summary;
    for (const p of s?.payouts || []) if (p.status !== "CANCELLED") for (const x of p.parts || []) payRefs.push(payoutPartRef(p, x));
    for (const t of s?.transfers || []) if (t.status !== "CANCELLED") trRefs.push(t.id);
  }
  const [postedPay, postedTr] = await Promise.all([
    payRefs.length ? findPostedPayoutRefs(clientId, payRefs).catch(() => null) : new Map(),
    trRefs.length ? findPostedTransferRefs(clientId, trRefs).catch(() => null) : new Set(),
  ]);
  const accounts = new Map();
  const rows = days.map(({ date, data, reviews: rv }) => {
    const s = data?.summary;
    if (!s) return { shop, date, missing: true, diffs: {}, open: ["POS didn't send"], salesCents: null };
    const diffs = {};
    const zeroCounted = [];
    let countsMissing = false;
    let unresolved = 0;
    for (const c of s.counts || []) {
      if (!c.close) countsMissing = true;
      const resolved = rv.some((r) => r.shiftId === c.shiftId && r.status === "RESOLVED");
      let issue = false;
      for (const l of c.close?.lines || []) {
        accounts.set(l.key, keyLabel(l.key, l.label));
        if (!c.expected || c.expected[l.key] == null) continue;
        const diff = Number(l.cents || 0) - Number(c.expected[l.key] || 0);
        // Counted 0 while money was expected: usually not counted at all.
        if (!Number(l.cents) && Number(c.expected[l.key]) > 0) zeroCounted.push(keyLabel(l.key, l.label));
        diffs[l.key] = (diffs[l.key] || 0) + diff;
        if (diff) issue = true;
      }
      for (const l of c.open?.lines || []) if (l.lastCloseCents != null && l.cents !== l.lastCloseCents) issue = true;
      if (issue && !resolved) unresolved += 1;
    }
    const open = [];
    if (!(s.counts || []).length) open.push("No money counts");
    else if (countsMissing) open.push("Closing count missing");
    if (unresolved) open.push("Count difference not resolved");
    const payouts = (s.payouts || []).filter((p) => p.status !== "CANCELLED");
    const payWaiting = postedPay ? payouts.filter((p) => !(p.parts || []).every((x) => postedPay.has(payoutPartRef(p, x)))).length : 0;
    if (payWaiting) open.push(`Payouts not posted: ${payWaiting}`);
    const trWaiting = postedTr ? (s.transfers || []).filter((t) => t.status !== "CANCELLED" && !postedTr.has(t.id)).length : 0;
    if (trWaiting) open.push(`Transfers not posted: ${trWaiting}`);
    // Day checked is kept on the day file (officeCheckedAt) since 19 Dec 2026.
    const checked = Boolean(data.officeCheckedAt);
    if (!checked) open.push("Not checked");
    return { shop, date, summary: s, diffs, zeroCounted, open, checked, salesCents: Number(s.grossSalesCents ?? s.totalCents ?? 0), decimals: Number(s.currencyDecimals ?? 3) };
  });
  return { rows, accounts };
}

