import { useEffect, useMemo, useRef, useState } from "react";
import { collection, doc, getDoc, getDocs, query, serverTimestamp, setDoc, where } from "firebase/firestore";
import { db } from "../../firebase";
import { formatMoney, numMoney } from "../../utils/money.js";
import { openBill } from "../../utils/billFloat.js";
import { docTypeLabel, listOpenDocs, listShopDocs, markDoc, pageUrl } from "../../utils/clientDocs.js";
import { packFieldsFromItem } from "../../utils/inventoryPack.js";
import { claimItemNos, codeOwners } from "../../utils/inventoryItemNo.js";
import { BILL_CATEGORIES, closedMonthFor, computeBill, confirmPurchaseBill, confirmTotalOnlyBill, payBillNow, shopPurchaseTax, vatInsideTotal, voidPurchaseBill, voidTotalOnlyBill } from "../../utils/purchaseBill.js";
import { isOperationalBankAccount } from "../../utils/bankAccountTypes.js";

const SUPPLIER_TYPES = new Set(["supplier", "vendor", "both"]);
const norm = (s) => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
// Display: quantities with at most 2 decimals; money in the shop's decimals.
const qtyText = (v) => {
  const n = Number(v);
  if (v === "" || v == null || !Number.isFinite(n)) return v == null ? "" : String(v);
  return String(Math.round(n * 100) / 100);
};
const rateText = (v, decimals) => {
  const n = Number(String(v ?? "").replace(/,/g, ""));
  if (v === "" || v == null || !Number.isFinite(n)) return v == null ? "" : String(v);
  return n.toFixed(decimals);
};
/** A pack item ordered as a part of a box (0.8333 box of 6): whole boxes + loose pcs, so the stock stays exact. */
function packQty(qty, subUnitQty, subQty) {
  const q = Number(qty) || 0;
  const loose = Number(subUnitQty) || 0;
  const per = Number(subQty) || 0;
  if (!(per > 0)) return { qty: qtyText(q || ""), subUnitQty: loose ? qtyText(loose) : "" };
  const base = Math.round((q * per + loose) * 1000) / 1000;
  const boxes = Math.floor(base / per + 1e-9);
  const pcs = Math.round((base - boxes * per) * 1000) / 1000;
  return { qty: String(boxes), subUnitQty: pcs ? qtyText(pcs) : "" };
}
const draftKey = (clientId, sourceId) => `gtct.billDraft.${clientId}.${sourceId}`;
const field = "w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100";
const num = "w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-right text-sm tabular-nums text-slate-100";

/**
 * Enter a supplier's bill with its items (office). Sources:
 *   payout: a POS payout (Purchase) — supplier, amount paid and photo come with it;
 *   po:     a purchase order (ordered lines become bill lines; received stock is not added twice);
 *   docId:  a document from the inbox (bill photo only);
 *   none:   a new bill typed from the paper.
 * Two levels: "With items" (stock + cost) or "Total only" (supplier, total, VAT, category; no stock).
 * Without a POS payout the office can also pay it at once (bank, or drawer cash with the open shift).
 * Confirm = credit purchase + VAT/GST + stock + item cost + PO record (purchaseBill.js); the caller
 * posts the payout as "Payment to vendor" afterwards (onConfirmed).
 */
export default function PurchaseBillModal({ clientId, client, user, displayName, activeShift, source, onClose, onConfirmed }) {
  const decimals = Number(client?.currencyDecimals ?? 3);
  const currency = client?.currency || "";
  // Shop with no purchase tax set: still show VAT (0% to start) so any bill's VAT can be typed.
  const shopTax = shopPurchaseTax(client);
  const taxNotSet = shopTax.type === "NONE";
  const tax = taxNotSet ? { ...shopTax, type: "VAT", rate: 0 } : shopTax;
  const { payout = null, po = null } = source || {};
  // Editing a saved bill: { purchase, po } — Confirm reverses it and saves the corrected one.
  const edit = source?.edit?.purchase ? source.edit : null;
  const docId = source?.docId || (payout?.posDocId ? `${clientId}_${payout.posDocId}` : "") || (edit ? String(edit.purchase.docId || "") : "");
  const sourceId = edit ? `edit-${edit.purchase.id}` : payout?.id || po?.id || docId || "new";
  const m = (v) => `${formatMoney(v, decimals)}${currency ? ` ${currency}` : ""}`;

  const [items, setItems] = useState([]);
  const [parties, setParties] = useState([]);
  const [supplierId, setSupplierId] = useState(po?.vendorId || payout?.payTo?.id || "");
  const [billNo, setBillNo] = useState(payout?.billNo || "");
  const [billDate, setBillDate] = useState(source?.date || po?.businessDate || today());
  const [printed, setPrinted] = useState("");
  const [lines, setLines] = useState([]);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [newItem, setNewItem] = useState(null);
  const [loaded, setLoaded] = useState(false);
  // Total only (no items) and paying now.
  const [mode, setMode] = useState(edit ? (edit.purchase.billMode === "TOTAL" ? "total" : "items") : po ? "items" : source?.mode === "total" ? "total" : "items");
  const [category, setCategory] = useState("COMMODITY");
  const [totalText, setTotalText] = useState("");
  const [taxText, setTaxText] = useState("");
  const [taxTouched, setTaxTouched] = useState(false);
  const [payMode, setPayMode] = useState("credit");
  const [banks, setBanks] = useState([]);
  const [bankId, setBankId] = useState("");
  const [closedMonth, setClosedMonth] = useState("");
  // Prices on this bill include VAT? Suppliers differ, so it is remembered per supplier on this computer.
  const [taxInclusive, setTaxInclusive] = useState(false);
  const vatKey = (sid) => `gtct.vatIncl.${clientId}.${sid}`;
  function setInclusive(v) {
    setTaxInclusive(v);
    // The bill switch sets every line (a line can still be changed on its own after).
    setLines((cur) => cur.map((l) => ({ ...l, taxIncl: undefined })));
    if (supplierId) { try { localStorage.setItem(vatKey(supplierId), v ? "1" : "0"); } catch { /* ignore */ } }
  }
  const [supplierQuery, setSupplierQuery] = useState("");
  // Where the window sits: centre (with dark cover) or docked to a half, so the bill photo stays visible.
  const [dock, setDock] = useState(() => {
    try { return ["left", "right", "center"].includes(localStorage.getItem("gtct.billDock")) ? localStorage.getItem("gtct.billDock") : "center"; } catch { return "center"; }
  });
  const placeWindow = (d) => { setDock(d); try { localStorage.setItem("gtct.billDock", d); } catch { /* ignore */ } };
  // A bill photo / PDF from this computer, shown beside the form (not uploaded anywhere).
  const [photo, setPhoto] = useState(null); // { name, pages: [{ url, pdf }], local, docId }
  const [photoPage, setPhotoPage] = useState(0);
  const [photoFit, setPhotoFit] = useState(true);
  const [photoTurn, setPhotoTurn] = useState(0);
  const [photoMenu, setPhotoMenu] = useState(false);
  // Menu is placed on screen (fixed) so the docked window's scroll edge never cuts it.
  const [menuPos, setMenuPos] = useState({ top: 0, left: 0 });
  const photoBtnRef = useRef(null);
  const [shopDocs, setShopDocs] = useState(null); // open bills sent by the shop (Documents inbox)
  // Photo menu filters: text search, day, and older bills already entered (last 2 months).
  const [docQuery, setDocQuery] = useState("");
  const [docDay, setDocDay] = useState(""); // "" all · "today" · "yesterday" · "7d" · "YYYY-MM-DD"
  const [docAll, setDocAll] = useState(false);
  const [allDocs, setAllDocs] = useState(null);
  const [linkedDocId, setLinkedDocId] = useState(""); // a shop bill picked here: marked Entered after Confirm
  useEffect(() => () => { if (photo?.local) photo.pages.forEach((pg) => URL.revokeObjectURL(pg.url)); }, [photo]);
  function showPhoto(next) {
    setPhoto(next);
    setPhotoPage(0);
    setPhotoFit(true);
    setPhotoTurn(0);
    setPhotoMenu(false);
    if (dock === "center") placeWindow("right");
  }
  function openLocalPhoto(file) {
    if (!file) return;
    const pdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    if (!pdf && !String(file.type || "").startsWith("image/")) { setErr("Choose a photo (JPG, PNG…) or a PDF."); return; }
    showPhoto({ name: file.name, pages: [{ url: URL.createObjectURL(file), pdf }], local: true });
  }
  async function showAllDocs(on) {
    setDocAll(on);
    if (on && allDocs == null) {
      try {
        const list = await listShopDocs(clientId);
        setAllDocs(list.filter((d) => (d.pages || []).length).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)));
      } catch { setAllDocs([]); }
    }
  }
  const dayKey = (ms) => new Date(Number(ms) || 0).toLocaleDateString("en-CA");
  const menuDocs = (() => {
    const list = docAll ? allDocs : shopDocs;
    if (!list) return list;
    const now = Date.now();
    const today = dayKey(now);
    const yesterday = dayKey(now - 864e5);
    const q = docQuery.trim().toLowerCase();
    return list.filter((d) => {
      const day = dayKey(d.createdAt);
      if (docDay === "today" && day !== today) return false;
      if (docDay === "yesterday" && day !== yesterday) return false;
      if (docDay === "7d" && Number(d.createdAt || 0) < now - 7 * 864e5) return false;
      if (/^\d{4}-\d{2}-\d{2}$/.test(docDay) && day !== docDay) return false;
      if (!q) return true;
      const when = d.createdAt ? new Date(Number(d.createdAt)).toLocaleString("en-GB", { day: "numeric", month: "short" }) : "";
      return [docTypeLabel(d.type), d.note, d.createdByName, d.status, when].some((x) => String(x || "").toLowerCase().includes(q));
    });
  })();
  async function togglePhotoMenu() {
    const open = !photoMenu;
    if (open && photoBtnRef.current) {
      const r = photoBtnRef.current.getBoundingClientRect();
      const w = Math.min(400, window.innerWidth - 16);
      setMenuPos({ top: Math.round(r.bottom + 6), left: Math.round(Math.max(8, Math.min(r.left, window.innerWidth - w - 8))) });
    }
    setPhotoMenu(open);
    if (open && shopDocs == null) {
      try {
        const list = await listOpenDocs(clientId);
        setShopDocs(list.filter((d) => (d.pages || []).length).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)));
      } catch { setShopDocs([]); }
    }
  }
  async function openShopDoc(d) {
    try {
      const pages = await Promise.all((d.pages || []).map(async (pg) => ({ url: await pageUrl(pg.path), pdf: pg.contentType === "application/pdf" })));
      showPhoto({ name: `${docTypeLabel(d.type)}${d.note ? ` · ${d.note}` : ""}`, pages, docId: d.id });
      if (!docId) setLinkedDocId(d.id);
    } catch (e) { setErr(e?.message || "Could not open the bill photo."); }
  }

  // Items, suppliers; lines from the draft, the purchase order, or one empty line.
  useEffect(() => {
    let alive = true;
    Promise.all([
      getDocs(query(collection(db, "inventory"), where("clientId", "==", clientId))),
      getDocs(query(collection(db, "parties"), where("clientId", "==", clientId))),
      getDocs(query(collection(db, "bank_accounts"), where("clientId", "==", clientId))).catch(() => null),
    ]).then(([inv, par, bk]) => {
      if (!alive) return;
      const list = inv.docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => x.isActive !== false);
      setItems(list);
      // No stock items yet: start with Total only (items can still be chosen).
      if (!po && !edit && !source?.mode && list.length === 0) setMode("total");
      const bankList = bk ? bk.docs.map((d) => ({ id: d.id, ...d.data() })).filter((a) => a.isActive !== false && isOperationalBankAccount(a)) : [];
      setBanks(bankList);
      if (bankList.length === 1) setBankId(bankList[0].id);
      const ps = par.docs.map((d) => ({ id: d.id, ...d.data() })).filter((p) => p.isActive !== false && p.status !== "INACTIVE");
      setParties(ps);
      let draft = null;
      try { draft = JSON.parse(localStorage.getItem(draftKey(clientId, sourceId)) || "null"); } catch { draft = null; }
      if (draft) {
        setLines(draft.lines || []);
        if (draft.supplierId) setSupplierId(draft.supplierId);
        if (draft.billNo) setBillNo(draft.billNo);
        if (draft.billDate) setBillDate(draft.billDate);
        if (draft.printed) setPrinted(draft.printed);
        if (draft.mode && !po) setMode(draft.mode);
        if (draft.category) setCategory(draft.category);
        if (draft.totalText) setTotalText(draft.totalText);
        if (draft.taxText) { setTaxText(draft.taxText); setTaxTouched(true); }
        if (typeof draft.taxInclusive === "boolean") setTaxInclusive(draft.taxInclusive);
      } else if (edit) {
        // Fill in the saved bill.
        const b = edit.purchase;
        setSupplierId(b.partyId || "");
        setTaxInclusive(b.billMode === "TOTAL" ? b.taxInclusive !== false : Boolean(b.taxInclusive));
        setBillNo(b.billNo || "");
        setBillDate(b.billDate || b.businessDate || today());
        if (b.billMode === "TOTAL") {
          setCategory(b.category || "COMMODITY");
          setTotalText(rateText(b.amount, decimals));
          if (Number(b.taxAmount) > 0) { setTaxText(rateText(b.taxAmount, decimals)); setTaxTouched(true); }
        } else {
          const byId = new Map(list.map((x) => [x.id, x]));
          setLines((edit.po?.bill?.lines || []).map((l, i) => ({
            ...packFieldsFromItem(byId.get(l.itemId) || l), key: `e${i}-${l.itemId}`,
            itemId: l.itemId, itemCode: l.itemCode, itemName: l.itemName, itemText: `${l.itemCode} · ${l.itemName}`,
            purchaseUnit: l.purchaseUnit || "", baseUnit: l.baseUnit || "pcs", subQty: Number(l.subQty) || 0,
            qty: qtyText(l.qty), subUnitQty: Number(l.subUnitQty) ? qtyText(l.subUnitQty) : "",
            unitRate: rateText(l.unitRate, decimals), taxRate: String(l.taxRate ?? tax.rate ?? 0),
            taxMode: l.taxMode === "amt" ? "amt" : "pct", taxAmt: l.taxMode === "amt" ? rateText(l.tax, decimals) : "",
            taxIncl: typeof l.taxIncl === "boolean" ? l.taxIncl : undefined,
          })));
        }
      } else if (po?.lines?.length) {
        const byId = new Map(list.map((x) => [x.id, x]));
        setLines(po.lines.map((l) => {
          if (!l.itemId && (l.newItem || l.newKey)) {
            // Item not in inventory yet: the office creates it (name filled in) or matches it.
            return {
              key: `${l.newKey || "new"}-${Math.random()}`, newItem: true, newName: l.itemName || "", itemText: "", itemId: "",
              qty: qtyText(l.qty ?? ""), subUnitQty: "", unitRate: l.unitRate == null || l.unitRate === "" ? "" : rateText(l.unitRate, decimals),
              taxRate: String(tax.rate || 0), baseUnit: l.unit || "pcs", newUnit: l.unit || "",
            };
          }
          const pack = { ...packFieldsFromItem(byId.get(l.itemId) || l), ...l };
          const q = packQty(l.receivedQty ?? l.qty ?? "", l.receivedSubUnitQty ?? l.subUnitQty ?? "", pack.subQty);
          return {
            ...pack, key: `${l.itemId}-${Math.random()}`, qty: q.qty, subUnitQty: q.subUnitQty,
            unitRate: l.unitRate == null || l.unitRate === "" ? "" : rateText(l.unitRate, decimals), taxRate: String(tax.rate || 0),
          };
        }));
      } else setLines([{ key: "l0", itemId: "", qty: "", subUnitQty: "", unitRate: "", taxRate: String(tax.rate || 0) }]);
      // From a POS payout: the amount paid is a good first guess for the total.
      if (!draft && payout?.totalCents) setTotalText(String((Number(payout.totalCents) / 10 ** decimals).toFixed(decimals)));
      // A new supplier from the shop (name only): use the party with the same name if there is one.
      if (!po?.vendorId && payout?.payTo?.isNew) {
        const same = ps.find((p) => norm(p.name) === norm(payout.payTo.name) && SUPPLIER_TYPES.has(norm(p.type)));
        if (same) setSupplierId(same.id);
      }
      setLoaded(true);
    }).catch((e) => { if (alive) setErr(e?.message || "Could not load items."); });
    if (docId) openBill(docId);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId, sourceId]);

  // Only suppliers (and the one already chosen, e.g. from a PO, even if it is another party type).
  const suppliers = useMemo(() => parties
    .filter((p) => SUPPLIER_TYPES.has(norm(p.type)) || p.id === supplierId)
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))), [parties, supplierId]);
  const [newSupplier, setNewSupplier] = useState(null); // { name, contact } while adding
  const itemById = useMemo(() => new Map(items.map((x) => [x.id, x])), [items]);
  const itemByLabel = useMemo(() => new Map(items.map((x) => [`${x.itemCode} · ${x.itemName}`.toLowerCase(), x])), [items]);
  const bill = computeBill(lines.map((l) => ({ ...l, qty: numMoney(l.qty), subUnitQty: numMoney(l.subUnitQty), unitRate: numMoney(l.unitRate) })), decimals, tax.type, { inclusive: taxInclusive });
  // Totals for either level.
  const totalNum = numMoney(totalText);
  // Total only: the typed total includes VAT, or is the amount before VAT (VAT added on top).
  const autoTax = tax.type === "NONE" ? 0
    : taxInclusive ? vatInsideTotal(totalNum, tax.rate, decimals)
      : Number(((totalNum * tax.rate) / 100).toFixed(decimals));
  const taxNum = tax.type === "NONE" ? 0 : taxTouched ? numMoney(taxText) : autoTax;
  const T = mode === "items"
    ? { taxable: bill.taxable, tax: bill.tax, total: bill.total }
    : taxInclusive || tax.type === "NONE"
      ? { taxable: numMoney(totalNum - taxNum), tax: taxNum, total: totalNum }
      : { taxable: totalNum, tax: taxNum, total: numMoney(totalNum + taxNum) };
  const paid = payout ? Number(payout.totalCents || 0) / 10 ** decimals : 0;
  const printedNum = printed.trim() === "" ? null : numMoney(printed);
  const printedOk = mode === "total" || printedNum == null || Math.abs(printedNum - T.total) < 0.5 / 10 ** decimals;
  const supplier = parties.find((p) => p.id === supplierId) || null;
  const payOk = payout || edit || payMode === "credit" || (payMode === "bank" ? Boolean(bankId) : activeShift?.status === "OPEN");
  const valid = mode === "total"
    ? Boolean(supplier) && T.total > 0 && T.tax >= 0 && T.tax < T.total && Boolean(category) && payOk
    : supplier && bill.rows.some((r) => r.itemId && r.baseQty > 0) && bill.total > 0 && printedOk && payOk
      && lines.every((l) => !l.itemId || numMoney(l.qty) > 0 || numMoney(l.subUnitQty) > 0)
      && lines.every((l) => !l.newItem || l.itemId);
  const unmatchedNew = mode === "items" ? lines.filter((l) => l.newItem && !l.itemId).length : 0;

  useEffect(() => {
    if (!supplierId || edit) return;
    try {
      const v = localStorage.getItem(vatKey(supplierId));
      if (v != null) setTaxInclusive(v === "1");
    } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supplierId]);

  // Bill dated in a month already closed: still allowed, but Month close needs Redo.
  useEffect(() => {
    let alive = true;
    closedMonthFor(clientId, billDate).then((label) => { if (alive) setClosedMonth(label); });
    return () => { alive = false; };
  }, [clientId, billDate]);

  /** Last purchase price per purchase unit (from the last bill, or the item's cost per stock unit). */
  function lastPrice(it, purchaseUnit, subQty) {
    if (!it) return 0;
    const unit = purchaseUnit || it.baseUnit || "";
    const per = Number(subQty) > 0 ? Number(subQty) : 1;
    const lp = it.lastPurchase && typeof it.lastPurchase === "object" ? it.lastPurchase : null;
    if (lp && String(lp.unit || "") === String(unit) && Number(lp.rate) > 0) return Number(lp.rate);
    const base = Number(lp?.baseUnitCost ?? it.cost);
    return base > 0 ? base * per : 0;
  }

  const setLine = (key, patch) => setLines((cur) => cur.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  function pickItem(key, text) {
    const it = itemByLabel.get(String(text).toLowerCase()) || items.find((x) => norm(x.itemCode) === norm(text));
    if (!it) { setLine(key, { itemText: text, itemId: "" }); return; }
    const pack = packFieldsFromItem(it);
    const purchaseUnit = pack.purchaseUnit || it.purchaseUnit || "";
    const subQty = pack.subQty || 0;
    const last = lastPrice(it, purchaseUnit || it.baseUnit, subQty);
    setLines((cur) => cur.map((l) => (l.key !== key ? l : {
      ...l, itemText: `${it.itemCode} · ${it.itemName}`, itemId: it.id, itemCode: it.itemCode, itemName: it.itemName,
      purchaseUnit, subQty, baseUnit: it.baseUnit || "pcs",
      // Last purchase price goes straight into Rate (only when it is still empty).
      unitRate: String(l.unitRate ?? "").trim() === "" && last > 0 ? Number(last).toFixed(decimals) : l.unitRate,
    })));
  }
  function saveDraft() {
    try {
      localStorage.setItem(draftKey(clientId, sourceId), JSON.stringify({ lines, supplierId, billNo, billDate, printed, mode, category, totalText, taxText: taxTouched ? taxText : "", taxInclusive, savedAt: Date.now() }));
      setErr("");
      onClose("Draft saved on this computer. Open it again to finish.");
    } catch (e) { setErr(e?.message || "Could not save the draft."); }
  }

  async function createSupplier(nameIn = payout?.payTo?.name, contactIn = "") {
    const name = String(nameIn || "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!name) { setErr("Enter the supplier name."); return; }
    // Same name already a supplier: just choose it.
    const same = parties.find((p) => norm(p.name) === norm(name) && SUPPLIER_TYPES.has(norm(p.type)));
    if (same) { setSupplierId(same.id); setNewSupplier(null); return; }
    setBusy("supplier");
    setErr("");
    try {
      const ref = doc(collection(db, "parties"));
      const contact = String(contactIn || "").trim().slice(0, 60);
      await setDoc(ref, { clientId, name, contact, type: "Supplier", taxNumber: "", createdBy: user?.uid || null, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      setParties((cur) => [...cur, { id: ref.id, clientId, name, contact, type: "Supplier" }]);
      setSupplierId(ref.id);
      setNewSupplier(null);
    } catch (e) { setErr(e?.message || "Could not add the supplier."); } finally { setBusy(""); }
  }

  async function addNewItem() {
    const f = newItem || {};
    const code = String(f.code || "").trim();
    const name = String(f.name || "").trim();
    if (!code || !name) { setErr("New item: enter code and name."); return; }
    setBusy("item");
    setErr("");
    try {
      const owners = await codeOwners(clientId, code);
      if (owners.length) throw new Error(`Item Code ${code} is already used by ${owners[0].itemName}.`);
      const [itemNo] = await claimItemNos(clientId, 1);
      const ref = doc(collection(db, "inventory"));
      const purchaseUnit = String(f.purchaseUnit || "").trim();
      const subQty = Math.max(0, numMoney(f.subQty));
      const data = {
        clientId, category: "COMMODITY", itemCode: code, itemName: name, cost: 0, sellingPrice: 0, baseUnit: String(f.unit || "pcs").trim() || "pcs",
        purchaseUnit, subQty, isActive: true, directSale: false, itemNo, imageUrl: "", imagePath: "", imageName: "", imageStatus: "NONE",
        currentStock: 0, createdAt: serverTimestamp(), createdAtMs: Date.now(), createdBy: user?.uid || null, updatedAt: serverTimestamp(), updatedBy: user?.uid || null,
      };
      await setDoc(ref, data);
      const it = { id: ref.id, ...data };
      setItems((cur) => [...cur, it]);
      const created = { itemText: `${code} · ${name}`, itemId: ref.id, itemCode: code, itemName: name, purchaseUnit, subQty, baseUnit: data.baseUnit };
      if (f.forKey) {
        // Created for a "new item" line from the PO: that line now points to the item (qty and rate kept).
        setLines((cur) => cur.map((l) => (l.key === f.forKey ? { ...l, ...created } : l)));
      } else {
        setLines((cur) => [...cur.filter((l) => l.itemId || l.qty || l.unitRate), { key: `n${Date.now()}`, ...created, qty: "", subUnitQty: "", unitRate: "", taxRate: String(tax.rate || 0) }]);
      }
      setNewItem(null);
    } catch (e) { setErr(e?.message || "Could not add the item."); } finally { setBusy(""); }
  }

  async function confirm() {
    setBusy("confirm");
    setErr("");
    try {
      const who = { id: supplier.id, name: supplier.name, type: supplier.type };
      let out;
      let billPo = po;
      if (edit) {
        // Reverse the saved bill (purchase, VAT, stock it added), then save the corrected one below.
        if (edit.po?.id) {
          const fresh = await getDoc(doc(db, "purchase_orders", edit.po.id));
          if (!fresh.exists() || !fresh.data()?.bill?.purchaseId) throw new Error("This bill was already changed. Refresh and try again.");
          await voidPurchaseBill({ clientId, po: { id: fresh.id, ...fresh.data() }, reason: "Edited: corrected bill entered", user, displayName });
          const after = await getDoc(doc(db, "purchase_orders", edit.po.id));
          billPo = { id: after.id, ...after.data() };
        } else {
          await voidTotalOnlyBill({ purchaseId: edit.purchase.id });
        }
      }
      const keepPayout = edit ? String(edit.purchase.posPayoutId || "") : "";
      if (mode === "total") {
        out = await confirmTotalOnlyBill({
          clientId, supplier: who, billNo, billDate, category, total: T.total, taxAmount: T.tax, taxType: tax.type, taxRegNo: tax.regNo, taxInclusive,
          decimals, payout, docId: docId || linkedDocId, user, displayName, posPayoutId: keepPayout,
        });
      } else {
        const rows = bill.rows.filter((r) => r.itemId && r.baseQty > 0).map((r) => {
          const it = itemById.get(r.itemId) || {};
          return { ...r, itemCode: r.itemCode || it.itemCode, itemName: r.itemName || it.itemName, baseUnit: r.baseUnit || it.baseUnit || "pcs" };
        });
        out = await confirmPurchaseBill({
          clientId, supplier: who, billNo, billDate, taxType: tax.type, taxRegNo: tax.regNo, taxInclusive,
          lines: rows, decimals, po: edit && mode === "items" ? (billPo?.id ? billPo : null) : po, payout, docId: docId || linkedDocId, user, displayName, posPayoutId: keepPayout, shiftId: activeShift?.status === "OPEN" ? activeShift.id : "",
        });
      }
      try { localStorage.removeItem(draftKey(clientId, sourceId)); } catch { /* ignore */ }
      // Paid now (no POS payout): the payment is a second step; the bill stays saved if it fails.
      let payment = null;
      let payError = "";
      if (!payout && !edit && payMode !== "credit") {
        try {
          payment = await payBillNow({
            clientId, supplier: who, amount: out.total, mode: payMode === "bank" ? "BANK" : "CASH",
            bank: banks.find((b) => b.id === bankId) || null, shift: activeShift, billNo, user, displayName,
          });
        } catch (e) {
          payError = e?.message || "Payment not saved.";
        }
      }
      // A shop bill picked here (not the bill this window was opened for): mark it Entered in Documents.
      if (linkedDocId && !docId) {
        try {
          await markDoc(linkedDocId, "ENTERED", user, displayName, { amount: out.total, entries: 1, purchaseIds: [out.purchaseId], poNumber: out.poNumber });
        } catch { /* stays open in Documents; the office can mark it there */ }
      }
      await onConfirmed?.(out, { supplier, billNo, payment, payError, closedMonth, edited: Boolean(edit) });
    } catch (e) {
      setErr(e?.message || "Not saved.");
    } finally {
      setBusy("");
    }
  }

  const due = payout ? numMoney(T.total - paid) : T.total;
  const title = edit ? `edit · ${edit.purchase.vendorName || ""}${edit.purchase.billNo ? ` · ${edit.purchase.billNo}` : ""}` : payout ? `from POS payout #${payout.no}` : po?.poNumber ? po.poNumber : docId ? "from a document" : "new";
  return (
    <div className={dock === "center"
      ? "fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-black/70 p-3 sm:p-6"
      : "pointer-events-none fixed inset-0 z-50"}>
      {photo && dock !== "center" ? (
        <div className={`pointer-events-auto fixed bottom-0 top-0 flex w-full flex-col border-slate-800 bg-slate-950 sm:w-1/2 ${dock === "left" ? "right-0 border-l" : "left-0 border-r"}`}
          role="region" aria-label="Bill photo">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3 py-2 text-sm">
            <span className="min-w-0 truncate text-slate-300">📄 {photo.name}</span>
            <span className="flex gap-1">
              {photo.pages.length > 1 ? (
                <>
                  <button type="button" className="rounded-md border border-slate-700 px-2 py-1 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40" disabled={photoPage === 0} onClick={() => { setPhotoPage((n) => n - 1); setPhotoTurn(0); }} aria-label="Previous page">◀</button>
                  <span className="px-1 text-xs text-slate-400">{photoPage + 1} / {photo.pages.length}</span>
                  <button type="button" className="rounded-md border border-slate-700 px-2 py-1 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40" disabled={photoPage >= photo.pages.length - 1} onClick={() => { setPhotoPage((n) => n + 1); setPhotoTurn(0); }} aria-label="Next page">▶</button>
                </>
              ) : null}
              {!photo.pages[photoPage]?.pdf ? (
                <>
                  <button type="button" className="rounded-md border border-slate-700 px-2 py-1 text-xs text-slate-200 hover:bg-slate-800" onClick={() => setPhotoFit((v) => !v)}>{photoFit ? "Zoom 100%" : "Fit"}</button>
                  <button type="button" className="rounded-md border border-slate-700 px-2 py-1 text-xs text-slate-200 hover:bg-slate-800" onClick={() => setPhotoTurn((t) => (t + 90) % 360)} aria-label="Rotate photo">⟳ Rotate</button>
                </>
              ) : null}
              <button type="button" className="rounded-md border border-slate-700 px-2 py-1 text-xs text-slate-200 hover:bg-slate-800" onClick={() => setPhoto(null)} aria-label="Close photo">✕</button>
            </span>
          </div>
          <div className="flex-1 overflow-auto bg-black/40 p-2">
            {photo.pages[photoPage]?.pdf ? (
              <iframe title="Bill PDF" src={photo.pages[photoPage].url} className="h-full w-full rounded bg-white" />
            ) : (
              <img src={photo.pages[photoPage]?.url} alt="Bill photo" style={{ transform: `rotate(${photoTurn}deg)` }}
                className={photoFit ? "mx-auto max-h-full max-w-full object-contain" : "max-w-none"} />
            )}
          </div>
        </div>
      ) : null}
      <div className={dock === "center"
        ? "w-full max-w-4xl rounded-2xl border border-slate-800 bg-slate-950 shadow-xl"
        : `pointer-events-auto fixed bottom-0 top-0 w-full overflow-y-auto border-slate-800 bg-slate-950 shadow-2xl sm:w-1/2 ${dock === "left" ? "left-0 border-r" : "right-0 border-l"}`}
        role="dialog" aria-label="Purchase bill">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-5 py-3">
          <div>
            <div className="font-semibold text-slate-100">Purchase bill · {title}</div>
            <div className="text-xs text-slate-400">
              {taxNotSet ? <>VAT 0% by default (type the VAT of each line) · <a href="/clients" className="text-sky-300 underline">set Purchase tax in Clients</a></> : `${tax.type} ${tax.rate}%${tax.regNo ? ` · Reg. ${tax.regNo}` : ""} — rates without tax, tax kept apart`}
            </div>
          </div>
          <div className="flex gap-2">
            {docId ? <button type="button" className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-sky-200 hover:bg-slate-800" onClick={() => openBill(docId)}>📄 Bill photo</button> : null}
            <span className="relative">
              <button type="button" ref={photoBtnRef} onClick={() => void togglePhotoMenu()} aria-expanded={photoMenu}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-sky-200 hover:bg-slate-800">🖼 Open bill photo ▾</button>
              {photoMenu ? (
                <>
                <button type="button" className="fixed inset-0 z-[70] cursor-default" aria-label="Close photo menu" onClick={() => setPhotoMenu(false)} />
                <div className="fixed z-[80] w-[min(400px,calc(100vw-16px))] overflow-hidden rounded-xl border border-slate-600 bg-slate-900 shadow-2xl ring-1 ring-black/60" role="menu"
                  style={{ top: menuPos.top, left: menuPos.left }}>
                  <div className="space-y-2 border-b border-slate-800 px-3 py-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Sent by the shop</div>
                    <input type="search" value={docQuery} onChange={(e) => setDocQuery(e.target.value)} placeholder="Search note, sender, date…"
                      className={field} aria-label="Search bill photos" autoFocus />
                    <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Photo date">
                      {[["", "All"], ["today", "Today"], ["yesterday", "Yesterday"], ["7d", "7 days"]].map(([v, label]) => (
                        <button key={v || "all"} type="button" aria-pressed={docDay === v} onClick={() => setDocDay(v)}
                          className={`rounded-full px-2.5 py-1 text-xs font-semibold ${docDay === v ? "bg-slate-700 text-white" : "border border-slate-700 text-slate-400 hover:text-white"}`}>{label}</button>
                      ))}
                      <input type="date" value={/^\d{4}-/.test(docDay) ? docDay : ""} onChange={(e) => setDocDay(e.target.value)} aria-label="Photo date pick"
                        className="ml-auto rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200" />
                    </div>
                    <label className="flex items-center gap-2 text-xs text-slate-400">
                      <input type="checkbox" checked={docAll} onChange={(e) => void showAllDocs(e.target.checked)} />
                      Also show bills already entered (last 2 months)
                    </label>
                  </div>
                  <div className="max-h-72 overflow-y-auto">
                    {menuDocs == null ? <div className="px-3 py-2 text-sm text-slate-400">Loading…</div> : null}
                    {menuDocs && !menuDocs.length ? <div className="px-3 py-2 text-sm text-slate-400">{docQuery || docDay ? "No bill photo matches." : "No open bills from the shop."}</div> : null}
                    {(menuDocs || []).map((d) => (
                      <button key={d.id} type="button" role="menuitem" onClick={() => void openShopDoc(d)}
                        className={`block w-full border-b border-slate-800 px-3 py-2 text-left text-sm last:border-b-0 hover:bg-slate-800 ${photo?.docId === d.id ? "bg-slate-800" : ""}`}>
                        <span className="block font-medium text-slate-100">{docTypeLabel(d.type)}{d.note ? ` · ${d.note}` : ""}</span>
                        <span className="block text-xs text-slate-500">
                          {d.createdAt ? new Date(Number(d.createdAt)).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""}
                          {d.createdByName ? ` · ${d.createdByName}` : ""} · {(d.pages || []).length} page{(d.pages || []).length === 1 ? "" : "s"}{d.status === "QUERY" ? " · question open" : ""}{d.status === "ENTERED" ? " · entered" : ""}
                        </span>
                      </button>
                    ))}
                  </div>
                  <label className="block cursor-pointer border-t border-slate-700 bg-slate-950 px-3 py-2 text-sm text-sky-200 hover:bg-slate-800">
                    💻 From this computer…
                    <input type="file" accept="image/*,application/pdf" className="sr-only" onChange={(e) => { openLocalPhoto(e.target.files?.[0]); e.target.value = ""; }} />
                  </label>
                </div>
                </>
              ) : null}
            </span>
            <span className="inline-flex rounded-lg border border-slate-700 p-0.5" role="group" aria-label="Window position">
              {[["left", "◧", "Move to the left half"], ["center", "▣", "Centre"], ["right", "◨", "Move to the right half"]].map(([d, icon, label]) => (
                <button key={d} type="button" onClick={() => placeWindow(d)} aria-label={label} title={label} aria-pressed={dock === d}
                  className={`rounded-md px-2 py-1 text-sm ${dock === d ? "bg-slate-700 text-white" : "text-slate-400 hover:text-white"}`}>{icon}</button>
              ))}
            </span>
            <button type="button" className="text-slate-400 hover:text-slate-200" onClick={() => onClose()} aria-label="Close" disabled={Boolean(busy)}>✕</button>
          </div>
        </div>

        {!loaded ? <p className="px-5 py-6 text-sm text-slate-400">Loading…</p> : (
          <div className="space-y-4 px-5 py-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
              <label className="text-xs text-slate-400">Supplier
                <select className={field} value={newSupplier ? "__new" : supplierId} disabled={Boolean(po?.vendorId)} aria-label="Supplier"
                  onChange={(e) => {
                    if (e.target.value === "__new") { setNewSupplier({ name: "", contact: "" }); return; }
                    setNewSupplier(null);
                    setSupplierId(e.target.value);
                  }}>
                  <option value="">Choose supplier…</option>
                  {!po?.vendorId ? <option value="__new">+ New supplier…</option> : null}
                  {suppliers.filter((p) => !supplierQuery.trim() || p.id === supplierId || norm(p.name).includes(norm(supplierQuery))).map((p) => <option key={p.id} value={p.id}>{p.name}{p.contact ? ` · ${p.contact}` : ""}</option>)}
                </select>
                {suppliers.length > 8 && !po?.vendorId ? (
                  <input className={`${field} mt-1`} value={supplierQuery} placeholder="Search supplier…" aria-label="Search supplier"
                    onChange={(e) => {
                      const q = e.target.value;
                      setSupplierQuery(q);
                      const hits = suppliers.filter((p) => norm(p.name).includes(norm(q)));
                      if (q.trim() && hits.length === 1) { setSupplierId(hits[0].id); setNewSupplier(null); }
                    }} />
                ) : null}
                {newSupplier ? (
                  <div className="mt-2 flex flex-wrap items-end gap-2 rounded-lg border border-sky-900 bg-sky-950/30 p-2">
                    <label className="min-w-[10rem] flex-1 text-[11px] text-slate-400">New supplier name
                      <input className={field} autoFocus value={newSupplier.name} maxLength={120} onChange={(e) => setNewSupplier({ ...newSupplier, name: e.target.value })}
                        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void createSupplier(newSupplier.name, newSupplier.contact); } }} aria-label="New supplier name" />
                    </label>
                    <label className="w-36 text-[11px] text-slate-400">Phone (optional)
                      <input className={field} value={newSupplier.contact} maxLength={60} inputMode="tel" onChange={(e) => setNewSupplier({ ...newSupplier, contact: e.target.value })} aria-label="New supplier phone" />
                    </label>
                    <button type="button" className="rounded-lg bg-sky-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-sky-600 disabled:opacity-50" disabled={Boolean(busy) || !newSupplier.name.trim()}
                      onClick={() => void createSupplier(newSupplier.name, newSupplier.contact)}>{busy === "supplier" ? "Adding…" : "Add supplier"}</button>
                    <button type="button" className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-300 hover:bg-slate-800" onClick={() => setNewSupplier(null)}>Cancel</button>
                  </div>
                ) : null}
                {payout?.payTo?.isNew && !supplierId ? (
                  <button type="button" className="mt-1 rounded border border-sky-600 px-2 py-0.5 text-xs text-sky-200" disabled={Boolean(busy)} onClick={() => void createSupplier(payout.payTo.name)}>
                    + Create “{payout.payTo.name}” in Parties
                  </button>
                ) : null}
              </label>
              <label className="text-xs text-slate-400">Bill no.
                <input className={field} value={billNo} maxLength={60} onChange={(e) => setBillNo(e.target.value)} aria-label="Supplier bill number" />
              </label>
              <label className="text-xs text-slate-400">Bill date
                <input type="date" className={field} value={billDate} onChange={(e) => setBillDate(e.target.value)} />
              </label>
            </div>

            {!po ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-slate-400">How much detail?</span>
                <div className="inline-flex rounded-full border border-slate-700 bg-slate-900 p-0.5" role="radiogroup" aria-label="Bill detail">
                  {[["total", "Total only"], ["items", "With items (updates stock)"]].map(([v, label]) => (
                    <button key={v} type="button" role="radio" aria-checked={mode === v} onClick={() => setMode(v)}
                      className={`rounded-full px-3 py-1 text-sm font-semibold ${mode === v ? "bg-slate-700 text-white" : "text-slate-400 hover:text-white"}`}>{label}</button>
                  ))}
                </div>
                {mode === "items" && items.length === 0 ? <span className="text-xs text-amber-300">No stock items yet — add them with “+ New item”.</span> : null}
              </div>
            ) : null}

            {tax.type !== "NONE" ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-slate-400">Prices on this bill (all lines)</span>
                <div className="inline-flex rounded-full border border-slate-700 bg-slate-900 p-0.5" role="radiogroup" aria-label="VAT on this bill">
                  {[[false, `excl. ${tax.type} (added on top)`], [true, `incl. ${tax.type}`]].map(([v, label]) => (
                    <button key={String(v)} type="button" role="radio" aria-checked={taxInclusive === v} onClick={() => setInclusive(v)}
                      className={`rounded-full px-3 py-1 text-sm font-semibold ${taxInclusive === v ? "bg-slate-700 text-white" : "text-slate-400 hover:text-white"}`}>{label}</button>
                  ))}
                </div>
                <span className="text-[11px] text-slate-500">Remembered for this supplier. Each line can be changed below. Stock cost is always without {tax.type}.</span>
              </div>
            ) : null}

            {mode === "items" ? (<>
            <div className="space-y-3">
              {lines.map((l, i) => {
                const r = bill.rows[i] || {};
                const unit = l.purchaseUnit || l.baseUnit || "";
                const lineIncl = typeof l.taxIncl === "boolean" ? l.taxIncl : taxInclusive;
                const seg = (on) => `px-3 py-1.5 text-xs font-semibold ${on ? "bg-slate-700 text-white" : "text-slate-400 hover:text-white"}`;
                return (
                  <div key={l.key} className="relative rounded-xl border border-slate-800 bg-slate-900/40 p-4">
                    <button type="button" className="absolute right-3 top-2 text-slate-500 hover:text-rose-300" aria-label={`Remove line ${i + 1}`}
                      onClick={() => setLines((cur) => cur.filter((x) => x.key !== l.key))}>✕</button>
                    <div className="grid grid-cols-12 gap-3">
                      <label className="col-span-12 text-xs text-slate-400 sm:col-span-6">Item {i + 1}
                        <input className={`${field} mt-1 py-2`} list="bill-items" placeholder="Search code or name" value={l.itemText ?? (l.itemId ? `${l.itemCode} · ${l.itemName}` : "")}
                          onChange={(e) => pickItem(l.key, e.target.value)} aria-label={`Item line ${i + 1}`} />
                        {l.newItem && !l.itemId ? (
                          <div className="mt-1 rounded-md border border-purple-800 bg-purple-950/50 px-2 py-1 text-[11px] text-purple-100">
                            <b>{l.newName || "New item"}</b> is not in inventory —{" "}
                            <button type="button" className="font-semibold text-purple-200 underline" onClick={() => setNewItem({ name: l.newName || "", unit: l.newUnit || "pcs", forKey: l.key })}>Create item</button>
                            {" "}or pick an item above to match it.
                          </div>
                        ) : null}
                        {l.itemId && l.subQty > 0 ? <span className="mt-1 block text-xs text-slate-500">1 {l.purchaseUnit || "pack"} = {l.subQty} {l.baseUnit || "pcs"} · stock +{qtyText(r.baseQty || 0)} {l.baseUnit || "pcs"}</span> : null}
                      </label>
                      <label className={`col-span-4 text-xs text-slate-400 ${l.subQty > 0 ? "sm:col-span-2" : "sm:col-span-3"}`}>Qty{unit ? ` (${unit})` : ""}
                        <input className={`${num} mt-1 py-2`} inputMode="decimal" value={l.qty} onChange={(e) => setLine(l.key, { qty: e.target.value })} onBlur={() => setLine(l.key, { qty: qtyText(l.qty) })} aria-label={`Qty line ${i + 1}`} placeholder="0" />
                      </label>
                      {l.subQty > 0 ? (
                        <label className="col-span-4 text-xs text-slate-400 sm:col-span-2">+ loose {l.baseUnit || "pcs"}
                          <input className={`${num} mt-1 py-2`} inputMode="decimal" value={l.subUnitQty} onChange={(e) => setLine(l.key, { subUnitQty: e.target.value })} onBlur={() => setLine(l.key, { subUnitQty: qtyText(l.subUnitQty) })} aria-label={`Loose pcs line ${i + 1}`} placeholder="0" />
                        </label>
                      ) : null}
                      <label className={`col-span-4 text-xs text-slate-400 ${l.subQty > 0 ? "sm:col-span-2" : "sm:col-span-3"}`}>Rate per {unit || "unit"}
                        <input className={`${num} mt-1 py-2`} inputMode="decimal" value={l.unitRate} onChange={(e) => setLine(l.key, { unitRate: e.target.value })} onBlur={() => setLine(l.key, { unitRate: rateText(l.unitRate, decimals) })} aria-label={`Rate line ${i + 1}`} placeholder={formatMoney(0, decimals)} />
                      </label>
                    </div>
                    <div className="mt-3 flex flex-wrap items-end gap-x-5 gap-y-3 border-t border-slate-800/70 pt-3">
                      <div className="text-xs text-slate-400">{tax.type}
                        <div className="mt-1 flex items-center gap-2">
                          <div className="inline-flex overflow-hidden rounded-lg border border-slate-700" role="radiogroup" aria-label={`${tax.type} percent or amount, item ${i + 1}`}>
                            <button type="button" role="radio" aria-checked={l.taxMode !== "amt"} className={seg(l.taxMode !== "amt")} aria-label={`VAT as percent line ${i + 1}`}
                              onClick={() => setLine(l.key, { taxMode: "pct" })}>%</button>
                            <button type="button" role="radio" aria-checked={l.taxMode === "amt"} className={seg(l.taxMode === "amt")} aria-label={`VAT as amount line ${i + 1}`}
                              onClick={() => { if (l.taxMode !== "amt") setLine(l.key, { taxMode: "amt", taxAmt: r.tax ? rateText(r.tax, decimals) : "" }); }}>Amount</button>
                          </div>
                          {l.taxMode === "amt" ? (
                            <div className="w-28">
                              <input className={`${num} py-2`} inputMode="decimal" value={l.taxAmt ?? ""} placeholder={formatMoney(0, decimals)}
                                onChange={(e) => setLine(l.key, { taxAmt: e.target.value })} onBlur={() => setLine(l.key, { taxAmt: rateText(l.taxAmt, decimals) })}
                                aria-label={`Tax amount line ${i + 1}`} />
                            </div>
                          ) : (
                            <div className="relative w-24">
                              <input className={`${num} py-2 pr-6`} inputMode="decimal" value={l.taxRate} onChange={(e) => setLine(l.key, { taxRate: e.target.value })} aria-label={`Tax line ${i + 1}`} />
                              <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-slate-500">%</span>
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="text-xs text-slate-400">Rate is
                        <div className="mt-1 inline-flex overflow-hidden rounded-lg border border-slate-700" role="radiogroup" aria-label={`${tax.type} included or not, item ${i + 1}`}>
                          <button type="button" role="radio" aria-checked={!lineIncl} className={seg(!lineIncl)} aria-label={`Excl. VAT line ${i + 1}`} onClick={() => setLine(l.key, { taxIncl: false })}>excl. {tax.type}</button>
                          <button type="button" role="radio" aria-checked={lineIncl} className={seg(lineIncl)} aria-label={`Incl. VAT line ${i + 1}`} onClick={() => setLine(l.key, { taxIncl: true })}>incl. {tax.type}</button>
                        </div>
                      </div>
                      <div className="ml-auto flex items-end gap-5 text-right tabular-nums">
                        <div className="text-xs text-slate-400">Without {tax.type}<div className="mt-1 text-sm text-slate-200">{formatMoney(r.taxable || 0, decimals)}</div></div>
                        <div className="text-xs text-slate-400">{tax.type} amount<div className="mt-1 text-sm text-amber-200" aria-label={`VAT amount line ${i + 1}`}>{formatMoney(r.tax || 0, decimals)}</div></div>
                        <div className="text-xs text-slate-400">Line total<div className="mt-1 text-base font-semibold text-white" aria-label={`Line total ${i + 1}`}>{formatMoney(r.total || 0, decimals)}</div></div>
                      </div>
                    </div>
                  </div>
                );
              })}
              <datalist id="bill-items">{items.map((x) => <option key={x.id} value={`${x.itemCode} · ${x.itemName}`} />)}</datalist>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800"
                onClick={() => setLines((cur) => [...cur, { key: `l${Date.now()}`, itemId: "", qty: "", subUnitQty: "", unitRate: "", taxRate: String(tax.rate || 0) }])}>+ Add line</button>
              <button type="button" className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-sky-200 hover:bg-slate-800" onClick={() => setNewItem(newItem ? null : { unit: "pcs" })}>+ New item</button>
            </div>
            {newItem ? (
              <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-800 bg-slate-900/50 p-3 sm:grid-cols-6">
                {[["code", "Code"], ["name", "Name"], ["unit", "Unit (pcs, kg…)"], ["purchaseUnit", "Buy in (box…)"], ["subQty", "Pcs per box"]].map(([k, label]) => (
                  <label key={k} className={`text-xs text-slate-400 ${k === "name" ? "sm:col-span-2" : ""}`}>{label}
                    <input className={field} value={newItem[k] || ""} onChange={(e) => setNewItem({ ...newItem, [k]: e.target.value })} />
                  </label>
                ))}
                <div className="col-span-2 flex justify-end sm:col-span-6">
                  <button type="button" className="rounded-lg bg-sky-700 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50" disabled={Boolean(busy)} onClick={() => void addNewItem()}>
                    {busy === "item" ? "Adding…" : "Add item and use it"}
                  </button>
                </div>
              </div>
            ) : null}
            </>) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="text-xs text-slate-400">What is it for?
                  <select className={field} value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Bill category">
                    {BILL_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                  </select>
                </label>
                <label className="text-xs text-slate-400">{tax.type === "NONE" || taxInclusive ? "Total on the bill" : `Total before ${tax.type}`}
                  <input className={num} inputMode="decimal" value={totalText} onChange={(e) => setTotalText(e.target.value)} onBlur={() => setTotalText(rateText(totalText, decimals))} placeholder={formatMoney(0, decimals)} aria-label="Bill total" />
                </label>
                {tax.type !== "NONE" ? (
                  <label className="text-xs text-slate-400">{taxInclusive ? `${tax.type} inside the total` : `${tax.type} added`}
                    <input className={num} inputMode="decimal" value={taxTouched ? taxText : (autoTax ? formatMoney(autoTax, decimals) : "")}
                      onChange={(e) => { setTaxTouched(true); setTaxText(e.target.value); }} placeholder={taxNotSet ? formatMoney(0, decimals) : `${tax.rate}% = auto`} aria-label="Tax inside the total" />
                    {taxTouched && !taxNotSet ? <button type="button" className="mt-1 text-[11px] text-sky-300" onClick={() => { setTaxTouched(false); setTaxText(""); }}>Use {tax.rate}% again</button> : null}
                  </label>
                ) : <div className="text-xs text-slate-500 sm:self-end">No VAT / GST for this shop.</div>}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1 rounded-lg bg-slate-900/60 p-3 text-sm">
                {tax.type !== "NONE" ? (
                  <>
                    <div className="flex justify-between text-slate-300"><span>Without tax</span><span className="tabular-nums">{m(T.taxable)}</span></div>
                    <div className="flex justify-between text-slate-300"><span>{tax.type}{tax.type === "GST" && tax.gstSplit ? " (CGST + SGST)" : ""}</span><span className="tabular-nums">{m(T.tax)}</span></div>
                  </>
                ) : null}
                <div className="flex justify-between font-semibold text-slate-100"><span>Bill total</span><span className="tabular-nums">{m(T.total)}</span></div>
                {mode === "items" ? (<>
                <label className="mt-1 flex items-center justify-between gap-2 text-xs text-slate-400">Printed total on the bill (check)
                  <input className={`${num} w-32`} inputMode="decimal" value={printed} onChange={(e) => setPrinted(e.target.value)} placeholder="optional" />
                </label>
                {printedNum != null ? (
                  <div className={`text-xs ${printedOk ? "text-emerald-300" : "text-rose-300"}`}>
                    {printedOk ? "✓ Matches the bill" : `Differs by ${m(Math.abs(printedNum - T.total))} — check qty, rate or tax`}
                  </div>
                ) : null}
                </>) : null}
              </div>
              <div className="space-y-1 rounded-lg bg-slate-900/60 p-3 text-sm">
                {payout ? (
                  <>
                    <div className="flex justify-between text-slate-300">
                      <span>Paid · {(payout.parts || []).map((x) => (x.account === "CASH" ? "Drawer cash" : x.account === "PETTY" ? "Petty cash" : x.bankName || "Bank")).join(" + ")} (POS #{payout.no})</span>
                      <span className="tabular-nums">{m(paid)}</span>
                    </div>
                    <div className={`flex justify-between font-semibold ${due > 0 ? "text-amber-300" : due < 0 ? "text-sky-300" : "text-emerald-300"}`}>
                      <span>{due > 0 ? "Due to supplier" : due < 0 ? "Paid more (advance with supplier)" : "Fully paid"}</span>
                      <span className="tabular-nums">{m(Math.abs(due))}</span>
                    </div>
                    <div className="text-xs text-slate-500">The payout is posted as Payment to vendor after Confirm.</div>
                  </>
                ) : (
                  <>
                    {edit ? (
                      <div className="text-xs text-slate-400">Editing: payments already made stay with the supplier (see Payments &amp; Receipts).</div>
                    ) : null}
                    {edit ? null : <>
                    <div className="text-xs text-slate-400">Payment</div>
                    <div className="grid grid-cols-1 gap-1 sm:grid-cols-3" role="radiogroup" aria-label="Payment">
                      {[["credit", "On credit"], ["bank", "Paid now · Bank"], ["cash", "Paid now · Cash"]].map(([v, label]) => (
                        <button key={v} type="button" role="radio" aria-checked={payMode === v} onClick={() => setPayMode(v)}
                          className={`rounded-lg border px-2 py-1.5 text-xs font-semibold ${payMode === v ? "border-blue-500 bg-blue-950/50 text-white" : "border-slate-700 text-slate-300 hover:bg-slate-800"}`}>{label}</button>
                      ))}
                    </div>
                    {payMode === "bank" ? (
                      banks.length ? (
                        <select className={field} value={bankId} onChange={(e) => setBankId(e.target.value)} aria-label="Bank account">
                          <option value="">Choose bank account…</option>
                          {banks.map((b) => <option key={b.id} value={b.id}>{b.accountName || b.bankName || b.id}</option>)}
                        </select>
                      ) : <div className="text-xs text-amber-300">No bank account yet — add one in Bank Accounts, or choose On credit.</div>
                    ) : null}
                    {payMode === "cash" && activeShift?.status !== "OPEN" ? (
                      <div className="text-xs text-amber-300">Cash comes from the office drawer: open a shift first, or choose Bank / On credit.</div>
                    ) : null}
                    </>}
                    <div className={`flex justify-between font-semibold ${payMode === "credit" || edit ? "text-amber-300" : "text-emerald-300"}`}>
                      <span>{payMode === "credit" ? "Due to supplier" : "Paid now"}</span><span className="tabular-nums">{m(T.total)}</span>
                    </div>
                  </>
                )}
              </div>
            </div>

            {unmatchedNew ? (
              <div className="rounded-lg border border-purple-800 bg-purple-950/40 px-3 py-2 text-sm text-purple-100">
                {unmatchedNew} new item{unmatchedNew === 1 ? "" : "s"} from the PO {unmatchedNew === 1 ? "is" : "are"} not in inventory yet: create or match {unmatchedNew === 1 ? "it" : "each"} before Confirm.
              </div>
            ) : null}
            {closedMonth ? (
              <div className="rounded-lg border border-amber-800 bg-amber-950/40 px-3 py-2 text-sm text-amber-200">
                {closedMonth} was already closed. After saving, press Redo on Month close so its stock value includes this bill.
              </div>
            ) : null}
            {err ? <div className="rounded-lg border border-red-800 bg-red-950/40 px-3 py-2 text-sm text-red-200">{err}</div> : null}
            <div className="flex flex-wrap justify-end gap-2 border-t border-slate-800 pt-3">
              <button type="button" className="rounded-lg border border-slate-700 px-4 py-2 text-slate-200 hover:bg-slate-800" disabled={Boolean(busy)} onClick={saveDraft}>Save draft</button>
              <button type="button" className="rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white hover:bg-blue-500 disabled:opacity-50" disabled={!valid || Boolean(busy)} onClick={() => void confirm()}>
                {busy === "confirm" ? "Saving…" : `${edit ? "Save changes" : "Confirm bill"} · ${m(T.total)}`}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
