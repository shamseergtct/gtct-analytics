import { useEffect, useMemo, useState } from "react";
import { collection, doc, getDocs, query, serverTimestamp, setDoc, where } from "firebase/firestore";
import { db } from "../../firebase";
import { formatMoney, numMoney } from "../../utils/money.js";
import { openBill } from "../../utils/billFloat.js";
import { packFieldsFromItem } from "../../utils/inventoryPack.js";
import { claimItemNos, codeOwners } from "../../utils/inventoryItemNo.js";
import { computeBill, confirmPurchaseBill, shopPurchaseTax } from "../../utils/purchaseBill.js";

const SUPPLIER_TYPES = new Set(["supplier", "vendor", "both"]);
const norm = (s) => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const draftKey = (clientId, sourceId) => `gtct.billDraft.${clientId}.${sourceId}`;
const field = "w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100";
const num = "w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-right text-sm tabular-nums text-slate-100";

/**
 * Enter a supplier's bill with its items (office). Sources:
 *   payout: a POS payout (Purchase) — supplier, amount paid and photo come with it;
 *   po:     a purchase order (ordered lines become bill lines; received stock is not added twice);
 *   docId:  a document from the inbox (bill photo only).
 * Confirm = credit purchase + VAT/GST + stock + item cost + PO record (purchaseBill.js); the caller
 * posts the payout as "Payment to vendor" afterwards (onConfirmed).
 */
export default function PurchaseBillModal({ clientId, client, user, displayName, activeShift, source, onClose, onConfirmed }) {
  const decimals = Number(client?.currencyDecimals ?? 3);
  const currency = client?.currency || "";
  const tax = shopPurchaseTax(client);
  const { payout = null, po = null } = source || {};
  const docId = source?.docId || (payout?.posDocId ? `${clientId}_${payout.posDocId}` : "");
  const sourceId = payout?.id || po?.id || docId || "new";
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

  // Items, suppliers; lines from the draft, the purchase order, or one empty line.
  useEffect(() => {
    let alive = true;
    Promise.all([
      getDocs(query(collection(db, "inventory"), where("clientId", "==", clientId))),
      getDocs(query(collection(db, "parties"), where("clientId", "==", clientId))),
    ]).then(([inv, par]) => {
      if (!alive) return;
      const list = inv.docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => x.isActive !== false);
      setItems(list);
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
      } else if (po?.lines?.length) {
        const byId = new Map(list.map((x) => [x.id, x]));
        setLines(po.lines.map((l) => ({
          ...packFieldsFromItem(byId.get(l.itemId) || l), ...l, key: `${l.itemId}-${Math.random()}`,
          qty: String(l.receivedQty ?? l.qty ?? ""), subUnitQty: String(l.receivedSubUnitQty ?? l.subUnitQty ?? ""),
          unitRate: String(l.unitRate ?? ""), taxRate: String(tax.rate || 0),
        })));
      } else setLines([{ key: "l0", itemId: "", qty: "", subUnitQty: "", unitRate: "", taxRate: String(tax.rate || 0) }]);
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

  const suppliers = useMemo(() => [...parties.filter((p) => SUPPLIER_TYPES.has(norm(p.type))), ...parties.filter((p) => !SUPPLIER_TYPES.has(norm(p.type)))], [parties]);
  const itemById = useMemo(() => new Map(items.map((x) => [x.id, x])), [items]);
  const itemByLabel = useMemo(() => new Map(items.map((x) => [`${x.itemCode} · ${x.itemName}`.toLowerCase(), x])), [items]);
  const bill = computeBill(lines.map((l) => ({ ...l, qty: numMoney(l.qty), subUnitQty: numMoney(l.subUnitQty), unitRate: numMoney(l.unitRate) })), decimals, tax.type);
  const paid = payout ? Number(payout.totalCents || 0) / 10 ** decimals : 0;
  const printedNum = printed.trim() === "" ? null : numMoney(printed);
  const printedOk = printedNum == null || Math.abs(printedNum - bill.total) < 0.5 / 10 ** decimals;
  const supplier = parties.find((p) => p.id === supplierId) || null;
  const valid = supplier && bill.rows.some((r) => r.itemId && r.baseQty > 0) && bill.total > 0 && printedOk
    && lines.every((l) => !l.itemId || numMoney(l.qty) > 0 || numMoney(l.subUnitQty) > 0);

  const setLine = (key, patch) => setLines((cur) => cur.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  function pickItem(key, text) {
    const it = itemByLabel.get(String(text).toLowerCase()) || items.find((x) => norm(x.itemCode) === norm(text));
    if (!it) { setLine(key, { itemText: text, itemId: "" }); return; }
    const pack = packFieldsFromItem(it);
    setLine(key, { itemText: `${it.itemCode} · ${it.itemName}`, itemId: it.id, itemCode: it.itemCode, itemName: it.itemName,
      purchaseUnit: pack.purchaseUnit || it.purchaseUnit || "", subQty: pack.subQty || 0, baseUnit: it.baseUnit || "pcs" });
  }
  function saveDraft() {
    try {
      localStorage.setItem(draftKey(clientId, sourceId), JSON.stringify({ lines, supplierId, billNo, billDate, printed, savedAt: Date.now() }));
      setErr("");
      onClose("Draft saved on this computer. Open it again to finish.");
    } catch (e) { setErr(e?.message || "Could not save the draft."); }
  }

  async function createSupplier() {
    const name = String(payout?.payTo?.name || "").trim();
    if (!name) return;
    setBusy("supplier");
    try {
      const ref = doc(collection(db, "parties"));
      await setDoc(ref, { clientId, name, contact: "", type: "Supplier", taxNumber: "", createdBy: user?.uid || null, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      setParties((cur) => [...cur, { id: ref.id, clientId, name, type: "Supplier" }]);
      setSupplierId(ref.id);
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
      setLines((cur) => [...cur.filter((l) => l.itemId || l.qty || l.unitRate), { key: `n${Date.now()}`, itemText: `${code} · ${name}`, itemId: ref.id, itemCode: code, itemName: name,
        purchaseUnit, subQty, baseUnit: data.baseUnit, qty: "", subUnitQty: "", unitRate: "", taxRate: String(tax.rate || 0) }]);
      setNewItem(null);
    } catch (e) { setErr(e?.message || "Could not add the item."); } finally { setBusy(""); }
  }

  async function confirm() {
    setBusy("confirm");
    setErr("");
    try {
      const rows = bill.rows.filter((r) => r.itemId && r.baseQty > 0).map((r) => {
        const it = itemById.get(r.itemId) || {};
        return { ...r, itemCode: r.itemCode || it.itemCode, itemName: r.itemName || it.itemName, baseUnit: r.baseUnit || it.baseUnit || "pcs" };
      });
      const out = await confirmPurchaseBill({
        clientId, supplier: { id: supplier.id, name: supplier.name, type: supplier.type }, billNo, billDate, taxType: tax.type, taxRegNo: tax.regNo,
        lines: rows, decimals, po, payout, docId, user, displayName, shiftId: activeShift?.status === "OPEN" ? activeShift.id : "",
      });
      try { localStorage.removeItem(draftKey(clientId, sourceId)); } catch { /* ignore */ }
      await onConfirmed?.(out, { supplier, billNo });
    } catch (e) {
      setErr(e?.message || "Not saved.");
    } finally {
      setBusy("");
    }
  }

  const due = payout ? numMoney(bill.total - paid) : bill.total;
  const title = payout ? `from POS payout #${payout.no}` : po?.poNumber ? po.poNumber : docId ? "from a document" : "new";
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-black/70 p-3 sm:p-6">
      <div className="w-full max-w-4xl rounded-2xl border border-slate-800 bg-slate-950 shadow-xl" role="dialog" aria-label="Purchase bill">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-5 py-3">
          <div>
            <div className="font-semibold text-slate-100">Purchase bill · {title}</div>
            <div className="text-xs text-slate-400">
              {tax.type === "NONE" ? "No VAT / GST for this shop" : `${tax.type} ${tax.rate}%${tax.regNo ? ` · Reg. ${tax.regNo}` : ""} — rates without tax, tax kept apart`}
            </div>
          </div>
          <div className="flex gap-2">
            {docId ? <button type="button" className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-sky-200 hover:bg-slate-800" onClick={() => openBill(docId)}>📄 Bill photo</button> : null}
            <button type="button" className="text-slate-400 hover:text-slate-200" onClick={() => onClose()} aria-label="Close" disabled={Boolean(busy)}>✕</button>
          </div>
        </div>

        {!loaded ? <p className="px-5 py-6 text-sm text-slate-400">Loading…</p> : (
          <div className="space-y-4 px-5 py-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
              <label className="text-xs text-slate-400">Supplier
                <select className={field} value={supplierId} onChange={(e) => setSupplierId(e.target.value)} disabled={Boolean(po?.vendorId)}>
                  <option value="">Choose supplier…</option>
                  {suppliers.map((p) => <option key={p.id} value={p.id}>{[p.type, p.partyCode || p.code, p.name].filter(Boolean).join(" · ")}</option>)}
                </select>
                {payout?.payTo?.isNew && !supplierId ? (
                  <button type="button" className="mt-1 rounded border border-sky-600 px-2 py-0.5 text-xs text-sky-200" disabled={Boolean(busy)} onClick={() => void createSupplier()}>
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

            <div className="overflow-x-auto rounded-lg border border-slate-800">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="bg-slate-900/70 text-xs text-slate-400">
                  <tr>
                    <th className="px-2 py-2 text-left font-medium">Item</th>
                    <th className="w-24 px-2 py-2 text-right font-medium">Qty</th>
                    <th className="w-20 px-2 py-2 text-right font-medium">+ pcs</th>
                    <th className="w-28 px-2 py-2 text-right font-medium">Rate</th>
                    {tax.type !== "NONE" ? <th className="w-16 px-2 py-2 text-right font-medium">{tax.type} %</th> : null}
                    <th className="w-28 px-2 py-2 text-right font-medium">Total</th>
                    <th className="w-8" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {lines.map((l, i) => {
                    const r = bill.rows[i] || {};
                    const unit = l.purchaseUnit || l.baseUnit || "";
                    return (
                      <tr key={l.key}>
                        <td className="px-2 py-1.5">
                          <input className={field} list="bill-items" placeholder="Search code or name" value={l.itemText ?? (l.itemId ? `${l.itemCode} · ${l.itemName}` : "")}
                            onChange={(e) => pickItem(l.key, e.target.value)} aria-label={`Item line ${i + 1}`} />
                          {l.itemId && l.subQty > 0 ? <div className="mt-0.5 text-xs text-slate-500">1 {l.purchaseUnit || "pack"} = {l.subQty} {l.baseUnit || "pcs"} · stock +{formatMoney(r.baseQty || 0, 3)} {l.baseUnit || "pcs"}</div> : null}
                        </td>
                        <td className="px-2 py-1.5"><input className={num} inputMode="decimal" value={l.qty} onChange={(e) => setLine(l.key, { qty: e.target.value })} aria-label={`Qty line ${i + 1}`} placeholder={unit} /></td>
                        <td className="px-2 py-1.5">{l.subQty > 0 ? <input className={num} inputMode="decimal" value={l.subUnitQty} onChange={(e) => setLine(l.key, { subUnitQty: e.target.value })} aria-label={`Loose pcs line ${i + 1}`} /> : null}</td>
                        <td className="px-2 py-1.5"><input className={num} inputMode="decimal" value={l.unitRate} onChange={(e) => setLine(l.key, { unitRate: e.target.value })} aria-label={`Rate line ${i + 1}`} placeholder={`per ${unit || "unit"}`} /></td>
                        {tax.type !== "NONE" ? <td className="px-2 py-1.5"><input className={num} inputMode="decimal" value={l.taxRate} onChange={(e) => setLine(l.key, { taxRate: e.target.value })} aria-label={`Tax line ${i + 1}`} /></td> : null}
                        <td className="px-2 py-1.5 text-right tabular-nums text-slate-200">{formatMoney(r.total || 0, decimals)}</td>
                        <td className="px-1 text-center"><button type="button" className="text-slate-500 hover:text-rose-300" aria-label={`Remove line ${i + 1}`} onClick={() => setLines((cur) => cur.filter((x) => x.key !== l.key))}>✕</button></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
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

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1 rounded-lg bg-slate-900/60 p-3 text-sm">
                {tax.type !== "NONE" ? (
                  <>
                    <div className="flex justify-between text-slate-300"><span>Without tax</span><span className="tabular-nums">{m(bill.taxable)}</span></div>
                    <div className="flex justify-between text-slate-300"><span>{tax.type}{tax.type === "GST" && tax.gstSplit ? " (CGST + SGST)" : ""}</span><span className="tabular-nums">{m(bill.tax)}</span></div>
                  </>
                ) : null}
                <div className="flex justify-between font-semibold text-slate-100"><span>Bill total</span><span className="tabular-nums">{m(bill.total)}</span></div>
                <label className="mt-1 flex items-center justify-between gap-2 text-xs text-slate-400">Printed total on the bill (check)
                  <input className={`${num} w-32`} inputMode="decimal" value={printed} onChange={(e) => setPrinted(e.target.value)} placeholder="optional" />
                </label>
                {printedNum != null ? (
                  <div className={`text-xs ${printedOk ? "text-emerald-300" : "text-rose-300"}`}>
                    {printedOk ? "✓ Matches the bill" : `Differs by ${m(Math.abs(printedNum - bill.total))} — check qty, rate or tax`}
                  </div>
                ) : null}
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
                    <div className="flex justify-between font-semibold text-amber-300"><span>Due to supplier</span><span className="tabular-nums">{m(bill.total)}</span></div>
                    <div className="text-xs text-slate-500">On credit: pay it from the shop (Pay out → Suppliers) or in Payments &amp; Receipts.</div>
                  </>
                )}
              </div>
            </div>

            {err ? <div className="rounded-lg border border-red-800 bg-red-950/40 px-3 py-2 text-sm text-red-200">{err}</div> : null}
            <div className="flex flex-wrap justify-end gap-2 border-t border-slate-800 pt-3">
              <button type="button" className="rounded-lg border border-slate-700 px-4 py-2 text-slate-200 hover:bg-slate-800" disabled={Boolean(busy)} onClick={saveDraft}>Save draft</button>
              <button type="button" className="rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white hover:bg-blue-500 disabled:opacity-50" disabled={!valid || Boolean(busy)} onClick={() => void confirm()}>
                {busy === "confirm" ? "Saving…" : `Confirm bill · ${m(bill.total)}`}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
