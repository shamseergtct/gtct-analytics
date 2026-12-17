import { openBill } from "../../utils/billFloat.js";

/**
 * Transfers the shop made (POS Money → Transfer). Posted to Internal Transfers by
 * "Day checked — send to shop"; this list only shows them and their state.
 */
export default function PosTransfers({ clientId, transfers, posted, blockerOf, m }) {
  if (!transfers.length) return null;
  const waiting = posted ? transfers.filter((t) => t.status !== "CANCELLED" && !posted.has(t.id)).length : 0;
  const stateOf = (t) => {
    if (!posted) return ["Checking…", "text-slate-400"];
    if (t.status === "CANCELLED") return [posted.has(t.id) ? "Cancelled in POS after posting — delete it in Internal Transfers" : "Cancelled in POS — not posted", posted.has(t.id) ? "text-rose-300" : "text-slate-400"];
    if (posted.has(t.id)) return ["✓ Posted", "text-emerald-300"];
    const b = blockerOf(t);
    if (b.startsWith("link:")) return [`Link the POS bank “${b.slice(5)}” above`, "text-amber-300"];
    if (b === "no-shift") return ["Open a shift to post", "text-amber-300"];
    if (b === "unknown") return ["This move needs a newer POS — post it by hand in Internal Transfers", "text-amber-300"];
    return ["Posts with “Day checked — send to shop”", "text-sky-300"];
  };
  return (
    <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/40">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3 py-2">
        <span className="text-sm font-semibold text-slate-200">Transfers at the shop</span>
        <span className={`rounded-lg px-2 py-0.5 text-xs ${waiting ? "bg-sky-900/50 text-sky-200" : "bg-emerald-900/50 text-emerald-200"}`}>
          {!posted ? "Checking…" : waiting ? `${waiting} to post` : "All posted"}
        </span>
      </div>
      <ul className="divide-y divide-slate-800">
        {transfers.map((t) => {
          const [text, cls] = stateOf(t);
          return (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <div className="min-w-0">
                <div className={`text-slate-100 ${t.status === "CANCELLED" ? "line-through opacity-70" : ""}`}>
                  #{t.no} · {t.from.label} → {t.to.label} · <span className="font-semibold">{m(t.cents)}</span>
                </div>
                {Array.isArray(t.legs) && t.legs.length === 2 ? (
                  <div className="text-xs text-sky-200">Posted as 2 steps via the drawer: {t.from.label} → Cash, Cash → {t.to.label}</div>
                ) : null}
                <div className="text-xs text-slate-400">
                  {[t.note, t.by ? `by ${t.by}` : "", t.status === "CANCELLED" && t.cancelReason ? `cancelled: ${t.cancelReason}` : ""].filter(Boolean).join(" · ")}
                </div>
                {t.posDocId ? (
                  <button type="button" onClick={() => openBill(`${clientId}_${t.posDocId}`)} className="text-xs text-sky-300 hover:underline">📄 Show the slip</button>
                ) : null}
              </div>
              <span className={`text-xs ${cls}`}>{text}</span>
            </li>
          );
        })}
      </ul>
      <p className="border-t border-slate-800 px-3 py-2 text-xs text-slate-400">
        Posted once to Internal Transfers when the day is sent back to the shop. Moves with drawer or locker cash use the open shift; bank ↔ bank and bank ↔ petty keep the POS date.
      </p>
    </div>
  );
}
