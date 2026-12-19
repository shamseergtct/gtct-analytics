import { useRef, useState } from "react";
import { collection, doc, serverTimestamp, writeBatch } from "firebase/firestore";
import { db } from "../../firebase";
import { formatMoney } from "../../utils/money.js";
import { SIMPLE_EXAMPLE, exportSimpleCsv, itemsNotInSheet, parseSimpleSheet, planSimpleImport } from "../../utils/inventorySimple.js";
import { claimItemNos, repairItemNos } from "../../utils/inventoryItemNo.js";

const BATCH = 400;
const show = (v, kind) => (v === undefined || v === null || v === "" ? "—"
  : kind === "money" || kind === "qty" || kind === "qtyMin1" ? formatMoney(v) : kind === "bool" ? (v ? "yes" : "no") : String(v));

/**
 * Add / edit inventory items with a simple sheet (Code, Name, Unit, Cost, Price, Opening stock).
 * Paste from Excel or choose a file → preview (new / update / no change, with problems) → Save changes.
 * Matched by Code; blank cells keep what is there; opening stock only for new items.
 */
export default function SimpleImportModal({ clientId, shopName, user, displayName, activeShift, onClose, onDone, onExport, onFullExport }) {
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  // Replace the list: items that are not in the file become inactive (kept with their history).
  const [retireOthers, setRetireOthers] = useState(false);
  const fileRef = useRef(null);

  async function check(sheetText) {
    setErr("");
    setPreview(null);
    const parsed = parseSimpleSheet(sheetText);
    if (!parsed.rows.length) { setPreview({ plan: [], errors: parsed.errors }); return; }
    setBusy("check");
    try {
      // Fresh list from the database (also repairs missing / repeated Item IDs).
      const { items, fixed } = await repairItemNos(clientId, user?.uid || null);
      const { plan, errors } = planSimpleImport(parsed.rows, items);
      setPreview({ plan, errors: [...parsed.errors, ...errors], fixed, retire: itemsNotInSheet(parsed.rows, items) });
    } catch (e) {
      setErr(e?.message || "Could not check the sheet.");
    } finally {
      setBusy("");
    }
  }

  async function onFile(e) {
    const f = e.target.files?.[0];
    if (!f) return;
    if (/\.(xlsx|xls|numbers)$/i.test(f.name)) {
      setErr("Save the sheet as CSV first (Excel: File → Save As → CSV), or copy the cells and paste them in the box.");
      return;
    }
    setFileName(f.name);
    const t = await f.text();
    setText(t);
    await check(t);
  }

  async function save() {
    if (!preview) return;
    setBusy("save");
    setErr("");
    try {
      // Plan again against a fresh list, so nothing changed meanwhile is overwritten blindly.
      const parsed = parseSimpleSheet(text);
      const { items } = await repairItemNos(clientId, user?.uid || null);
      const { plan, errors: planErrors } = planSimpleImport(parsed.rows, items);
      const updates = plan.filter((p) => p.kind === "update");
      const news = plan.filter((p) => p.kind === "new");
      const retire = retireOthers && !parsed.errors.length && !planErrors.length ? itemsNotInSheet(parsed.rows, items) : [];
      if (retire.length && !window.confirm(`${retire.length} item${retire.length === 1 ? "" : "s"} not in this file will become inactive. Their history and stock are kept. Continue?`)) {
        setBusy("");
        return;
      }
      const nos = news.length ? await claimItemNos(clientId, news.length, items) : [];
      const uid = user?.uid || null;
      let batch = writeBatch(db);
      let ops = 0;
      const flush = async () => { if (ops) { await batch.commit(); batch = writeBatch(db); ops = 0; } };
      for (const p of updates) {
        batch.update(doc(db, "inventory", p.item.id), { ...p.patch, updatedAt: serverTimestamp(), updatedBy: uid });
        ops += 1;
        if (ops >= BATCH) await flush();
      }
      for (const item of retire) {
        batch.update(doc(db, "inventory", item.id), { isActive: false, updatedAt: serverTimestamp(), updatedBy: uid });
        ops += 1;
        if (ops >= BATCH) await flush();
      }
      const created = [];
      const nowMs = Date.now();
      news.forEach((p, i) => {
        const ref = doc(collection(db, "inventory"));
        batch.set(ref, {
          clientId,
          category: "COMMODITY",
          baseUnit: "pcs",
          cost: 0,
          sellingPrice: 0,
          isActive: true,
          directSale: false,
          ...p.patch,
          itemCode: p.code,
          itemName: p.name,
          itemNo: nos[i],
          imageUrl: "",
          imagePath: "",
          imageName: "",
          imageStatus: "NONE",
          currentStock: 0,
          createdAt: serverTimestamp(),
          createdAtMs: nowMs + i,
          createdBy: uid,
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        });
        created.push({ ref, p });
        ops += 1;
      });
      await flush();
      // Opening stock of new items: same as Item Entry (stock receiving movement).
      let stocked = 0;
      for (const { ref, p } of created) {
        if (!(p.openingStock > 0)) continue;
        const ts = Date.now();
        batch.update(ref, { currentStock: p.openingStock, updatedAt: serverTimestamp(), updatedBy: uid });
        batch.set(doc(collection(db, "inventory_movements")), {
          clientId, itemId: ref.id, itemCode: p.code, itemName: p.name,
          type: "IN", qty: p.openingStock, oldStock: 0, totalStock: p.openingStock,
          source: "STOCK_RECEIVING", reason: "NEW_STOCK",
          shiftId: activeShift?.status === "OPEN" ? activeShift.id : "",
          userId: uid || "", userName: displayName || "", createdBy: uid,
          date: new Date(ts), dateMs: ts, createdAt: serverTimestamp(),
        });
        ops += 2;
        stocked += 1;
        if (ops >= BATCH) await flush();
      }
      await flush();
      onDone?.(`Saved: ${news.length} new, ${updates.length} updated${retire.length ? `, ${retire.length} made inactive` : ""}${stocked ? `, opening stock for ${stocked}` : ""}.`);
      onClose();
    } catch (e) {
      setErr(e?.message || "Not saved. Nothing or only part may have changed — check the items and try again.");
    } finally {
      setBusy("");
    }
  }

  const plan = preview?.plan || [];
  const counts = { new: plan.filter((p) => p.kind === "new").length, update: plan.filter((p) => p.kind === "update").length, same: plan.filter((p) => p.kind === "same").length };
  // Not with problems in the sheet: a row with a problem would otherwise make its item inactive.
  const retireList = retireOthers && preview && !preview.errors.length ? preview.retire || [] : [];
  const retireStock = retireList.filter((x) => Number(x.currentStock) > 0).length;
  const toSave = counts.new + counts.update + retireList.length;
  const btn = "rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70" onClick={busy ? undefined : onClose} />
      <div className="relative flex max-h-[92vh] w-full max-w-3xl flex-col rounded-2xl border border-slate-800 bg-slate-950 shadow-xl" role="dialog" aria-label="Add or edit items">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div>
            <div className="font-semibold text-slate-100">Add or edit items</div>
            <div className="mt-0.5 text-xs text-slate-400">Shop: <span className="text-slate-200">{shopName || "—"}</span></div>
          </div>
          <button type="button" onClick={onClose} disabled={Boolean(busy)} className="text-slate-400 hover:text-slate-200" aria-label="Close">✕</button>
        </div>

        <div className="space-y-4 overflow-auto px-5 py-4">
          <p className="text-sm text-slate-300">
            Only <b>Code</b> and <b>Name</b> are needed. Columns: <span className="text-slate-100">Code, Name, Unit, Cost, Price, Opening stock</span>.
            A code already in the shop <b>updates</b> that item; a new code <b>adds</b> an item. A blank cell keeps what is there.
            Opening stock is used for new items only.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btn} onClick={() => exportSimpleCsv({ items: [], shopName: `${shopName || "shop"}_template` })}>Empty sheet</button>
            {onExport ? <button type="button" className={btn} onClick={onExport}>Export items to edit</button> : null}
            {onFullExport ? <button type="button" className={btn} onClick={onFullExport}>Full export (all columns)</button> : null}
          </div>

          <div>
            <label htmlFor="inv-paste" className="text-sm text-slate-300">Paste from Excel (select the cells with the header row, copy, paste here)</label>
            <textarea id="inv-paste" value={text} onChange={(e) => { setText(e.target.value); setPreview(null); setFileName(""); }} rows={6}
              placeholder={SIMPLE_EXAMPLE}
              className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2 font-mono text-xs text-slate-200 placeholder:text-slate-600 focus:border-blue-500 focus:outline-none" />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button type="button" className="rounded-lg bg-slate-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-600 disabled:opacity-50"
                disabled={!text.trim() || Boolean(busy)} onClick={() => void check(text)}>{busy === "check" ? "Checking…" : "Check"}</button>
              <span className="text-xs text-slate-500">or</span>
              <button type="button" className={btn} onClick={() => fileRef.current?.click()} disabled={Boolean(busy)}>Choose CSV file</button>
              <input ref={fileRef} type="file" accept=".csv,.txt,text/csv,text/plain" className="hidden" onChange={(e) => void onFile(e)} />
              {fileName ? <span className="text-xs text-slate-400">{fileName}</span> : null}
            </div>
          </div>

          <label className="flex items-start gap-2 rounded-lg border border-slate-800 bg-slate-900/40 px-3 py-2 text-sm text-slate-200">
            <input type="checkbox" className="mt-1" checked={retireOthers} onChange={(e) => setRetireOthers(e.target.checked)} disabled={Boolean(busy)} />
            <span>
              Replace the list: make all items that are <b>not in this file</b> inactive
              <span className="block text-xs text-slate-400">They are not deleted — their history, stock and links stay. Use this to change to a new item list.</span>
            </span>
          </label>

          {preview ? (
            <div className="rounded-lg border border-slate-800 bg-slate-900/50 text-sm">
              <div className="flex flex-wrap gap-3 border-b border-slate-800 px-3 py-2 text-slate-300">
                <span>New: <b className="text-emerald-300">{counts.new}</b></span>
                <span>Update: <b className="text-sky-300">{counts.update}</b></span>
                <span>No change: <b className="text-slate-400">{counts.same}</b></span>
                {retireList.length ? <span>Made inactive: <b className="text-rose-300">{retireList.length}</b></span> : null}
                {preview.errors.length ? <span>Problems: <b className="text-amber-300">{preview.errors.length}</b> (not saved)</span> : null}
              </div>
              {retireOthers && preview.errors.length ? (
                <p className="border-b border-slate-800 px-3 py-2 text-xs text-amber-200">Fix the problems first — no item is made inactive while the file has problems.</p>
              ) : null}
              {retireList.length ? (
                <details className="border-b border-slate-800 px-3 py-2 text-xs text-slate-300">
                  <summary className="cursor-pointer text-rose-200">
                    {retireList.length} item{retireList.length === 1 ? "" : "s"} not in this file will become inactive
                    {retireStock ? ` · ${retireStock} still ${retireStock === 1 ? "has" : "have"} stock` : ""} — see the list
                  </summary>
                  <p className="mt-1 max-h-32 overflow-auto">{retireList.map((x) => [x.itemCode, x.itemName].filter(Boolean).join(" · ")).join(" · ")}</p>
                </details>
              ) : null}
              {preview.fixed?.length ? (
                <p className="border-b border-slate-800 px-3 py-2 text-xs text-sky-200">
                  Item ID fixed: {preview.fixed.map((f) => `${f.itemName || f.itemCode} ${f.from != null ? `${f.from} → ` : "→ "}${f.to}`).join(", ")}
                </p>
              ) : null}
              {preview.errors.length ? (
                <ul className="max-h-32 list-disc overflow-auto border-b border-slate-800 py-2 pl-8 pr-3 text-xs text-amber-200">
                  {preview.errors.map((m) => <li key={m}>{m}</li>)}
                </ul>
              ) : null}
              <ul className="max-h-72 divide-y divide-slate-800 overflow-auto">
                {plan.filter((p) => p.kind !== "same").map((p) => (
                  <li key={p.line} className="px-3 py-2">
                    <span className={`mr-2 rounded px-1.5 py-0.5 text-xs ${p.kind === "new" ? "bg-emerald-900/50 text-emerald-200" : "bg-sky-900/50 text-sky-200"}`}>
                      {p.kind === "new" ? "New" : "Update"}
                    </span>
                    <span className="text-slate-100">{p.code} · {p.name}</span>
                    {p.kind === "new" ? (
                      <span className="text-xs text-slate-400">
                        {" "}· {p.patch.baseUnit || "pcs"}{p.patch.cost != null ? ` · cost ${formatMoney(p.patch.cost)}` : ""}{p.patch.sellingPrice != null ? ` · price ${formatMoney(p.patch.sellingPrice)}` : ""}
                        {p.openingStock > 0 ? ` · opening stock ${formatMoney(p.openingStock)}` : ""}
                      </span>
                    ) : (
                      <span className="text-xs text-slate-400"> · {p.changes.map((c) => `${c.label} ${show(c.from, c.kind)} → ${show(c.to, c.kind)}`).join(" · ")}</span>
                    )}
                    {p.stockNote ? <div className="text-xs text-amber-300/90">{p.stockNote}</div> : null}
                  </li>
                ))}
                {!toSave ? <li className="px-3 py-2 text-slate-400">Nothing to change.</li> : null}
              </ul>
              {plan.some((p) => p.kind === "same" && p.stockNote) ? (
                <p className="border-t border-slate-800 px-3 py-2 text-xs text-amber-300/90">
                  Some rows have a different stock: opening stock is only for new items — use Stock Update to change stock.
                </p>
              ) : null}
            </div>
          ) : null}

          {err ? <div className="rounded-lg border border-red-800 bg-red-950/40 px-3 py-2 text-sm text-red-200">{err}</div> : null}
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-800 px-5 py-3">
          <button type="button" onClick={onClose} disabled={Boolean(busy)} className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-slate-200 hover:bg-slate-800">Cancel</button>
          <button type="button" onClick={() => void save()} disabled={!toSave || Boolean(busy)}
            className="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-500 disabled:opacity-50">
            {busy === "save" ? "Saving…" : toSave ? `Save changes (${toSave})` : "Save changes"}
          </button>
        </div>
      </div>
    </div>
  );
}
