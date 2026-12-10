// Super Admin → POS licences → a shop: its weekly encrypted POS backups (last 4).
// Only the owner's private key (USB) can open them: node scripts/backup-decrypt.mjs
import { useEffect, useState } from "react";
import { collection, getDocs, query, where } from "firebase/firestore";
import { getBytes, ref as storageRef } from "firebase/storage";
import { db, storage } from "../../firebase";

export default function PosBackups({ clientId }) {
  const [loaded, setLoaded] = useState({ clientId: "", rows: [], error: "" });
  const [busy, setBusy] = useState("");

  useEffect(() => {
    if (!clientId) return undefined;
    let alive = true;
    getDocs(query(collection(db, "pos_backups"), where("clientId", "==", clientId)))
      .then((snap) => {
        if (alive) setLoaded({ clientId, error: "", rows: snap.docs.map((d) => d.data()).sort((a, b) => String(b.week).localeCompare(String(a.week))) });
      })
      .catch((err) => { if (alive) setLoaded({ clientId, rows: [], error: err?.message || "Could not load backups." }); });
    return () => { alive = false; };
  }, [clientId]);

  async function download(row) {
    setBusy(row.week);
    try {
      const bytes = await getBytes(storageRef(storage, row.path));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `${clientId}-${row.week}.gtctbk`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
    } catch (err) {
      window.alert(err?.message || "Download failed.");
    } finally {
      setBusy("");
    }
  }

  const rows = loaded.clientId === clientId ? loaded.rows : [];
  const error = loaded.clientId === clientId ? loaded.error : "";
  return (
    <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2">
      <div className="font-semibold">🔒 Weekly POS backups</div>
      <p className="text-xs opacity-70">Encrypted. Open with your private key (USB): <code>node scripts/backup-decrypt.mjs file.gtctbk key.pem</code>, then Import on the new PC.</p>
      {error ? <p className="text-sm text-red-300">{error}</p> : null}
      {!rows.length && !error ? <p className="text-sm opacity-70">No backup received yet.</p> : null}
      {rows.map((r) => (
        <div key={r.week} className="flex items-center justify-between gap-3 border-t border-slate-800 pt-2 text-sm">
          <span>{r.week} · {(Number(r.bytes || 0) / 1048576).toFixed(1)} MB · {r.receivedAt ? new Date(r.receivedAt).toLocaleString([], { hour12: false }) : ""}{r.keyId ? ` · key ${r.keyId}` : ""}</span>
          <button type="button" className="rounded-lg border border-slate-700 px-3 py-1 hover:bg-slate-800 disabled:opacity-50"
            disabled={busy === r.week} onClick={() => void download(r)}>{busy === r.week ? "…" : "⬇ Download"}</button>
        </div>
      ))}
    </div>
  );
}
