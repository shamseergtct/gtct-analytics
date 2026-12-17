import {
  collection,
  doc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  where,
  writeBatch,
} from "firebase/firestore";
import { db } from "../firebase";
import { resolveItemNo } from "./inventoryBulk.js";

/**
 * Shop-scoped numeric Item ID (itemNo) without duplicates.
 *  - inventory_counters/{clientId}.lastItemNo is raised in a transaction, so two people
 *    saving at the same moment always get different numbers.
 *  - The first time (no counter yet) it starts from the highest itemNo in the database.
 *  - repairItemNos() gives items with no number or a repeated number a new one
 *    (on a repeat the oldest item keeps its number).
 * Codes are checked against a fresh database read (not the list on screen).
 */

const counterRef = (clientId) => doc(db, "inventory_counters", clientId);

/** Every inventory item of the shop, read fresh from the database. */
export async function freshShopItems(clientId) {
  const snap = await getDocs(query(collection(db, "inventory"), where("clientId", "==", clientId)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

function highestNo(items) {
  let max = 0;
  for (const item of items) {
    const n = resolveItemNo(item);
    if (n != null && n > max) max = n;
  }
  return max;
}

/** Claim `count` new Item IDs for the shop. Returns [first, …]. knownItems: a fresh list if you have one. */
export async function claimItemNos(clientId, count = 1, knownItems = null) {
  if (!clientId || !(count > 0)) return [];
  const floor = highestNo(knownItems || (await freshShopItems(clientId)));
  const first = await runTransaction(db, async (tx) => {
    const snap = await tx.get(counterRef(clientId));
    const last = Math.max(Number(snap.exists() ? snap.data()?.lastItemNo : 0) || 0, floor);
    tx.set(counterRef(clientId), { lastItemNo: last + count, updatedAt: serverTimestamp() });
    return last + 1;
  });
  return Array.from({ length: count }, (_, i) => first + i);
}

/**
 * Give a number to items with none, and a new number to repeated ones (the oldest keeps it).
 * Returns { items (fresh, with numbers), fixed: [{ id, itemName, from, to }] }.
 */
export async function repairItemNos(clientId, userId = null) {
  const items = await freshShopItems(clientId);
  const created = (x) => Number(x.createdAtMs) || Number(x.createdAt?.seconds ? x.createdAt.seconds * 1000 : 0) || 0;
  const byNo = new Map();
  const need = [];
  for (const item of [...items].sort((a, b) => created(a) - created(b) || String(a.id).localeCompare(String(b.id)))) {
    const n = resolveItemNo(item);
    if (n == null) need.push({ item, from: null });
    else if (byNo.has(n)) need.push({ item, from: n });
    else byNo.set(n, item);
  }
  if (!need.length) return { items, fixed: [] };
  const nos = await claimItemNos(clientId, need.length, items);
  const fixed = [];
  let batch = writeBatch(db);
  let ops = 0;
  for (let i = 0; i < need.length; i += 1) {
    const { item, from } = need[i];
    batch.update(doc(db, "inventory", item.id), { itemNo: nos[i], updatedAt: serverTimestamp(), updatedBy: userId });
    item.itemNo = nos[i];
    fixed.push({ id: item.id, itemName: item.itemName || "", itemCode: item.itemCode || "", from, to: nos[i] });
    ops += 1;
    if (ops >= 400) {
      await batch.commit();
      batch = writeBatch(db);
      ops = 0;
    }
  }
  if (ops) await batch.commit();
  return { items, fixed };
}

/**
 * Items of the shop that already use this code (fresh read; same code in any letter case).
 * exceptId: the item being edited.
 */
export async function codeOwners(clientId, code, exceptId = "") {
  const clean = String(code || "").trim();
  if (!clientId || !clean) return [];
  const variants = [...new Set([clean, clean.toUpperCase(), clean.toLowerCase()])];
  const snap = await getDocs(query(collection(db, "inventory"), where("clientId", "==", clientId), where("itemCode", "in", variants)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => x.id !== exceptId);
}

/** Codes used by more than one item (from a list you already have; no reads). */
export function duplicateCodes(items = []) {
  const map = new Map();
  for (const item of items) {
    const key = String(item.itemCode || "").trim().toLowerCase();
    if (!key) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return [...map.values()].filter((list) => list.length > 1)
    .map((list) => ({ code: String(list[0].itemCode || "").trim(), items: list }));
}
