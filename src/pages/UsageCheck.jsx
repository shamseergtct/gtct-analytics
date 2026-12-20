import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { collection, doc, getDoc, getDocs, query, where } from "firebase/firestore";
import { db } from "../firebase";
import { useClient } from "../context/ClientContext";
import { formatMoney, numMoney, resolveCurrencyDecimals } from "../utils/money.js";

/**
 * Usage check: what the POS sales should have used (items sold × recipes, saved at "Day checked")
 * next to what staff entered as usage (typed or counted) — per stock item, for a date range.
 * A big difference means wastage / giveaways / a wrong recipe (staff more) or usage not entered (staff less).
 * Read only — nothing is changed here.
 */

const MAX_DAYS = 31;
const box = "rounded-xl border border-slate-800 bg-slate-950/40 p-3";
const input = "rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100";
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const r4 = (n) => Math.round(n * 10000) / 10000;

function datesBetween(from, to) {
  const out = [];
  const d = new Date(`${from}T12:00:00`);
  const end = new Date(`${to}T12:00:00`);
  while (d <= end && out.length < MAX_DAYS) {
    out.push(ymd(d));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

export default function UsageCheck() {
  const { activeClientId: clientId, activeClientData: client } = useClient();
  const dec = resolveCurrencyDecimals(client);
  const [to, setTo] = useState(() => { const d = new Date(); d.setDate(d.getDate() - 1); return ymd(d); });
  const [from, setFrom] = useState(() => { const d = new Date(); d.setDate(d.getDate() - 7); return ymd(d); });
  const [data, setData] = useState(null);
  const [open, setOpen] = useState("");
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!clientId || !from || !to || from > to) return;
    setLoading(true);
    setErr("");
    try {
      const dates = datesBetween(from, to);
      const [posts, usage, inv] = await Promise.all([
        Promise.all(dates.map((d) => getDoc(doc(db, "pos_usage_posts", `${clientId}_${d}`)).catch(() => null))),
        Promise.all(dates.map((d) => getDocs(query(collection(db, "inventory_movements"), where("clientId", "==", clientId),
          where("businessDate", "==", d), where("source", "==", "STOCK_USAGE"))).catch(() => null))),
        getDocs(query(collection(db, "inventory"), where("clientId", "==", clientId))),
      ]);
      const items = new Map(inv.docs.map((d) => [d.id, d.data()]));
      const rows = new Map();
      const row = (id) => {
        if (!rows.has(id)) rows.set(id, { id, sales: 0, staff: 0, counts: 0, from: new Map() });
        return rows.get(id);
      };
      const notChecked = [];
      const noRecipe = new Map();
      dates.forEach((d, i) => {
        const p = posts[i]?.exists() ? posts[i].data() : null;
        if (!p) { notChecked.push(d); return; }
        for (const [id, q] of Object.entries(p.lines || {})) {
          const r = row(id);
          r.sales = r4(r.sales + numMoney(q));
          for (const f of p.from?.[id] || []) r.from.set(f.name, (r.from.get(f.name) || 0) + numMoney(f.qty));
        }
        for (const n of p.noRecipeTop || []) noRecipe.set(n.name, (noRecipe.get(n.name) || 0) + numMoney(n.qty));
      });
      for (const snap of usage) {
        for (const d of snap?.docs || []) {
          const m = d.data() || {};
          if (!m.itemId) continue;
          const r = row(m.itemId);
          r.staff = r4(r.staff + numMoney(m.qty));
          if (typeof m.countedQty === "number") r.counts += 1;
        }
      }
      const list = [...rows.values()].filter((r) => items.has(r.id) && (r.sales > 0 || r.staff > 0)).map((r) => {
        const it = items.get(r.id);
        // No recipe uses this item → nothing to compare (oil, tissue…): shown, but not in the difference.
        const covered = r.sales > 0;
        const diff = covered ? r4(r.staff - r.sales) : 0;
        const pct = covered ? Math.round((diff / r.sales) * 100) : null;
        return { ...r, name: it.itemName || it.itemCode, code: it.itemCode || "", unit: it.baseUnit || "pcs", covered, diff, pct,
          value: diff * numMoney(it.cost), flag: covered && Math.abs(pct) > 10 };
      }).sort((a, b) => Number(b.covered) - Number(a.covered) || Math.abs(b.value) - Math.abs(a.value) || a.name.localeCompare(b.name));
      setData({ dates, list, notChecked, noRecipe: [...noRecipe.entries()].sort((a, b) => b[1] - a[1]) });
    } catch (e) {
      setErr(e?.message || "Could not load.");
    } finally {
      setLoading(false);
    }
  }, [clientId, from, to]);

  useEffect(() => { load(); }, [load]);

  const totals = useMemo(() => {
    const l = data?.list || [];
    return { more: l.filter((r) => r.value > 0).reduce((n, r) => n + r.value, 0), less: l.filter((r) => r.value < 0).reduce((n, r) => n + r.value, 0) };
  }, [data]);

  if (!clientId) return <div className="p-4 text-slate-300">Choose a shop first.</div>;
  const f = (n) => formatMoney(n, 3).replace(/\.?0+$/, "") || "0";

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-3 text-slate-100">
      <div>
        <h1 className="text-xl font-bold">Usage check · {client?.name}</h1>
        <p className="mt-1 text-sm text-slate-400">
          What the POS sales should have used (items sold × recipes) next to what staff entered as usage. Nothing is changed here.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="flex items-center gap-1">From <input aria-label="From" type="date" className={input} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="flex items-center gap-1">To <input aria-label="To" type="date" className={input} value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <span className="text-xs text-slate-500">Up to {MAX_DAYS} days</span>
      </div>
      {err ? <div className="rounded-lg bg-rose-900/40 px-3 py-2 text-sm text-rose-200">{err}</div> : null}
      {loading ? <div className="text-sm text-slate-400">Loading…</div> : null}

      {data && !loading ? (
        <>
          {data.notChecked.length ? (
            <div className="rounded-lg border border-amber-800/60 bg-amber-950/20 px-3 py-2 text-sm text-amber-100">
              Not checked yet (no &quot;Day checked&quot;): {data.notChecked.join(", ")}. Sales for these days are not in the figures.
            </div>
          ) : null}
          <div className="grid gap-2 text-sm sm:grid-cols-2">
            <div className={box}>Staff used more than sales: <b className="text-rose-300">{formatMoney(totals.more, dec)}</b></div>
            <div className={box}>Staff used less than sales: <b className="text-sky-300">{formatMoney(-totals.less, dec)}</b></div>
          </div>
          <div className="overflow-x-auto rounded-xl border border-slate-800">
            <table className="min-w-[640px] w-full text-sm">
              <thead className="bg-slate-900 text-left text-xs uppercase text-slate-400">
                <tr><th className="px-3 py-2">Item</th><th className="px-3 py-2 text-right">Sales say</th><th className="px-3 py-2 text-right">Staff entered</th><th className="px-3 py-2 text-right">Difference</th><th className="px-3 py-2 text-right">Value</th></tr>
              </thead>
              <tbody>
                {data.list.map((r) => (
                  <Fragment key={r.id}>
                    <tr className={`cursor-pointer border-t border-slate-800 ${r.flag ? "bg-amber-950/20" : ""}`} onClick={() => setOpen(open === r.id ? "" : r.id)}>
                      <td className="px-3 py-2">{r.name}<span className="text-xs text-slate-500"> · {r.unit}{r.counts ? ` · ${r.counts} count${r.counts === 1 ? "" : "s"}` : ""}</span></td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.sales ? f(r.sales) : "—"}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{f(r.staff)}</td>
                      <td className={`px-3 py-2 text-right tabular-nums ${r.flag ? (r.diff > 0 ? "text-rose-300" : "text-sky-300") : ""}`}>
                        {r.covered ? <>{r.diff > 0 ? "+" : ""}{f(r.diff)} ({r.pct > 0 ? "+" : ""}{r.pct}%){r.flag ? " ⚠" : ""}</> : <span className="text-xs text-slate-500">no recipe</span>}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.covered ? formatMoney(r.value, dec) : "—"}</td>
                    </tr>
                    {open === r.id ? (
                      <tr className="border-t border-slate-900 bg-slate-950">
                        <td colSpan={5} className="px-3 py-2 text-xs text-slate-400">
                          {r.from.size ? `Used by: ${[...r.from.entries()].sort((a, b) => b[1] - a[1]).map(([n, q]) => `${n} × ${f(q)}`).join(", ")}` : "No recipe uses this item — only staff usage."}
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                ))}
                {!data.list.length ? <tr><td colSpan={5} className="px-3 py-4 text-center text-slate-400">No usage in these days.</td></tr> : null}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-500">
            ⚠ more than 10% apart. Staff more than sales: wastage, giveaways, or a recipe that is too small. Staff less: usage not entered yet, or a recipe that is too big.
          </p>
          {data.noRecipe.length ? (
            <div className={box}>
              <div className="text-sm font-semibold">Sold items without a recipe (not in the check)</div>
              <p className="mt-1 text-xs text-slate-400">{data.noRecipe.slice(0, 20).map(([n, q]) => `${n} × ${f(q)}`).join(" · ")}</p>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
