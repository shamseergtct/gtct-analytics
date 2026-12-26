import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useClient } from "../context/ClientContext";
import {
  DOC_TYPES, STATUS_LABEL, askQuestion, deleteWaitingDoc, docTypeLabel, isOfficeRole, listOpenDocs,
  listOpenDocsAllShops, listShopDocs, markDoc, pageUrl, replyQuestion, sendClientDocument,
} from "../utils/clientDocs.js";
import { downloadDocPdf } from "../utils/docPdf.js";
import { openBill } from "../utils/billFloat.js";
import PurchaseBillModal from "../components/purchase/PurchaseBillModal.jsx";

const fmtDate = (ms) => (ms ? new Date(ms).toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");
const statusClass = {
  WAITING: "bg-amber-900/50 text-amber-200",
  QUERY: "bg-sky-900/50 text-sky-200",
  ENTERED: "bg-emerald-900/50 text-emerald-200",
  NOT_NEEDED: "bg-slate-800 text-slate-300",
};

/** Documents: clients scan / attach bills; the office works through them. */
export default function Documents() {
  const { user, role, isSuperAdmin, displayName } = useAuth();
  const { activeClientId, activeClientData, clients, setActiveClient } = useClient();
  const office = isOfficeRole(role);
  const nav = useNavigate();

  // ---- send ----
  const [files, setFiles] = useState([]);
  const [type, setType] = useState("PURCHASE");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState("");
  const [sendMsg, setSendMsg] = useState({ ok: false, text: "" });
  const scanRef = useRef(null);
  const fileRef = useRef(null);
  const previews = useMemo(() => files.map((f) => (f.type.startsWith("image/") ? URL.createObjectURL(f) : "")), [files]);
  useEffect(() => () => previews.forEach((u) => u && URL.revokeObjectURL(u)), [previews]);

  // ---- lists ----
  const [scope, setScope] = useState("shop"); // office: "shop" | "all"
  const [tab, setTab] = useState(office ? "open" : "recent");
  const [reload, setReload] = useState(0);
  const [listFor, setListFor] = useState({ key: "", rows: [], error: "" });
  const shopIds = (clients || []).map((c) => c.id).join(",");
  const listKey = `${activeClientId}|${scope}|${tab}|${reload}`;
  useEffect(() => {
    if (!activeClientId) return undefined;
    let alive = true;
    const run = async () => {
      if (office && scope === "all" && tab === "open") {
        return listOpenDocsAllShops(shopIds ? shopIds.split(",") : [], isSuperAdmin);
      }
      if (tab === "open") return listOpenDocs(activeClientId);
      return listShopDocs(activeClientId);
    };
    run()
      .then((rows) => { if (alive) setListFor({ key: listKey, rows: rows.sort((a, b) => b.createdAt - a.createdAt), error: "" }); })
      .catch((err) => { if (alive) setListFor({ key: listKey, rows: [], error: err?.message || "Could not load documents." }); });
    return () => { alive = false; };
  }, [listKey, activeClientId, office, scope, tab, shopIds, isSuperAdmin]);
  const loading = listFor.key !== listKey;
  const rows = loading ? [] : listFor.rows;

  // ---- viewer ----
  const [open, setOpen] = useState(null);
  const [billDoc, setBillDoc] = useState(null);
  const [urlsFor, setUrlsFor] = useState({ id: "", urls: [] });
  const [question, setQuestion] = useState("");
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [actMsg, setActMsg] = useState("");
  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    Promise.all((open.pages || []).map((p) => pageUrl(p.path).catch(() => "")))
      .then((urls) => { if (alive) setUrlsFor({ id: open.id, urls }); });
    return () => { alive = false; };
  }, [open]);
  const urls = open && urlsFor.id === open.id ? urlsFor.urls : [];

  function addFiles(list) {
    const next = [...files, ...Array.from(list || [])].slice(0, 20);
    setFiles(next);
    setSendMsg({ ok: false, text: "" });
  }

  async function send() {
    if (!files.length) {
      setSendMsg({ ok: false, text: "Scan or choose at least one page first." });
      return;
    }
    setSendMsg({ ok: false, text: "" });
    try {
      await sendClientDocument({
        clientId: activeClientId, clientName: activeClientData?.name || "", type, note, files, user,
        userName: displayName, onProgress: (i, n) => setSending(`Uploading ${i} of ${n}…`),
      });
      setFiles([]);
      setNote("");
      setSendMsg({ ok: true, text: "Sent to the office." });
      setReload((n) => n + 1);
    } catch (err) {
      setSendMsg({ ok: false, text: err?.message || "Could not send." });
    } finally {
      setSending("");
    }
  }

  async function act(fn, done, keepOpen = false) {
    setBusy(true);
    setActMsg("");
    try {
      await fn();
      if (keepOpen) return;
      setOpen(null);
      setQuestion("");
      setReply("");
      setReload((n) => n + 1);
      if (done) done();
    } catch (err) {
      setActMsg(err?.message || "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  function enterNow(d) {
    if (d.clientId !== activeClientId) setActiveClient(d.clientId);
    openBill(d.id);
    nav(d.type === "PURCHASE" ? "/purchase-bills" : "/purchases");
  }

  const shopName = (id) => (clients || []).find((c) => c.id === id)?.name || id;
  const openCount = rows.filter((r) => r.status === "WAITING").length;

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-4 text-slate-100">
      <div>
        <h1 className="text-2xl font-bold">Documents</h1>
        <p className="text-sm text-slate-400">{activeClientData?.name || ""}</p>
      </div>

      {/* Send */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/40 p-4">
        <h2 className="font-semibold">Send a document</h2>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <button type="button" onClick={() => scanRef.current?.click()}
            className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-4 text-center font-semibold hover:bg-slate-800">
            📷 Scan
          </button>
          <button type="button" onClick={() => fileRef.current?.click()}
            className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-4 text-center font-semibold hover:bg-slate-800">
            📎 Choose file
          </button>
          <input ref={scanRef} type="file" accept="image/*" capture="environment" hidden
            onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
          <input ref={fileRef} type="file" accept="image/*,application/pdf" multiple hidden
            onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
        </div>
        {files.length ? (
          <div className="mt-3 flex flex-wrap gap-2">
            {files.map((f, i) => (
              <div key={`${f.name}-${i}`} className="relative h-24 w-20 overflow-hidden rounded-lg border border-slate-700 bg-slate-950">
                {previews[i] ? <img src={previews[i]} alt={`Page ${i + 1}`} className="h-full w-full object-cover" />
                  : <div className="flex h-full items-center justify-center p-1 text-center text-xs text-slate-300">📄 {f.name}</div>}
                <button type="button" aria-label={`Remove page ${i + 1}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}
                  className="absolute right-1 top-1 rounded bg-black/70 px-1.5 text-xs">✕</button>
                <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1 text-[10px]">{i + 1}</span>
              </div>
            ))}
            <button type="button" onClick={() => scanRef.current?.click()} aria-label="Add page"
              className="h-24 w-20 rounded-lg border border-dashed border-slate-600 text-2xl text-slate-400">+</button>
          </div>
        ) : null}
        <div className="mt-3 flex flex-wrap gap-2">
          {DOC_TYPES.map((t) => (
            <button key={t.value} type="button" onClick={() => setType(t.value)}
              className={`rounded-lg px-3 py-1.5 text-sm ${type === t.value ? "bg-blue-600 text-white" : "border border-slate-700 text-slate-200"}`}>
              {t.label}
            </button>
          ))}
        </div>
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500}
          placeholder="Note: paid cash, supplier name…"
          className="mt-3 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm" />
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button type="button" disabled={Boolean(sending)} onClick={() => void send()}
            className="rounded-xl bg-blue-600 px-5 py-2 font-semibold text-white hover:bg-blue-500 disabled:opacity-60">
            {sending || "Send to office"}
          </button>
          {sendMsg.text ? <span className={`text-sm ${sendMsg.ok ? "text-emerald-300" : "text-rose-300"}`}>{sendMsg.text}</span> : null}
        </div>
      </section>

      {/* Lists */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/40 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setTab("open")}
              className={`rounded-lg px-3 py-1.5 text-sm ${tab === "open" ? "bg-slate-700 text-white" : "border border-slate-700 text-slate-300"}`}>
              {office ? "Inbox (waiting and questions)" : "Waiting and questions"}
            </button>
            <button type="button" onClick={() => setTab("recent")}
              className={`rounded-lg px-3 py-1.5 text-sm ${tab === "recent" ? "bg-slate-700 text-white" : "border border-slate-700 text-slate-300"}`}>
              All, last 2 months
            </button>
          </div>
          {office && tab === "open" ? (
            <div className="flex gap-1 rounded-lg border border-slate-700 p-1 text-sm">
              <button type="button" onClick={() => setScope("shop")}
                className={`rounded-md px-3 py-1 ${scope === "shop" ? "bg-slate-700 text-white" : "text-slate-300"}`}>This shop</button>
              <button type="button" onClick={() => setScope("all")}
                className={`rounded-md px-3 py-1 ${scope === "all" ? "bg-slate-700 text-white" : "text-slate-300"}`}>All shops</button>
            </div>
          ) : null}
        </div>
        {office && scope === "all" && tab === "open" && rows.length ? (
          <div className="mt-3 flex flex-wrap gap-2 text-xs">
            {[...new Set(rows.map((r) => r.clientId))].map((cid) => (
              <span key={cid} className="rounded-lg bg-slate-800 px-2 py-1 text-slate-200">
                {shopName(cid)} · {rows.filter((r) => r.clientId === cid && r.status === "WAITING").length}
              </span>
            ))}
          </div>
        ) : null}
        {loading ? <p className="mt-3 text-sm text-slate-400">Loading…</p> : null}
        {listFor.error && !loading ? <p className="mt-3 text-sm text-rose-300">{listFor.error}</p> : null}
        {!loading && !rows.length && !listFor.error ? (
          <p className="mt-3 text-sm text-slate-400">{tab === "open" ? "Nothing waiting." : "No documents in the last 2 months."}</p>
        ) : null}
        <ul className="mt-3 divide-y divide-slate-800">
          {rows.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { setOpen(d); setActMsg(""); }}>
                <div className="text-sm text-slate-100">
                  {scope === "all" && tab === "open" ? <b className="font-semibold">{shopName(d.clientId)} · </b> : null}
                  {docTypeLabel(d.type)} · {(d.pages || []).length} page{(d.pages || []).length === 1 ? "" : "s"}
                </div>
                <div className="truncate text-xs text-slate-400">
                  {fmtDate(d.createdAt)}{d.createdByName ? ` · ${d.createdByName}` : ""}{d.note ? ` · “${d.note}”` : ""}
                  {d.status === "QUERY" && d.query?.text ? ` · Question: ${d.query.text}` : ""}
                  {d.status === "ENTERED" && d.done?.amount != null ? ` · ${d.done.amount}` : ""}
                </div>
              </button>
              <span className={`rounded-lg px-2 py-0.5 text-xs ${statusClass[d.status] || ""}`}>{STATUS_LABEL[d.status] || d.status}</span>
            </li>
          ))}
        </ul>
        {office && tab === "open" && !loading ? <p className="mt-2 text-xs text-slate-500">{openCount} waiting</p> : null}
      </section>

      {/* Viewer */}
      {open ? (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-3" role="dialog" aria-modal="true">
          <div className="w-full max-w-3xl rounded-2xl border border-slate-700 bg-slate-950 p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-lg font-semibold">{docTypeLabel(open.type)} · {shopName(open.clientId)}</div>
                <div className="text-xs text-slate-400">{fmtDate(open.createdAt)}{open.createdByName ? ` · ${open.createdByName}` : ""} · {STATUS_LABEL[open.status]}</div>
                {open.note ? <div className="mt-1 text-sm text-slate-200">“{open.note}”</div> : null}
              </div>
              <button type="button" onClick={() => setOpen(null)} className="rounded-lg border border-slate-700 px-3 py-1">✕</button>
            </div>
            <button type="button" disabled={!urls.length}
              onClick={() => { openBill(open.id); setOpen(null); }}
              className="mr-2 mt-3 rounded-xl border border-sky-700 px-4 py-2 text-sm text-sky-200 hover:bg-sky-950 disabled:opacity-50">
              🗗 Open floating
            </button>
            {(open.pages || []).some((p) => p.contentType !== "application/pdf") ? (
              <button type="button" disabled={busy || !urls.length}
                onClick={() => void act(() => downloadDocPdf(open, urls), null, true)}
                className="mt-3 rounded-xl border border-slate-700 px-4 py-2 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50">
                {busy ? "Working…" : "⬇ Download as PDF"}
              </button>
            ) : null}
            <div className="mt-3 space-y-3">
              {(open.pages || []).map((p, i) => (
                <div key={p.path} className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
                  {!urls[i] ? <div className="p-6 text-center text-sm text-slate-400">Loading page {i + 1}…</div>
                    : p.contentType === "application/pdf"
                      ? <a href={urls[i]} target="_blank" rel="noreferrer" className="block p-6 text-center text-sky-300 underline">📄 Open PDF ({p.name || `page ${i + 1}`})</a>
                      : <a href={urls[i]} target="_blank" rel="noreferrer"><img src={urls[i]} alt={`Page ${i + 1}`} className="w-full" /></a>}
                </div>
              ))}
            </div>
            {open.query?.text ? (
              <div className="mt-3 rounded-xl border border-sky-900 bg-sky-950/40 p-3 text-sm">
                <div className="text-sky-200">Office question: {open.query.text}</div>
                {open.reply?.text ? <div className="mt-1 text-slate-200">Reply: {open.reply.text}</div> : null}
              </div>
            ) : null}
            {open.status === "ENTERED" || open.status === "NOT_NEEDED" ? (
              <p className="mt-3 text-sm text-slate-300">
                {STATUS_LABEL[open.status]}{open.done?.byName ? ` by ${open.done.byName}` : ""}{open.done?.at ? ` · ${fmtDate(open.done.at)}` : ""}
                {open.done?.amount != null ? ` · ${open.done.amount}` : ""}{open.done?.note ? ` · ${open.done.note}` : ""}
              </p>
            ) : null}

            {/* Office actions */}
            {office && (open.status === "WAITING" || open.status === "QUERY") ? (
              <div className="mt-4 space-y-3">
                <div className="flex flex-wrap gap-2">
                  {open.type === "PURCHASE" ? (
                    <button type="button" onClick={() => setBillDoc(open)}
                      className="rounded-xl bg-emerald-700 px-4 py-2 font-semibold text-white hover:bg-emerald-600">🧾 Enter bill items</button>
                  ) : null}
                  {open.type === "PURCHASE" || open.type === "EXPENSE" ? (
                    <button type="button" onClick={() => enterNow(open)}
                      className="rounded-xl bg-blue-600 px-4 py-2 font-semibold text-white hover:bg-blue-500">Enter as purchase / expense</button>
                  ) : null}
                  <button type="button" disabled={busy} onClick={() => void act(() => markDoc(open.id, "ENTERED", user, displayName, { note: "Done" }))}
                    className="rounded-xl border border-emerald-700 px-4 py-2 text-emerald-200 hover:bg-emerald-950">Mark done</button>
                  <button type="button" disabled={busy} onClick={() => void act(() => markDoc(open.id, "NOT_NEEDED", user, displayName))}
                    className="rounded-xl border border-slate-700 px-4 py-2 text-slate-300 hover:bg-slate-800">Not needed</button>
                </div>
                <div className="flex flex-wrap gap-2">
                  <input value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={500} placeholder="Ask the client, e.g. cash or credit?"
                    className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm" />
                  <button type="button" disabled={busy || !question.trim()} onClick={() => void act(() => askQuestion(open.id, question, user, displayName))}
                    className="rounded-xl border border-sky-700 px-4 py-2 text-sky-200 disabled:opacity-50">Ask</button>
                </div>
              </div>
            ) : null}

            {/* Client actions */}
            {!office && open.status === "QUERY" ? (
              <div className="mt-4 flex flex-wrap gap-2">
                <input value={reply} onChange={(e) => setReply(e.target.value)} maxLength={500} placeholder="Your answer"
                  className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm" />
                <button type="button" disabled={busy || !reply.trim()} onClick={() => void act(() => replyQuestion(open.id, reply))}
                  className="rounded-xl bg-blue-600 px-4 py-2 font-semibold text-white disabled:opacity-50">Send answer</button>
              </div>
            ) : null}
            {open.status === "WAITING" && (open.createdBy === user?.uid || office) ? (
              <button type="button" disabled={busy}
                onClick={() => { if (window.confirm("Delete this document?")) void act(() => deleteWaitingDoc(open)); }}
                className="mt-4 rounded-xl border border-rose-800 px-4 py-2 text-sm text-rose-200 hover:bg-rose-950">Delete</button>
            ) : null}
            {actMsg ? <p className="mt-2 text-sm text-rose-300">{actMsg}</p> : null}
          </div>
        </div>
      ) : null}
      {billDoc ? (
        <PurchaseBillModal clientId={billDoc.clientId} client={billDoc.clientId === activeClientId ? activeClientData : (clients || []).find((c) => c.id === billDoc.clientId)}
          user={user} displayName={displayName} activeShift={null}
          source={{ docId: billDoc.id, date: billDoc.businessDate || "" }}
          onClose={() => setBillDoc(null)}
          onConfirmed={async (out) => {
            const d = billDoc;
            setBillDoc(null);
            // Bill entered with its items: the document is done.
            await act(() => markDoc(d.id, "ENTERED", user, displayName, { amount: out.total, entries: 1, purchaseIds: [out.purchaseId], poNumber: out.poNumber }));
          }} />
      ) : null}
    </div>
  );
}