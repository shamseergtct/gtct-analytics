import { useCallback, useEffect, useMemo, useState } from "react";
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, where } from "firebase/firestore";
import { db } from "../firebase";
import { useAuth } from "../context/AuthContext";
import { useClient } from "../context/ClientContext";

/**
 * Recipes for POS menu items: which stock items one sale uses (e.g. Beef Burger Saudi = 1 pcs patty,
 * 1 pcs bun, 0.03 kg mayonnaise). At "Day checked" the items sold that day × these recipes give what
 * the sales should have used — compared with the usage staff enter (stock is changed only by staff
 * usage, never by recipes). The list shows what the POS sold in the last 30 days.
 */

const DAYS = 30;
const box = "rounded-xl border border-slate-800 bg-slate-950/40 p-3";
const input = "rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100";
const btn = "rounded-lg bg-sky-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-sky-500 disabled:opacity-50";
const btn2 = "rounded-lg border border-slate-600 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50";
const keyOf = (itemId, variantId) => `${itemId}|${variantId || ""}`;
const docIdOf = (clientId, itemId, variantId) => `${clientId}_${itemId}_${variantId || "-"}`;
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const num = (v) => {
  const n = Number(String(v ?? "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : NaN;
};

export default function PosRecipes() {
  const { user } = useAuth();
  const { activeClientId: clientId, activeClientData: client } = useClient();
  const [sold, setSold] = useState([]);
  const [recipes, setRecipes] = useState(new Map());
  const [stock, setStock] = useState([]);
  const [filter, setFilter] = useState("missing");
  const [search, setSearch] = useState("");
  const [edit, setEdit] = useState(null);
  const [msg, setMsg] = useState({ ok: true, text: "" });
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!clientId) return;
    setLoading(true);
    try {
      // Items sold: the last 30 day files (read by id, no index needed).
      const days = [];
      for (let i = 0; i < DAYS; i += 1) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        days.push(ymd(d));
      }
      const snaps = await Promise.all(days.map((day) => getDoc(doc(db, "pos_day_summaries", `${clientId}_${day}`)).catch(() => null)));
      const agg = new Map();
      for (const snap of snaps) {
        const list = snap?.exists() ? snap.data()?.summary?.itemsSold : null;
        if (!Array.isArray(list)) continue;
        for (const it of list) {
          const k = keyOf(it.itemId, it.variantId);
          const row = agg.get(k) || { key: k, itemId: it.itemId, variantId: it.variantId || "", name: it.name, category: it.category || "", qty: 0 };
          row.qty += Number(it.qty || 0);
          agg.set(k, row);
        }
      }
      const [rs, inv] = await Promise.all([
        getDocs(query(collection(db, "pos_recipes"), where("clientId", "==", clientId))),
        getDocs(query(collection(db, "inventory"), where("clientId", "==", clientId))),
      ]);
      const rmap = new Map(rs.docs.map((d) => [d.data().key, { id: d.id, ...d.data() }]));
      // Items with a recipe but not sold lately stay on the list.
      for (const r of rmap.values()) {
        if (!agg.has(r.key)) agg.set(r.key, { key: r.key, itemId: r.itemId, variantId: r.variantKey === "-" ? "" : r.variantKey, name: r.posName, category: r.category || "", qty: 0 });
      }
      setSold([...agg.values()].sort((a, b) => b.qty - a.qty || String(a.name).localeCompare(String(b.name))));
      setRecipes(rmap);
      setStock(inv.docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => x.isActive !== false)
        .sort((a, b) => String(a.itemName).localeCompare(String(b.itemName))));
    } catch (err) {
      setMsg({ ok: false, text: err?.message || "Could not load." });
    } finally {
      setLoading(false);
    }
  }, [clientId]);

  useEffect(() => { load(); }, [load]);

  const stockById = useMemo(() => new Map(stock.map((x) => [x.id, x])), [stock]);
  const stockLabel = (x) => [x.itemCode, x.itemName].filter(Boolean).join(" · ");
  const byLabel = useMemo(() => new Map(stock.map((x) => [stockLabel(x).toLowerCase(), x])), [stock]);

  const rows = sold.filter((r) => {
    const has = recipes.get(r.key)?.lines?.length;
    if (filter === "missing" && has) return false;
    if (filter === "done" && !has) return false;
    return !search.trim() || String(r.name).toLowerCase().includes(search.trim().toLowerCase());
  });
  const missing = sold.filter((r) => !recipes.get(r.key)?.lines?.length).length;

  function startEdit(r) {
    const rec = recipes.get(r.key);
    setEdit({ row: r, lines: (rec?.lines || []).map((l) => ({ text: stockById.get(l.itemId) ? stockLabel(stockById.get(l.itemId)) : `${l.itemCode} · ${l.itemName}`, itemId: l.itemId, qty: String(l.qty) })) });
    if (!rec?.lines?.length) setEdit((e) => ({ ...e, lines: [{ text: "", itemId: "", qty: "" }] }));
  }

  async function save() {
    setBusy(true);
    setMsg({ ok: true, text: "" });
    try {
      const lines = [];
      for (const l of edit.lines) {
        if (!l.text.trim() && !l.qty) continue;
        const item = stockById.get(l.itemId) || byLabel.get(l.text.trim().toLowerCase());
        if (!item) throw new Error(`"${l.text}" is not a stock item. Choose it from the list.`);
        const q = num(l.qty);
        if (!(q > 0)) throw new Error(`Enter how much of ${item.itemName} one sale uses.`);
        if (lines.some((x) => x.itemId === item.id)) throw new Error(`${item.itemName} is in the recipe twice.`);
        lines.push({ itemId: item.id, itemCode: String(item.itemCode || ""), itemName: String(item.itemName || ""), unit: String(item.baseUnit || "pcs"), qty: q });
      }
      const r = edit.row;
      const id = docIdOf(clientId, r.itemId, r.variantId);
      if (!lines.length) {
        if (recipes.get(r.key)) await deleteDoc(doc(db, "pos_recipes", id));
      } else {
        await setDoc(doc(db, "pos_recipes", id), {
          clientId, key: r.key, itemId: r.itemId, variantKey: r.variantId || "-", posName: String(r.name || "").slice(0, 120),
          category: String(r.category || "").slice(0, 60), lines, updatedAtMs: Date.now(), updatedBy: user?.uid || "",
        });
      }
      setEdit(null);
      setMsg({ ok: true, text: lines.length ? `Recipe saved for ${r.name}. It counts from the next "Day checked".` : `Recipe removed for ${r.name}.` });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err?.message || "Not saved." });
    } finally {
      setBusy(false);
    }
  }

  if (!clientId) return <div className="p-4 text-slate-300">Choose a shop first.</div>;

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-3 text-slate-100">
      <div>
        <h1 className="text-xl font-bold">Recipes · {client?.name}</h1>
        <p className="mt-1 text-sm text-slate-400">
          What one sale of each POS item uses from stock. At &quot;Day checked&quot;, the items sold × these recipes show what should have been used, next to the usage staff entered. Stock itself changes only by staff usage.
        </p>
      </div>
      {msg.text ? <div className={`rounded-lg px-3 py-2 text-sm ${msg.ok ? "bg-emerald-900/40 text-emerald-200" : "bg-rose-900/40 text-rose-200"}`}>{msg.text}</div> : null}

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {[["missing", `No recipe (${missing})`], ["done", "With recipe"], ["all", "All"]].map(([k, l]) => (
          <button key={k} type="button" onClick={() => setFilter(k)}
            className={`rounded-lg border px-3 py-1.5 ${filter === k ? "border-sky-500 bg-sky-900/40 text-sky-100" : "border-slate-700 text-slate-300"}`}>{l}</button>
        ))}
        <input aria-label="Search POS items" className={`${input} ml-auto w-56`} placeholder="Search…" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>

      {loading ? <div className="text-sm text-slate-400">Loading…</div> : null}
      {!loading && !sold.length ? (
        <div className={box}><p className="text-sm text-slate-300">No items sold in the last {DAYS} days yet. Items appear here once the POS sends a day (POS 0.1.49 or newer).</p></div>
      ) : null}

      <datalist id="stock-items">{stock.map((x) => <option key={x.id} value={stockLabel(x)} />)}</datalist>

      <ul className="space-y-2">
        {rows.map((r) => {
          const rec = recipes.get(r.key);
          const editing = edit?.row.key === r.key;
          return (
            <li key={r.key} className={box}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-semibold">{r.name}</div>
                  <div className="text-xs text-slate-400">{r.category ? `${r.category} · ` : ""}{r.qty ? `sold ${r.qty} in ${DAYS} days` : "not sold lately"}</div>
                  <div className="mt-1 text-xs text-slate-300">
                    {rec?.lines?.length
                      ? rec.lines.map((l) => `${l.qty} ${l.unit} ${l.itemName}`).join(" + ")
                      : <span className="text-amber-300">No recipe — not in the usage report</span>}
                  </div>
                </div>
                {!editing ? <button type="button" className={btn2} onClick={() => startEdit(r)}>{rec ? "Change" : "Add recipe"}</button> : null}
              </div>
              {editing ? (
                <div className="mt-3 space-y-2 text-sm">
                  <p className="text-xs text-slate-400">One sale of {r.name} uses:</p>
                  {edit.lines.map((l, i) => {
                    const item = stockById.get(l.itemId) || byLabel.get(l.text.trim().toLowerCase());
                    return (
                      <div key={i} className="flex flex-wrap items-center gap-2">
                        <input aria-label={`Ingredient ${i + 1}`} list="stock-items" className={`${input} min-w-0 flex-1`} placeholder="Stock item (type to search)"
                          value={l.text} onChange={(e) => {
                            const t = e.target.value;
                            const hit = byLabel.get(t.trim().toLowerCase());
                            setEdit({ ...edit, lines: edit.lines.map((x, j) => (j === i ? { ...x, text: t, itemId: hit?.id || "" } : x)) });
                          }} />
                        <input aria-label={`Quantity ${i + 1}`} className={`${input} w-24`} inputMode="decimal" placeholder="Qty" value={l.qty}
                          onChange={(e) => setEdit({ ...edit, lines: edit.lines.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)) })} />
                        <span className="w-10 text-xs text-slate-400">{item?.baseUnit || ""}</span>
                        <button type="button" className="text-xs text-rose-300" onClick={() => setEdit({ ...edit, lines: edit.lines.filter((_, j) => j !== i) })}>Remove</button>
                      </div>
                    );
                  })}
                  <button type="button" className="text-xs text-sky-300" onClick={() => setEdit({ ...edit, lines: [...edit.lines, { text: "", itemId: "", qty: "" }] })}>+ Another ingredient</button>
                  <div className="flex gap-2">
                    <button type="button" className={btn} disabled={busy} onClick={save}>Save recipe</button>
                    <button type="button" className={btn2} onClick={() => setEdit(null)}>Cancel</button>
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
